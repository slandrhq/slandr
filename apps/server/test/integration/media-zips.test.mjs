// 0.9.12: many emoji, GIFs or sounds at once. A zip uploaded to a server
// becomes its emoji (GIFs, sounds), each file named by its own name and
// checked as a single upload is; everything a server has comes down as one
// zip, which uploads again as it is. Manage emoji, GIFs and sounds.
import crypto from 'node:crypto'
import { zipSync, unzipSync } from 'fflate'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-zips'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Zip Owner'), A = await signUp(P, 'a', 'Zip Ines')
const sockets = []
let serverId, otherId
const [{ emoji_limit: emojiLimit }] = await query(`select emoji_limit from instance_settings where id = 1`)

const png = (color) => sharp({ create: { width: 48, height: 48, channels: 4, background: color } }).png().toBuffer()
// A 1×1 GIF of two frames, the first black and the second white: frames that differ, so it's still animated
// after it's been stored, downloaded and uploaded again (two frames alike are stored as one).
const gif = Buffer.concat([
  Buffer.from('GIF89a', 'ascii'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff]),
  Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'ascii'), Buffer.from([3, 1, 0, 0, 0]),
  ...[0x44, 0x4c].map((pixel) => Buffer.from([0x21, 0xf9, 4, 0, 0x0a, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, pixel, 1, 0])),
  Buffer.from([0x3b]),
])
const wav = (seconds, rate = 8000) => {
  const data = Buffer.alloc(Math.round(seconds * rate)), head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34)
  head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}
