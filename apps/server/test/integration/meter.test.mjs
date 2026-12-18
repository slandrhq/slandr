// The video meter's endpoint and its place in calls (0.10.0, K11): POST /api/voice/meter, signed with
// VIDEO_METER_SECRET (forged, unsigned, stale, replayed and altered requests refused, 401, nothing changed); the calls
// it's sent to and its tokens (one room, subscribe only, hidden, ten minutes); what it reports judged (a report of
// someone not in the call ignored; past the step counted and logged, nothing taken down in watch); and the meter never
// a person: its joins and leaves change no call, it's in no listing, no token route gives its identity.
// Needs VIDEO_METER_SECRET (the API's own), VIDEO_METER=on or watch (off unless set since 0.10.0's k11f) and LiveKit;
// SKIP without them.
import { createHmac, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, joinByInvite, lkWebhook, lkJoined, lkLeft, envVar, REPO, BASE, sleep } from './helpers.mjs'

const P = 'it-meter'
const SECRET = envVar('VIDEO_METER_SECRET')
const require = createRequire(`${REPO}/apps/server/package.json`)
const Redis = require('ioredis')
// The server's own keys carry no prefix (lib/redis.ts's prefix is for what instances share)
const redis = new Redis(envVar('REDIS_URL'))
const instance = (await http(null, 'GET', '/api/instance')).json.instance
const MODE = envVar('VIDEO_METER')
if (!SECRET || !['on', 'watch'].includes(MODE) || !instance.voiceEnabled) {
  console.log(`SKIP  ${!SECRET ? 'VIDEO_METER_SECRET unset' : !['on', 'watch'].includes(MODE) ? 'VIDEO_METER is off (on or watch runs this)' : 'voice is off'}`)
  redis.disconnect()
  await finish()
}
// Which LiveKit the meter found (k11d-lk) decides whether a one-person call is sent the meter: with Slandr's, yes; with
// any other or none known yet, only calls of two or more. This suite's calls have one person, so it says Slandr's itself
// rather than wait for a real meter's first call (read round 4: 31/5 on a fresh lane), and puts back what was there.
const KIND = 'voicemeter:livekit'
const kind0 = await redis.get(KIND)
const kindTtl0 = await redis.ttl(KIND)
const asSlandrs = () => redis.set(KIND, 'slandr', 'EX', 86_400)
const putKindBack = () => (kind0 === null ? redis.del(KIND) : redis.set(KIND, kind0, 'EX', kindTtl0 > 0 ? kindTtl0 : 86_400)).catch(() => {})
// …first thing at the end, and on Ctrl-C or a stop too (read round 5: interrupted in the cleanups, it was left a day)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { putKindBack().finally(() => process.exit(130)) })
await asSlandrs()
await cleanupLeftovers(P)

const CT = 'application/vnd.slandr.meter+json'
const sign = (body, { time = Date.now(), nonce = randomBytes(24).toString('base64url'), secret = SECRET } = {}) => ({
  'Content-Type': CT, 'X-Slandr-Meter-Time': String(time), 'X-Slandr-Meter-Nonce': nonce,
  'X-Slandr-Meter-Signature': createHmac('sha256', secret).update(`${time}.${nonce}.${body}`).digest('hex'),
})
const post = async (body, headers) => {
  const res = await fetch(`${BASE}/api/voice/meter`, { method: 'POST', headers, body })
  let json = null
  try { json = await res.json() } catch { /* none */ }
  return { status: res.status, json }
}
const ask = (obj = { in: [], reports: [] }, opts) => { const body = JSON.stringify(obj); return post(body, sign(body, opts)) }
const claimsOf = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())

