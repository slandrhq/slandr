// 0.9.11: the soundboard. A server's sounds (MP3, Ogg or WAV, five seconds
// and 1 MB at most, checked by reading them), added with Manage emoji up to
// the server's limit, and played into a call with Use soundboard by someone
// who can speak there; everyone in the call is told, one sound at a time.
// 0.10.0 (F6, S72): only the sound is kept, uploaded, in a media zip or an archive, and the sounds kept before are
// cleaned where they lie at start.
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, query, sleep, lkJoined, setRank, BASE, ORIGIN, seededRole, REPO } from './helpers.mjs'

const P = 'it-sound'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Sound Owner'), M = await signUp(P, 'mod', 'Sound Mod'), A = await signUp(P, 'a', 'Sound Ines'), B = await signUp(P, 'b', 'Sound Bo')
const sockets = []
let serverId, movedId, twoId

// ---------------------------------------------------------------- files, made here
const wav = (seconds, rate = 8000) => {
  const data = Buffer.alloc(Math.round(seconds * rate)), head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34)
  head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}
// MPEG 1 Layer III, 128 kbit/s at 44.1 kHz: 417-byte frames of 1152 samples
const mp3 = (seconds) => { const frame = Buffer.alloc(417); frame.set([0xff, 0xfb, 0x90, 0x00]); return Buffer.concat(Array.from({ length: Math.ceil(seconds * 44100 / 1152) }, () => frame)) }
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
// Packets under 255 bytes, one segment each (the CRC left 0: Slandr works it out again)
const oggPage = (granule, packets, seq, flags = 0) => {
  const head = Buffer.alloc(27 + packets.length)
  head.write('OggS', 0); head[5] = flags; head.writeBigUInt64LE(granule, 6); head.writeUInt32LE(1, 14); head.writeUInt32LE(seq, 18); head[26] = packets.length
  packets.forEach((p, i) => { head[27 + i] = p.length })
  return Buffer.concat([head, ...packets])
}
// Vorbis: its identification header, a comment header (empty unless given one) with the setup header, and the sound
const ogg = (seconds, rate = 22050, comment = '') => {
  const id = Buffer.alloc(30); id[0] = 1; id.write('vorbis', 1); id[11] = 1; id.writeUInt32LE(rate, 12)
  const tags = Buffer.concat([Buffer.from('\x03vorbis'), u32(0), u32(comment ? 1 : 0), ...(comment ? [u32(comment.length), Buffer.from(comment)] : []), Buffer.from([1])])
  return Buffer.concat([oggPage(0n, [id], 0, 2), oggPage(0n, [tags, Buffer.concat([Buffer.from('\x05vorbis'), Buffer.alloc(40, 9)])], 1), oggPage(BigInt(Math.round(seconds * rate)), [Buffer.alloc(40)], 2, 4)])
}
// The same with what S72 found kept: a WAV's LIST and id3 chunks and bytes after its data; an MP3's ID3v2, ID3v1 and
// bytes after its frames; an Ogg's comments
const chunk = (id, body) => Buffer.concat([Buffer.from(id, 'latin1'), u32(body.length), body, Buffer.alloc(body.length % 2)])
const tail = Buffer.from('SECRET-TAIL '.repeat(8000))
const taggedWav = (seconds) => {
  const w = wav(seconds), out = Buffer.concat([w.subarray(0, 36), chunk('LIST', Buffer.from('INFOINAM\x10\x00\x00\x00SECRET-LIST-NAM\x00', 'latin1')), chunk('id3 ', Buffer.from('ID3 SECRET-ID3')), w.subarray(36), tail])
  out.writeUInt32LE(out.length - 8, 4)
  return out
}
const taggedMp3 = (seconds) => {
  const frame = Buffer.from('TXXX\x00\x00\x00\x12\x00\x00\x00secret\x00SECRET-TXXX', 'latin1'), size = frame.length
  const id3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00', 'latin1'), Buffer.from([0, 0, size >> 7, size & 0x7f]), frame])
  return Buffer.concat([id3, mp3(seconds), tail, Buffer.concat([Buffer.from('TAGSECRET-V1'), Buffer.alloc(116)])])
}
const taggedOgg = (seconds) => ogg(seconds, 22050, 'ARTIST=SECRET-ARTIST')
const marked = (b) => b.includes('SECRET')
// The server's own code run from this checkout against the same database and storage (as problem-reports runs the
// retention sweep): null where that can't run (CI's API is a container)
const fromServer = (body, input = '') => new Promise((resolve) => {
  const run = spawn(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => { ${body} })()`], { cwd: path.join(REPO, 'apps/server'), env: process.env })
  let out = '', err = ''
  run.stdout.on('data', (d) => { out += d }); run.stderr.on('data', (d) => { err += d })
  run.on('error', (e) => resolve({ result: null, why: e.message }))
  run.on('close', () => resolve({ result: JSON.parse(/RESULT (.*)/.exec(out)?.[1] ?? 'null'), why: err.trim().split('\n').filter(Boolean).pop() ?? 'no output' }))
  run.stdin.end(input)
})
const SWEEP = `const { getDb, closeDb } = await import('./src/db/index.ts'); const { cleanStoredSounds } = await import('./src/lib/sounds.ts')
  const log = { info: () => {}, warn: (o) => console.error(JSON.stringify(o)), error: (o) => console.error(o), debug: () => {} }
  const counts = await cleanStoredSounds({ db: getDb(), log }); await closeDb(); console.log('RESULT ' + JSON.stringify({ counts }))`
const upload = async (who, bytes, filename, name) => {
  const form = new FormData()
  form.append('name', name ?? '')
  form.append('file', new Blob([bytes]), filename)
  const res = await fetch(`${BASE}/api/servers/${serverId}/sounds`, { method: 'POST', body: form, headers: { cookie: who.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Sound Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, M, A, B)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.position === 0), moderator = seededRole(roles, 'proctor')
  await http(O.cookie, 'PUT', `${base}/roles/${moderator.id}/members/${M.id}`)

  // ------------------------------------------------------------ adding sounds
  check('none yet; 48 a server', [[], 48], (({ sounds, limit }) => [sounds, limit])((await http(A.cookie, 'GET', `${base}/sounds`)).json))
  check('a member can’t add one', 403, (await upload(A, wav(1), 'airhorn.wav', 'Airhorn')).status)
  const air = await upload(O, wav(2), 'airhorn.wav', 'Airhorn')
  check('a WAV is read: its length is its own', [201, 'Airhorn', 2000, true], [air.status, air.json?.sound?.name, air.json?.sound?.durationMs, /^\/media\/sounds\/.+\.wav$/.test(air.json?.sound?.url ?? '')])
  const tada = await upload(O, mp3(1), 'ta-da.mp3')
  check('an MP3, named from its file when no name is given', [201, 'ta da', true, true], [tada.status, tada.json?.sound?.name, Math.abs(tada.json?.sound?.durationMs - 1000) < 60, /\.mp3$/.test(tada.json?.sound?.url ?? '')])
  const drum = await upload(O, ogg(4), 'drumroll.ogg', 'Drumroll')
  check('an Ogg', [201, 4000, true], [drum.status, drum.json?.sound?.durationMs, /\.ogg$/.test(drum.json?.sound?.url ?? '')])
  check('what a file is called doesn’t matter: a WAV named .mp3 is kept as the WAV it is', true, /\.wav$/.test((await upload(O, wav(1), 'really.mp3', 'Really')).json?.sound?.url ?? ''))
  const long = await upload(O, wav(11), 'table-saw.wav', 'Table saw')
  check('eleven seconds is refused, and says so', [400, 'BAD_SOUND', true], [long.status, long.json?.code, /11 seconds long/.test(long.json?.message ?? '')])
  check('exactly five is fine', 201, (await upload(O, mp3(5), 'lathe.mp3', 'Lathe starting')).status)
  check('something that isn’t audio is refused, whatever it’s called', [400, 400], [(await upload(O, Buffer.from('not a sound at all, just words '.repeat(40)), 'fake.mp3', 'Fake')).status, (await upload(O, Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Buffer.alloc(200)]), 'image.wav', 'Image')).status])
  check('over 1 MB is refused before it’s read', 413, (await upload(O, wav(140), 'huge.wav', 'Huge')).status)
  check('a name is 24 characters at most', 400, (await upload(O, wav(1), 'x.wav', 'x'.repeat(25))).status)
  const served = await fetch(`${BASE}${air.json.sound.url}`)
  check('a sound is served as the audio it is', [200, 'audio/wav', 'nosniff'], [served.status, served.headers.get('content-type'), served.headers.get('x-content-type-options')])
  // 0.10.0 (S71, S105): as every /media/ file, a day in a browser and 10 minutes in a cache in between; runs nothing on its own
  check('…cached for a day, opened on its own it runs nothing, and only this site’s pages may load it', ['public, max-age=86400, s-maxage=600', "default-src 'none'; sandbox", 'same-origin'],
    ['cache-control', 'content-security-policy', 'cross-origin-resource-policy'].map((h) => served.headers.get(h)))
  check('renamed', [200, 'Air horn'], (({ status, json }) => [status, json?.sound?.name])(await http(O.cookie, 'PATCH', `${base}/sounds/${air.json.sound.id}`, { name: 'Air horn' })))
  check('everyone in the server sees the list', ['Air horn', 'ta da', 'Drumroll', 'Really', 'Lathe starting'], (await http(B.cookie, 'GET', `${base}/sounds`)).json.sounds.map((s) => s.name))
  await query(`update instance_settings set sound_limit = 5 where id = 1`)
  check('at the limit, no more', [409, 'SOUNDS_FULL'], (({ status, json }) => [status, json?.code])(await upload(O, wav(1), 'more.wav', 'More')))
  await query(`update instance_settings set sound_limit = 48 where id = 1`)

  // ------------------------------------------------------------ playing one
  const enabled = (await http(O.cookie, 'GET', `${base}/voice`)).json.enabled
  if (enabled) {
    const call = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'shop-call', type: 'voice' })).json.channel.id
    const play = (who, soundId, channelId = call) => http(who.cookie, 'POST', `${base}/channels/${channelId}/voice/sound`, { soundId })
    const as = await connect(A), bs = await connect(B)
    sockets.push(as, bs)
    const heardA = [], heardB = []
    as.on('voice:sound', (e) => heardA.push(e)); bs.on('voice:sound', (e) => heardB.push(e))
    check('not in the call: nothing to play into', 409, (await play(A, tada.json.sound.id)).status)
    await lkJoined(call, A); await lkJoined(call, M)
    const played = await play(A, tada.json.sound.id)
    await sleep(200)
    // bit: server USE_SOUNDBOARD granted
    check('played: everyone in the call is told, and nobody outside it', [204, 1, 0, A.id, 'ta da'], [played.status, heardA.length, heardB.length, heardA[0]?.userId, heardA[0]?.sound.name])
    check('one at a time: a second waits for the first to end', [429, 'SOUND_PLAYING'], (({ status, json }) => [status, json?.code])(await play(M, air.json.sound.id)))
    await sleep(1200)
    check('…then goes', 204, (await play(M, air.json.sound.id)).status)
    await sleep(2100)
    check('another server’s sound isn’t this one’s', 404, (await play(A, crypto.randomUUID())).status)
    // Without Use soundboard here
    await http(O.cookie, 'PUT', `${base}/channels/${call}/permissions/role/${everyone.id}`, { allow: '0', deny: String(2 ** 34) })
    // bit: server USE_SOUNDBOARD refused
    check('without Use soundboard: refused', [403, 'NO_SOUNDBOARD'], (({ status, json }) => [status, json?.code])(await play(A, tada.json.sound.id)))
    await http(O.cookie, 'PUT', `${base}/channels/${call}/permissions/role/${everyone.id}`, { allow: '0', deny: '0' })
    // Muted by a moderator: their sounds are muted too
    await http(M.cookie, 'POST', `${base}/voice/members/${A.id}`, { action: 'mute' })
    check('muted for everyone by a moderator: no sounds either', [403, 'CANNOT_SPEAK'], (({ status, json }) => [status, json?.code])(await play(A, tada.json.sound.id)))
    await http(M.cookie, 'POST', `${base}/voice/members/${A.id}`, { action: 'unmute' })
    // A stage's audience listens
    const stage = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'town-hall', type: 'stage' })).json.channel.id
    await http(M.cookie, 'POST', `${base}/channels/${stage}/stage`, { topic: 'Sounds' })
    await lkJoined(stage, M); await lkJoined(stage, B)
    check('a stage’s audience can’t play sounds; someone on stage can', [403, 204], [(await play(B, tada.json.sound.id, stage)).status, (await play(M, tada.json.sound.id, stage)).status])
  }

  // ------------------------------------------------------------ removing
  check('a member can’t remove one', 403, (await http(A.cookie, 'DELETE', `${base}/sounds/${drum.json.sound.id}`)).status)
  check('removed: gone from the list and from storage', [204, false, 404], [(await http(O.cookie, 'DELETE', `${base}/sounds/${drum.json.sound.id}`)).status,
    (await http(O.cookie, 'GET', `${base}/sounds`)).json.sounds.some((s) => s.id === drum.json.sound.id), (await fetch(`${BASE}${drum.json.sound.url}`)).status])
  check('the audit log has what was added and removed', ['sound.add', 'sound.remove'], [...new Set((await query(`select action from audit_log where server_id = $1 and action like 'sound.%'`, [serverId])).map((r) => r.action))].sort())

  // ------------------------------------------------------------ the server archive carries the sounds, and the events still to come
  const call = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'bench-call', type: 'voice' })).json.channel.id
  const day = 86_400_000
  await http(O.cookie, 'POST', `${base}/events`, { name: 'Glue-up night', description: 'Bring clamps.', startsAt: new Date(Date.now() + 3 * day).toISOString(), kind: 'voice', channelId: call })
  await http(O.cookie, 'POST', `${base}/events`, { name: 'Lumber yard run', startsAt: new Date(Date.now() + 5 * day).toISOString(), endsAt: new Date(Date.now() + 5.1 * day).toISOString(), kind: 'place', place: 'Kestrel Timber' })
  const kept = (await http(O.cookie, 'GET', `${base}/sounds`)).json.sounds
  const settled = async (who, url, key) => { for (let i = 0; i < 100; i++) { const job = (await http(who.cookie, 'GET', url)).json[key]; if (!job || job.status !== 'working') return job; await sleep(300) } }
  await http(O.cookie, 'POST', `${base}/export`, { includeFiles: false })
  await settled(O, `${base}/export`, 'export')
  const archive = new Uint8Array(await (await fetch(`${BASE}${base}/export/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer())
  await setRank(B.id, 'admin')
  const form = new FormData()
  form.append('file', new Blob([archive], { type: 'application/zip' }), 'archive.zip')
  const taken = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: B.cookie, origin: ORIGIN } })).json()
  check('an archive says how many sounds and events it holds', [kept.length, 2], [taken.import?.preview?.sounds, taken.import?.preview?.events])
  await http(B.cookie, 'POST', `/api/server-imports/${taken.import?.id}/start`, { confirm: true })
  const job = await settled(B, '/api/server-imports', 'import')
  movedId = job?.serverId
  const there = movedId ? (await http(B.cookie, 'GET', `/api/servers/${movedId}/sounds`)).json.sounds : []
  check('an exported server, imported again, has its sounds (made without files, an archive still holds them, as it does emoji)', ['ready', kept.map((s) => [s.name, s.durationMs, s.bytes]), kept.length],
    [job?.status, there.map((s) => [s.name, s.durationMs, s.bytes]), job?.report?.sounds])
  check('…each one playable from its new place', 200, there[0] ? (await fetch(`${BASE}${there[0].url}`)).status : 0)
  const events = movedId ? (await http(B.cookie, 'GET', `/api/servers/${movedId}/events`)).json.events : []
  check('…and its events to come, in the channels that came with it', [['Glue-up night', 'voice', 'bench-call', 'Bring clamps.'], ['Lumber yard run', 'place', 'Kestrel Timber', '']],
    events.map((e) => [e.name, e.kind, e.kind === 'place' ? e.place : e.channel?.name, e.description]))

  // ------------------------------------------------------------ 0.10.0 (F6, S72): only the sound is kept
  twoId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Sound Server Two' })).json.server.id
  const two = `/api/servers/${twoId}`
  const up = async (bytes, filename, name) => {
    const form = new FormData(); form.append('name', name); form.append('file', new Blob([bytes]), filename)
    return (await fetch(`${BASE}${two}/sounds`, { method: 'POST', body: form, headers: { cookie: O.cookie, origin: ORIGIN } })).json()
  }
  const bytesOf = async (url) => Buffer.from(await (await fetch(`${BASE}${url}`)).arrayBuffer())
  const tagged = { wav: [taggedWav(2), wav(2)], mp3: [taggedMp3(2), mp3(2)], ogg: [taggedOgg(3), ogg(3)] }
  const keptTagged = {}
  for (const [kind, [raw]] of Object.entries(tagged)) keptTagged[kind] = (await up(raw, `tagged.${kind}`, `Tagged ${kind}`)).sound
  const servedTagged = Object.fromEntries(await Promise.all(Object.entries(keptTagged).map(async ([kind, s]) => [kind, await bytesOf(s.url)])))
  check('a tagged WAV, MP3 and Ogg are each kept without their tags or the bytes after the sound, as long as they were',
    [[false, 2000], [false, 2010], [false, 3000]], Object.entries(keptTagged).map(([kind, s]) => [marked(servedTagged[kind]), kind === 'mp3' ? Math.round(s.durationMs / 10) * 10 : s.durationMs]))
  check('…the WAV and the MP3 are exactly the sound as made without them, and each size is what’s served', [true, true, [true, true, true]],
    [servedTagged.wav.equals(tagged.wav[1]), servedTagged.mp3.equals(tagged.mp3[1]), Object.entries(keptTagged).map(([kind, s]) => s.bytes === servedTagged[kind].length)])
  const again = await up(servedTagged.ogg, 'again.ogg', 'Again')
  check('a clean file uploaded again comes back byte for byte', [true, true], [(await bytesOf(again.sound.url)).equals(servedTagged.ogg), (await bytesOf((await up(wav(1), 'plain.wav', 'Plain')).sound.url)).equals(wav(1))])

  // Sounds stored as they came before the update: cleaned where they lie when the server starts
  const raws = Array.from({ length: 30 }, (_, i) => { const kind = ['wav', 'mp3', 'ogg'][i % 3]; return { kind, data: { wav: taggedWav, mp3: taggedMp3, ogg: taggedOgg }[kind](1 + (i % 4) / 2), key: `sounds/${twoId}/${randomBytes(16).toString('hex')}.${kind}` } })
  const put = await fromServer(`const { getStorage } = await import('./src/lib/storage.ts'); const { readFileSync } = await import('node:fs')
    for (const [key, b64] of JSON.parse(readFileSync(0, 'utf8'))) await getStorage().put(key, Buffer.from(b64, 'base64'), 'application/octet-stream')
    console.log('RESULT true')`, JSON.stringify(raws.map((r) => [r.key, r.data.toString('base64')])))
  if (!put.result) console.log(`  SKIP  the stored sounds cleaned at start (the server's code couldn't run from this checkout: ${put.why.slice(0, 160)})`)
  else {
    // Any sound another run left as it came is cleaned first, so what follows counts these 30 alone
    await fromServer(SWEEP)
    for (const [i, r] of raws.entries()) await query(`insert into server_sounds (server_id, name, url, duration_ms, bytes) values ($1, $2, $3, 1000, $4)`, [twoId, `Old ${i}`, `/media/${r.key}`, r.data.length])
    // Two nodes starting at once
    const [a, b] = await Promise.all([fromServer(SWEEP), fromServer(SWEEP)])
    const read = async () => (await fromServer(`const { getStorage } = await import('./src/lib/storage.ts'); const { readFileSync } = await import('node:fs'); const out = []
      for (const key of JSON.parse(readFileSync(0, 'utf8'))) { const parts = []; for await (const part of await getStorage().get(key)) parts.push(part); out.push(Buffer.concat(parts).toString('base64')) }
      console.log('RESULT ' + JSON.stringify(out))`, JSON.stringify(raws.map((r) => r.key)))).result?.map((x) => x && Buffer.from(x, 'base64'))
    const after = await read(), rows = new Map((await query(`select url, bytes from server_sounds where server_id = $1`, [twoId])).map((r) => [r.url, r.bytes]))
    const cleaned = [a, b].map((x) => x.result?.counts?.cleaned ?? 0)
    check('30 sounds stored as they came, then two nodes start at once: each file cleaned once, at its own address, its size with it',
      [30, 30, 30, 30], [cleaned[0] + cleaned[1], after?.filter((f) => f && !marked(f)).length, raws.filter((r, i) => after?.[i] && rows.get(`/media/${r.key}`) === after[i].length).length,
        raws.filter((r, i) => after?.[i]?.equals({ wav: wav, mp3: mp3, ogg: (s) => ogg(s) }[r.kind](1 + (i % 4) / 2)) || (r.kind === 'ogg' && after?.[i]?.length === ogg(1 + (i % 4) / 2).length)).length])
    const third = await fromServer(SWEEP)
    check('…and starting again changes nothing', [0, true], [third.result?.counts?.cleaned, (await read())?.every((f, i) => f?.equals(after[i]))])
  }
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err).slice(0, 400))
} finally {
  await query(`update instance_settings set sound_limit = 48 where id = 1`)
  for (const s of sockets) s.disconnect()
  if (movedId) await http(B.cookie, 'DELETE', `/api/servers/${movedId}`).catch(() => {})
  if (twoId) await http(O.cookie, 'DELETE', `/api/servers/${twoId}`).catch(() => {})
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, M, A, B]) await deleteAccount(u)
  await finish()
}