const mp3 = (seconds) => { const frame = Buffer.alloc(417); frame.set([0xff, 0xfb, 0x90, 0x00]); return Buffer.concat(Array.from({ length: Math.ceil(seconds * 44100 / 1152) }, () => frame)) }
const zipOf = (files) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, new Uint8Array(data)])), { level: 0 }))
const send = async (who, sid, kind, bytes, filename = 'pack.zip') => {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'application/zip' }), filename)
  const res = await fetch(`${BASE}/api/servers/${sid}/${kind}/zip`, { method: 'POST', body: form, headers: { cookie: who.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const fetchZip = async (who, sid, kind) => {
  const res = await fetch(`${BASE}/api/servers/${sid}/${kind}/zip`, { headers: { cookie: who.cookie, origin: ORIGIN } })
  const body = Buffer.from(await res.arrayBuffer())
  return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition') ?? '', body, files: res.status === 200 ? unzipSync(new Uint8Array(body)) : {} }
}
const why = (r, file) => r.json?.skipped?.find((s) => s.file === file)?.why ?? null

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Zip Shop' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, A)
  otherId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Zip Other' })).json.server.id
  const as = await connect(A); sockets.push(as)
  const changes = []; as.on('emoji:changed', (e) => changes.push(e))

  // ------------------------------------------------------------ who may, and what a zip is
  const one = zipOf({ 'saw.png': await png('#c2410c') })
  check('a member can’t upload a zip, or download one', [403, 403], [(await send(A, serverId, 'emoji', one)).status, (await fetchZip(A, serverId, 'emoji')).status])
  check('nothing to download yet: not found, for each kind', [404, 404, 404], [(await fetchZip(O, serverId, 'emoji')).status, (await fetchZip(O, serverId, 'gifs')).status, (await fetchZip(O, serverId, 'sounds')).status])
  const notZip = await send(O, serverId, 'emoji', Buffer.from('not a zip at all, only some words in a row'))
  check('a file that isn’t a zip says so', [400, 'NOT_A_ZIP'], [notZip.status, notZip.json?.code])
  const rar = await send(O, serverId, 'emoji', Buffer.concat([Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), crypto.randomBytes(400)]), 'emoji.zip')
  const sevenZ = await send(O, serverId, 'sounds', Buffer.concat([Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), crypto.randomBytes(400)]), 'sounds.7z')
  check('a RAR or a 7z, whatever it’s named, is told what it is and what to do: extract it and zip the folder', [400, 'NOT_A_ZIP', true, true, true],
    [rar.status, rar.json?.code, /RAR archive/.test(rar.json?.message ?? ''), /7z archive/.test(sevenZ.json?.message ?? ''), /zip the folder/.test(rar.json?.message ?? '') && /zip the folder/.test(sevenZ.json?.message ?? '')])
  check('no file at all', 400, (await http(O.cookie, 'POST', `${base}/emoji/zip`, {})).status)

  // ------------------------------------------------------------ emoji
  const emojiZip = zipOf({
    'Wood Glue!.png': await png('#8a4b2d'), 'saw.png': await png('#c2410c'), 'tools/nested.png': await png('#12795a'), 'spin.gif': gif,
    'again/saw.png': await png('#111111'), 'notes.txt': Buffer.from('not a picture'), 'a.png': await png('#333333'), 'huge.png': crypto.randomBytes(1024 * 1024 + 10),
    '__MACOSX/._saw.png': Buffer.from('resource fork'), '.DS_Store': Buffer.from('finder'), 'tools/': Buffer.alloc(0),
  })
  const e1 = await send(O, serverId, 'emoji', emojiZip, 'workshop emoji.zip')
  check('a zip of pictures: each becomes an emoji; the answer counts them', [200, 'emoji', 4, 4, 0, 4], [e1.status, e1.json?.kind, e1.json?.added, e1.json?.skipped?.length, e1.json?.notTried, e1.json?.count])
  const emoji = (await http(A.cookie, 'GET', `${base}/emoji`)).json.emoji
  check('named by their files, folders and all: lowercase, _ for what isn’t a letter or number', ['nested', 'saw', 'spin', 'wood_glue'], emoji.map((e) => e.name))
  check('an animated one stays animated; who added them is who uploaded the zip', [true, 'Zip Owner'], [emoji.find((e) => e.name === 'spin').animated, emoji[0].createdBy?.name])
  check('what wasn’t added, file by file, with why: a second file of the same name, not a picture, a name too short, too big',
    [true, true, true, true], [/:saw: is already here/.test(why(e1, 'saw.png') ?? ''), /not an image/.test(why(e1, 'notes.txt') ?? ''), /2 to 32/.test(why(e1, 'a.png') ?? ''), /over 1 MB/.test(why(e1, 'huge.png') ?? '')])
  check('what a computer leaves in a zip for itself is passed over without a word', [null, null], [why(e1, '._saw.png'), why(e1, '.DS_Store')])
  const e2 = await send(O, serverId, 'emoji', emojiZip)
  check('the same zip again adds nothing twice', [200, 0, 4], [e2.status, e2.json?.added, e2.json?.count])
  await sleep(300)
  check('members’ apps are told once for a zip that added something, and not for one that didn’t', 1, changes.filter((c) => !c.gifs && !c.sounds).length)
  const [audit] = await query(`select details from audit_log where server_id = $1 and action = 'emoji.add-zip'`, [serverId])
  check('one line in the audit log for the zip, with how many and its name', [4, 'workshop emoji.zip', 1], [audit?.details?.count, audit?.details?.file, (await query(`select count(*)::int as n from audit_log where server_id = $1 and action like 'emoji.add%'`, [serverId]))[0].n])

  // The server's limit: what fits is added, the rest aren't tried
  await query(`update instance_settings set emoji_limit = 6 where id = 1`)
  const e3 = await send(O, serverId, 'emoji', zipOf({ 'one.png': await png('#a00'), 'two.png': await png('#0a0'), 'three.png': await png('#00a'), 'four.png': await png('#aa0') }))
  check('up to the server’s limit: two fit, two aren’t tried', [200, 2, 2, 6, 6], [e3.status, e3.json?.added, e3.json?.notTried, e3.json?.count, e3.json?.limit])
  check('a full server refuses a zip before it’s sent', 409, (await send(O, serverId, 'emoji', one)).status)
  await query(`update instance_settings set emoji_limit = $1 where id = 1`, [emojiLimit])

  // Everything down as one zip, and up again somewhere else
  const down = await fetchZip(O, serverId, 'emoji')
  check('download: a zip named for the server, a file for each emoji named as it is', [200, 'application/zip', true, ['nested.webp', 'one.webp', 'saw.webp', 'spin.webp', 'two.webp', 'wood_glue.webp']],
    [down.status, down.type, /Zip Shop emoji\.zip/.test(down.disposition), Object.keys(down.files).sort()])
  const moved = await send(A, otherId, 'emoji', down.body)
  check('that zip uploads as it is to another server: all six, with their names, the animated one still animated', [200, 6, 0, true],
    [moved.status, moved.json?.added, moved.json?.skipped?.length, (await http(A.cookie, 'GET', `/api/servers/${otherId}/emoji`)).json.emoji.find((e) => e.name === 'spin')?.animated])
  // A zip is written straight to the connection; a session renewed by the download still gets its cookie (0.9.13, session-renewal.test.mjs)
  await query(`update session set expires_at = now() + interval '5 days', updated_at = now() - interval '2 days' where user_id = $1`, [O.id])
  const renewing = await fetch(`${BASE}/api/servers/${serverId}/emoji/zip`, { headers: { cookie: O.cookie, origin: ORIGIN } })
  await renewing.arrayBuffer()
  check('a download that renews the session sends the cookie with the zip', [200, true], [renewing.status, renewing.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))])

  // ------------------------------------------------------------ GIFs
  const g1 = await send(O, serverId, 'gifs', zipOf({ '001-Laser_cat.gif': gif, 'party-time.gif': gif, 'still.png': await png('#123456'), 'readme.md': Buffer.from('# no') }))
  check('a zip of GIFs', [200, 'gifs', 3, 1, true], [g1.status, g1.json?.kind, g1.json?.added, g1.json?.skipped?.length, /not an image/.test(why(g1, 'readme.md') ?? '')])
  const gifs = (await http(A.cookie, 'GET', `${base}/gifs`)).json.gifs
  check('each is called by its file’s name in the picker, without a number in front', ['Laser cat', 'party time', 'still'], gifs.map((g) => g.alt).sort())
  const gdown = await fetchZip(O, serverId, 'gifs')
  check('download: numbered in the order they were added', ['001-Laser cat.webp', '002-party time.webp', '003-still.webp'], Object.keys(gdown.files).sort())
  const gmoved = await send(A, otherId, 'gifs', gdown.body)
  check('…and up again elsewhere, with the same names', [3, ['Laser cat', 'party time', 'still']], [gmoved.json?.added, (await http(A.cookie, 'GET', `/api/servers/${otherId}/gifs`)).json.gifs.map((g) => g.alt).sort()])

  // ------------------------------------------------------------ sounds
  const soundZip = zipOf({ 'Air-horn.wav': wav(1.5), 'ta_da.mp3': mp3(1.2), 'sfx/Drumroll.wav': wav(4), 'table saw.wav': wav(11), 'lyrics.txt': Buffer.from('la la la'), 'A name far longer than any button could hold.wav': wav(1) })
  const s1 = await send(O, serverId, 'sounds', soundZip, 'sounds.zip')
  check('a zip of sounds: read as a single upload is', [200, 'sounds', 4, 2], [s1.status, s1.json?.kind, s1.json?.added, s1.json?.skipped?.length])
  check('…the long one and the one that isn’t audio named with why', [true, true], [/11 seconds long/.test(why(s1, 'table saw.wav') ?? ''), /isn’t a sound/.test(why(s1, 'lyrics.txt') ?? '')])
  const sounds = (await http(A.cookie, 'GET', `${base}/sounds`)).json.sounds
  check('named by their files, cut to what a button holds, each with its length', [['A name far longer than a', 1000], ['Air-horn', 1500], ['Drumroll', 4000], ['ta da', true]],
    sounds.map((s) => [s.name, s.name === 'ta da' ? s.durationMs > 1100 && s.durationMs < 1300 : s.durationMs]).sort((a, b) => a[0].localeCompare(b[0])))
  check('the same zip again adds nothing twice', [0, 4], (({ json }) => [json?.added, json?.count])(await send(O, serverId, 'sounds', soundZip)))
  const sdown = await fetchZip(O, serverId, 'sounds')
  check('download: each sound as the file it was, named as it is', ['A name far longer than a.wav', 'Air-horn.wav', 'Drumroll.wav', 'ta da.mp3'], Object.keys(sdown.files).sort())
  check('…byte for byte', true, Buffer.from(sdown.files['Air-horn.wav']).equals(wav(1.5)))
  const smoved = await send(A, otherId, 'sounds', sdown.body)
  check('…and up again elsewhere', [4, 0], [smoved.json?.added, smoved.json?.skipped?.length])
  check('…and back where it came from, nothing is added twice: every name came back as it left', [0, 4], (({ json }) => [json?.added, json?.skipped?.length])(await send(O, serverId, 'sounds', sdown.body)))
  await sleep(300)
  check('each kind tells members’ apps which list changed', [true, true], [changes.some((c) => c.gifs), changes.some((c) => c.sounds)])

  // ------------------------------------------------------------ a zip that lies about itself
  // An entry that says it's small and isn't: the zip is refused as damaged, and nothing is half-made
  const lying = Buffer.from(zipSync({ 'big.png': new Uint8Array(await png('#fff')) }, { level: 0 }))
  const at = lying.indexOf(Buffer.from('PK\x01\x02', 'latin1'))
  lying.writeUInt32LE(5, at + 24)
  const lied = await send(O, serverId, 'emoji', lying)
  check('an entry whose size isn’t what it says: the zip is refused, nothing is added', [400, 6], [lied.status, (await http(O.cookie, 'GET', `${base}/emoji`)).json.emoji.length])
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err).slice(0, 500))
} finally {
  await query(`update instance_settings set emoji_limit = $1 where id = 1`, [emojiLimit])
  for (const s of sockets) s.close()
  if (otherId) await http(A.cookie, 'DELETE', `/api/servers/${otherId}`).catch(() => {})
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`).catch(() => {})
  for (const u of [O, A]) await deleteAccount(u)
  await finish()
}