const users = []
try {
  // ------------------------------------------------------------------ signed, or refused
  const seen0 = await redis.get('voicemeter:seen')
  const nonces0 = (await redis.keys('voicemeter:nonce:*')).length
  const body = JSON.stringify({ in: [], reports: [] })
  const nonce = randomBytes(24).toString('base64url')
  const good = sign(body, { nonce })
  const refused = {
    'no signature': await post(body, { 'Content-Type': CT }),
    'a wrong secret': await post(body, sign(body, { secret: 'not-the-secret-not-the-secret-000000' })),
    'a time 31 s ago': await post(body, sign(body, { time: Date.now() - 31_000 })),
    'a time 31 s ahead': await post(body, sign(body, { time: Date.now() + 31_000 })),
    'the body changed after signing': await post(JSON.stringify({ in: [], reports: [], x: 1 }), sign(body)),
    'a signature that isn’t hex': await post(body, { ...sign(body), 'X-Slandr-Meter-Signature': 'z'.repeat(64) }),
    'another content type': await post(body, { ...sign(body), 'Content-Type': 'application/json' }),
  }
  for (const [what, res] of Object.entries(refused)) check(`refused: ${what}`, true, [400, 401, 415].includes(res.status) && res.status !== 200)
  check('refused requests: 401 for every forged one', [401, 401, 401, 401, 401, 401], Object.values(refused).slice(0, 6).map((r) => r.status))
  check('…and nothing changed (the meter not seen, no nonce kept)', [seen0, nonces0], [await redis.get('voicemeter:seen'), (await redis.keys('voicemeter:nonce:*')).length])
  const first = await post(body, good)
  // (the calls to be in: whatever this instance has with anything published now; none of this suite's yet)
  check('signed: answered with the calls to be in', [200, true], [first.status, Array.isArray(first.json?.rooms)])
  check('the same request again (a replay): 401', 401, (await post(body, good)).status)
  check('the meter seen (for Health)', true, Number(await redis.get('voicemeter:seen')) > Date.now() - 10_000)

  // ------------------------------------------------------------------ the calls it's sent to, its token
  const owner = await signUp(P, 'owner', 'Mara Owner')
  const guest = await signUp(P, 'guest', 'Gil Guest', { host: false })
  users.push(owner, guest)
  const serverId = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Meter works' })).json.server.id
  await joinByInvite(owner, serverId, guest)
  const room = (await http(owner.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hangout', type: 'voice' })).json.channel.id
  // Someone in the call publishes: the meter is sent there at its next ask (the webhook's, before any sweep)
  const t0 = await http(owner.cookie, 'POST', `/api/servers/${serverId}/channels/${room}/voice`, {})
  check('the owner’s own token is as the owner (no route gives another identity)', owner.id, t0.json?.token && claimsOf(t0.json.token).sub)
  const dm = (await http(owner.cookie, 'POST', '/api/dms', { userId: guest.id })).json?.channelId
  const dmCall = await http(owner.cookie, 'POST', `/api/dms/${dm}/call`, {})
  check('…nor a conversation’s call token', owner.id, dmCall.json?.token && claimsOf(dmCall.json.token).sub)
  await http(owner.cookie, 'POST', `/api/dms/${dm}/call/cancel`, {}).catch(() => {})
  const { sid } = await lkJoined(room, owner)
  await lkWebhook({ event: 'track_published', id: `EV_T${sid}`, room: { name: room }, participant: { sid, identity: owner.id }, track: { sid: `TR_${sid}`, type: 'VIDEO', source: 'CAMERA', width: 640, height: 360, mimeType: 'video/VP8', layers: [] } })
  const sent = await ask()
  const there = sent.json?.rooms?.find((r) => r.room === room)
  check('the call published into is named, with a token a layer the meter holds (three, fix 2)', 3, there?.tokens?.length)
  const c = there?.tokens?.[0] ? claimsOf(there.tokens[0]) : {}
  check('…each its own identity', 3, new Set((there?.tokens ?? []).map((t) => claimsOf(t).sub)).size)
  check('its token: the meter, that one room, subscribe only, hidden, nothing to publish, ten minutes, no name',
    [true, { room, roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, canUpdateOwnMetadata: false, hidden: true }, 600, undefined],
    [/^slandr-meter-[A-Za-z0-9_-]+$/.test(c.sub), c.video, c.exp - c.nbf, c.name])
  const inIt = await ask({ in: [{ room, who: [owner.id, 'slandr-meter'] }], reports: [] })
  check('in it already: named, no new token, no strikes', [true, undefined, []], [!!inIt.json?.rooms?.find((r) => r.room === room), inIt.json?.rooms?.find((r) => r.room === room)?.tokens, inIt.json?.rooms?.find((r) => r.room === room)?.struck])
  check('…and Health’s list of the calls it’s in', JSON.stringify([room]), await redis.get('voicemeter:in'))
  // Which LiveKit it found (k11d-lk): kept a day; anything but the two words is 400
  check('k11d-lk: the meter says which LiveKit it found: kept', [200, 'slandr', 200, 'stock', 400],
    [(await ask({ in: [], reports: [], livekit: 'slandr' })).status, await redis.get('voicemeter:livekit'),
      (await ask({ in: [], reports: [], livekit: 'stock' })).status, await redis.get('voicemeter:livekit'),
      (await ask({ in: [], reports: [], livekit: 'cloud' })).status])
  await asSlandrs()

  // ------------------------------------------------------------------ the meter is nobody
  const sock = await connect(owner)
  const events = []
  for (const e of ['voice:join', 'voice:leave', 'voice:state', 'voice:state_update', 'voice:compact']) sock.on(e, (d) => events.push([e, JSON.stringify(d ?? null)]))
  const meterSid = `PA_meter_${Date.now()}`
  const asMeter = { id: 'slandr-meter' }
  check('LiveKit says the meter joined: taken (204), nothing else', 204, (await lkJoined(room, asMeter, meterSid)).status)
  await sleep(500)
  const state = await http(owner.cookie, 'GET', `/api/servers/${serverId}/voice`)
  const listed = JSON.stringify(state.json ?? {})
  check('the call’s people: the meter not among them', false, listed.includes('slandr-meter'))
  check('no voice event for it', 0, events.filter(([, d]) => d.includes('slandr-meter')).length)
  check('LiveKit says the meter left: 204, the owner still in the call', [204, true], [await lkLeft(room, asMeter, meterSid), JSON.stringify((await http(owner.cookie, 'GET', `/api/servers/${serverId}/voice`)).json ?? {}).includes(owner.id)])
  sock.disconnect()

  // ------------------------------------------------------------------ a meter's identity the meter doesn't name (fix 2, S3)
  const present = () => redis.smembers(`voicemeter:present:${room}`)
  await redis.del(`voicemeter:me:${room}`)
  const own = ['slandr-meter-own1', 'slandr-meter-own2', 'slandr-meter-own3']
  for (const id of own) await lkJoined(room, { id }, `PA_${id}`)
  await lkJoined(room, { id: 'slandr-meter-thiefA' }, 'PA_thiefA')
  check('S3: meter identities joining before the meter names its own: noted, none taken out yet', [...own, 'slandr-meter-thiefA'].sort(), (await present()).sort())
  const named = await ask({ in: [{ room, who: [owner.id], me: own }], reports: [] })
  check('S3: the meter’s ask names its own: the other taken out (out of the noted), its own kept', [200, [...own].sort()], [named.status, (await present()).sort()])
  await lkJoined(room, { id: 'slandr-meter-thiefB' }, 'PA_thiefB')
  check('S3: one joining after it named its own: taken out at the join', false, (await present()).includes('slandr-meter-thiefB'))
  await lkJoined(room, { id: 'slandr-meter-own2' }, 'PA_own2b')
  check('S3: one of its own joining again: kept', true, (await present()).includes('slandr-meter-own2'))
  check('S3: an ask naming a non-meter identity or more than three as its own: 400', [400, 400], [
    (await ask({ in: [{ room, who: [], me: [owner.id] }], reports: [] })).status,
    (await ask({ in: [{ room, who: [], me: [...own, 'slandr-meter-own4'] }], reports: [] })).status])
  const minted = await ask()
  check('S3: an ask that is given new tokens for a call forgets the identities named there before (the meter’s rejoin isn’t taken for a stranger)',
    [3, 0], [minted.json?.rooms?.find((r) => r.room === room)?.tokens?.length, await redis.exists(`voicemeter:me:${room}`)])
  // k11f (k11e's finding 8): LiveKit restarted under the call, the meter's SDK resumed its old listeners while it had
  // asked for new ones; named its new ones, the old ones are taken out, known as its own earlier ones (said at info, not
  // as a stranger, lib/meter.ts strangerLine), and one it never named isn't
  const renamed = await ask({ in: [{ room, who: [owner.id], me: ['slandr-meter-new1', 'slandr-meter-new2', 'slandr-meter-new3'] }], reports: [] })
  check('k11f: its earlier listeners, still there when it names new ones: taken out, and known as its own earlier ones; a stranger never named isn’t',
    [200, [], 1, 0], [renamed.status, (await present()).filter((id) => own.includes(id)), await redis.sismember(`voicemeter:was:${room}`, 'slandr-meter-own1'), await redis.sismember(`voicemeter:was:${room}`, 'slandr-meter-thiefA')])
  await redis.del(`voicemeter:was:${room}`)
  for (const id of own) await lkLeft(room, { id }, `PA_${id}`)
  check('S3: its listeners leaving: out of the noted', [], (await present()).filter((id) => own.includes(id)))

  // ------------------------------------------------------------------ reports, judged
  const over0 = Number(await redis.get('voicestat:meter-over') ?? 0)
  const now = Date.now()
  const report = (who, payload, more = {}) => ({ room, track: `TR_${sid}`, who, source: 'CAMERA', mime: 'video/VP8', layer: 'high', start: now - 2000, end: now, payload, header: 0, pkts: 1, frames: 1, keys: 0, w: 0, h: 0, ...more })
  // 8 Mbit/s from someone LiveKit doesn't have in the call (the webhook above was the server's word, not LiveKit's)
  const r1 = await ask({ in: [{ room, who: [owner.id] }], reports: [report(guest.id, 2_000_000), report(owner.id, 2_000_000, { room: '00000000-0000-4000-8000-000000000000' })] })
  check('a report of someone LiveKit doesn’t list, or of a call it wasn’t sent to: answered, not counted', [200, over0], [r1.status, Number(await redis.get('voicestat:meter-over') ?? 0)])
  check('a malformed report: 400', 400, (await ask({ in: 'x', reports: [] })).status)
  check('a report of the meter itself: ignored', 200, (await ask({ in: [], reports: [report('slandr-meter', 2_000_000)] })).status)
  const big = JSON.stringify({ in: [], reports: [], pad: 'x'.repeat(1_100_000) })
  check('a body past 1 MB: refused before it’s read', 413, (await post(big, sign(big))).status)
  check('nothing taken down by a report (watch): the owner’s track still the same', 200, (await http(owner.cookie, 'GET', `/api/servers/${serverId}/voice`)).status)
  await lkLeft(room, owner, sid)
} finally {
  await putKindBack()
  for (const u of users) await deleteAccount(u).catch(() => {})
  redis.disconnect()
}

await finish()
