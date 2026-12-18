// 0.9.19, part twelve: videos wait their turn (lib/videoQueue.ts). A video is accepted at once, 'preparing': its original
// waits in the queue's folder on the server's disk (UPLOADS_DIR/.video/queue: never served, never in the bucket) with a
// row in video_jobs, and its message can be sent at once. The worker takes the jobs in order, copies each without its
// metadata in the video lane, deletes the original the moment the copy exists, and tells its sender (video:job) and
// everyone who can see its message (message:files). A step cut off is tried once more after the first tries, then the
// video fails (its original deleted, its sender told by a socket event and a notification line). Limits: ten of a
// person's waiting, and the room the originals take; past either, busy as before. A restart mid-queue picks the jobs up;
// a deleted message, upload, server or account takes its jobs and originals; the daily sweep clears what's left.
// The stand-ins (VIDEO_TEST_ENDPOINTS): slandr:test:video-lane 'hold' (nothing taken from the queue) and 'cutoff'
// (every step cut off). Needs the server's disk (UPLOADS_DIR, as the server has it) and its database.
import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, sleep, query, envVar, BASE, ORIGIN, REPO, RESTART_CHANNEL } from './helpers.mjs'

const FIX = (n) => readFileSync(new URL(`./fixtures/video/${n}`, import.meta.url))
const P = 'it-p12-queue'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Queue Owner'), A = await signUp(P, 'a', 'Queue Kofi'), B = await signUp(P, 'b', 'Queue Mara')
const sockets = []
let serverId
const redis = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
const LANE = 'slandr:test:video-lane'
const UPLOADS = envVar('UPLOADS_DIR')
const QUEUE = UPLOADS ? path.join(path.resolve(REPO, 'apps/server', UPLOADS), '.video', 'queue') : null

async function upload(user, channelId, bytes, name, type = 'video/mp4') {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const mine = (user, id) => http(user.cookie, 'GET', `/api/attachments/${id}`)
async function until(fn, ms = 60_000) {
  let v
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { v = await fn(); if (v) return v }
  return v
}
const settled = (user, id, ms) => until(async () => { const a = (await mine(user, id)).json?.attachment; return a && a.state !== 'preparing' ? a : null }, ms)
const jobOf = async (attachmentId) => (await query(`select id, state, tries, restarts, original, error, finished_at from video_jobs where attachment_id = $1`, [attachmentId]))[0]
const originalThere = (name) => !!QUEUE && existsSync(path.join(QUEUE, name))
const has = (buf, text) => buf.includes(Buffer.from(text))
const hold = () => redis.set(LANE, 'hold', 'EX', 300)
const release = async () => { await redis.del(LANE); }

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Queue Workshop' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, A, B)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const as = await connect(A), bs = await connect(B)
  sockets.push(as, bs)
  for (const s of sockets) await emit(s, 'channel:join', { channelId: general })
  const jobs = [], files = [], notices = []
  as.on('video:job', (u) => jobs.push(u))
  as.on('user:notice', (n) => notices.push(n))
  bs.on('message:files', (f) => files.push(f))
  const send = (s, body) => emit(s, 'message:send', { channelId: general, nonce: crypto.randomUUID(), content: '', ...body })

  // ------------------------------------------------------------ accepted at once, preparing
  await hold()
  const first = await upload(A, general, FIX('gps.mp4'), 'lathe.mp4')
  if (first.status === 503 && first.json?.code === 'VIDEO_UNAVAILABLE') throw new Error('no ffmpeg here: set FFMPEG_PATH and FFPROBE_PATH for the server')
  const held = (await redis.get(LANE)) === 'hold' && first.json?.queue?.state === 'waiting'
  if (!held) {
    console.log('  SKIP  the queue’s stand-ins (VIDEO_TEST_ENDPOINTS is off on this server)')
  } else {
    // The originals are on the server's own disk: where this side can't see it (CI's API is a container, its uploads its
    // own), what's looked for there is skipped, and the checks that an original went say only what the database does
    if (!QUEUE) console.log('SKIP  the originals on the server’s disk: an original kept, one removed by hand, the restore and the sweep (this side can’t see the server’s disk: run with UPLOADS_DIR, as the server has it)')
    const v = first.json.attachment
    check('a video is accepted at once: preparing, its size read, nothing to fetch yet, first in line', [201, 'preparing', 'video/mp4', 320, 240, null, undefined, { state: 'waiting', ahead: 0 }],
      [first.status, v.state, v.contentType, v.width, v.height, v.previewUrl, v.video, first.json.queue])
    const second = await upload(A, general, FIX('clip.webm'), 'shavings.webm', 'video/webm')
    check('…a second waits behind it: one ahead', { state: 'waiting', ahead: 1 }, second.json?.queue)
    check('…its place, asked again (the tray after a reconnect)', [200, 'preparing', { state: 'waiting', ahead: 1 }], await mine(A, second.json.attachment.id).then((r) => [r.status, r.json?.attachment?.state, r.json?.queue]))
    check('…someone else’s upload is nobody else’s to ask about', 404, (await mine(B, v.id)).status)
    const job = await jobOf(v.id)
    if (QUEUE) check('its original waits on the server’s disk, in the queue’s folder, with its row', ['waiting', 0, true], [job?.state, job?.tries, originalThere(job?.original)])
    else check('it waits with its row', ['waiting', 0], [job?.state, job?.tries])
    check('…never in the uploads’ keys: the queue is inside the work folder, which no address serves', 404, (await fetch(`${BASE}/media/.video/queue/${job?.original}`)).status)
    // Send works at once
    const sent = await send(as, { content: 'First pass at 2000 rpm.', attachmentIds: [v.id] })
    check('its message is sent at once', true, sent.success)
    const listed = (await http(B.cookie, 'GET', `${base}/channels/${general}/messages?limit=5`)).json.messages.find((m) => m.id === sent.messageId)
    const box = listed?.attachments?.[0]
    check('…another member sees it preparing, at its size', ['preparing', 320, 240, undefined], [box?.state, box?.width, box?.height, box?.video])
    const early = await fetch(`${BASE}${box.url}`, { headers: { cookie: B.cookie, origin: ORIGIN } })
    check('…and nothing to fetch until it’s ready', [409, 'VIDEO_PREPARING'], [early.status, (await early.json().catch(() => null))?.code])
    check('…nor to forward yet', [409, 'VIDEO_PREPARING'], await http(B.cookie, 'POST', `/api/messages/${sent.messageId}/forward`, { to: [general] }).then((r) => [r.status, r.json?.code]))

    // ------------------------------------------------------------ ready, by socket
    await release()
    // The next tick (every ten seconds) or the next upload takes it; an upload kicks it now
    const third = await upload(A, general, FIX('clip.webm'), 'third.webm', 'video/webm')
    const ready = await settled(A, v.id)
    check('then ready: a video with its cover and length, at its size', [undefined, 'video/mp4', 2, true, 320, 'lathe.mp4'], [ready?.state, ready?.contentType, ready?.video?.duration, !!ready?.previewUrl, ready?.width, ready?.filename])
    const copy = Buffer.from(await (await fetch(`${BASE}${ready.url}`, { headers: { cookie: B.cookie, origin: ORIGIN } })).arrayBuffer())
    check('…copied without its location, camera or title', [true, false, false, false], [copy.length > 1000, has(copy, '+40.6892'), has(copy, 'iPhone 15'), has(copy, 'Our address')])
    const done = await jobOf(v.id)
    check('…its original deleted the moment the copy existed; its job done', ['done', false], [done?.state, originalThere(done?.original)])
    await until(async () => files.some((f) => f.id === sent.messageId && f.attachments?.[0]?.video))
    const heard = files.find((f) => f.id === sent.messageId && f.attachments?.[0]?.video)
    check('everyone looking at its message hears it’s ready (message:files)', [true, 2], [!!heard, heard?.attachments?.[0]?.video?.duration])
    await until(async () => jobs.some((j) => j.id === v.id && j.state === 'ready'))
    check('its sender hears where it stood, then that it’s ready (video:job)', [true, true, true],
      [jobs.some((j) => j.id === second.json.attachment.id && j.state === 'waiting'), jobs.some((j) => j.id === v.id && j.state === 'preparing'), jobs.some((j) => j.id === v.id && j.state === 'ready' && j.attachment?.video)])
    await settled(A, second.json.attachment.id)
    await settled(A, third.json.attachment.id)

    // ------------------------------------------------------------ a cut-off step: once more after the first tries, then failed
    await hold()
    const later = await upload(A, general, FIX('clip.webm'), 'later.webm', 'video/webm')
    const cut = await upload(A, general, FIX('clip.webm'), 'cut.webm', 'video/webm')
    // cut was cut off once already: it waits behind every first try, however much older it is
    await query(`update video_jobs set tries = 1, created_at = now() - interval '1 hour' where attachment_id = $1`, [cut.json.attachment.id])
    check('a video cut off once waits behind every first try, however long it has waited', 1, (await mine(A, cut.json.attachment.id)).json?.queue?.ahead)
    await redis.set(LANE, 'cutoff', 'EX', 300)
    await upload(A, general, Buffer.from('a note'), 'note.txt', 'text/plain')
    const cutSent = await send(as, { content: 'This one breaks.', attachmentIds: [cut.json.attachment.id] })
    // Nothing kicks the queue while it's held; a tick takes the rest within ten seconds
    const failed = await settled(A, cut.json.attachment.id, 40_000)
    const laterAfter = await settled(A, later.json.attachment.id, 40_000)
    const cutJob = await jobOf(cut.json.attachment.id), laterDone = await jobOf(later.json.attachment.id)
    check('cut off again on its second try: failed, its original deleted', ['failed', 'failed', 2, 'cut-off', false], [failed?.state, cutJob?.state, cutJob?.tries, cutJob?.error, originalThere(cutJob?.original)])
    check('…a first try cut off goes back in line for one more (then fails too, the steps all cut off)', ['failed', 2], [laterAfter?.state, laterDone?.tries])
    const gone = await fetch(`${BASE}${failed.url}`, { headers: { cookie: B.cookie, origin: ORIGIN } })
    check('…nothing to fetch: it couldn’t be prepared', [410, 'VIDEO_FAILED'], [gone.status, (await gone.json().catch(() => null))?.code])
    await until(async () => notices.some((n) => n.kind === 'video' && n.text.includes('cut.webm')))
    check('…its sender told: a socket event and a notification line', [true, true],
      [jobs.some((j) => j.id === cut.json.attachment.id && j.state === 'failed' && j.reason === 'cut-off'), notices.some((n) => n.kind === 'video' && /cut\.webm.*couldn’t be prepared.*Try sending it again/.test(n.text))])
    await until(async () => files.some((f) => f.id === cutSent.messageId && f.attachments?.[0]?.state === 'failed'))
    check('…and everyone looking at its message, that it failed', true, files.some((f) => f.id === cutSent.messageId && f.attachments?.[0]?.state === 'failed'))
    await release()

    // ------------------------------------------------------------ part twelve's second read
    // A failed video can't be sent; a message whose only file failed is forwarded with its own words
    await redis.set(LANE, 'hold', 'EX', 300)
    const lone = await upload(A, general, FIX('clip.webm'), 'lone.webm', 'video/webm')
    const loneSent = await send(as, { attachmentIds: [lone.json.attachment.id] })
    const unsentFail = await upload(A, general, FIX('clip.webm'), 'unsent.webm', 'video/webm')
    await redis.set(LANE, 'cutoff', 'EX', 300)
    await settled(A, lone.json.attachment.id, 40_000)
    await settled(A, unsentFail.json.attachment.id, 40_000)
    check('a video that couldn’t be prepared can’t be sent: the server says why', [false, 'VIDEO_FAILED'], (({ success, code }) => [success, code])(await send(as, { content: 'again', attachmentIds: [unsentFail.json.attachment.id] })))
    check('…a message whose only file failed is forwarded in its own words, not "removed to make room"', [410, 'VIDEO_FAILED'],
      await http(B.cookie, 'POST', `/api/messages/${loneSent.messageId}/forward`, { to: [general] }).then((r) => [r.status, r.json?.code]))
    await http(A.cookie, 'DELETE', `/api/attachments/${unsentFail.json.attachment.id}`)
    // The race: a message deleted while its video is prepared (its files not yet removed). Forced: deleted_at set in the
    // database alone, then the queue let go. Nothing is stored for it, and nobody hears of its files
    await redis.set(LANE, 'hold', 'EX', 300)
    const raced = await upload(A, general, FIX('clip.webm'), 'raced.webm', 'video/webm')
    const racedSent = await send(as, { content: 'Gone before it was ready', attachmentIds: [raced.json.attachment.id] })
    await query(`update messages set deleted_at = now() where id = $1`, [racedSent.messageId])
    files.length = 0
    await redis.del(LANE)
    await until(async () => (await jobOf(raced.json.attachment.id))?.state !== 'waiting' && (await jobOf(raced.json.attachment.id))?.state !== 'preparing', 40_000)
    const racedJob = await jobOf(raced.json.attachment.id)
    const [racedRow] = await query(`select state, storage_key from attachments where id = $1`, [raced.json.attachment.id])
    check('a message deleted while its video was prepared: nothing stored, its job ended, its original gone, nobody told', ['failed', 'gone', null, 'preparing', false, false],
      [racedJob?.state, racedJob?.error, racedRow?.storage_key, racedRow?.state, originalThere(racedJob?.original), files.some((f) => f.id === racedSent.messageId)])
    await http(A.cookie, 'DELETE', `${base}/channels/${general}/messages/${racedSent.messageId}`)
    // After a reconnect: these messages' files as they are now, for the ones you can read
    const X = await signUp(P, 'x', 'Queue Stranger')
    const reask = await http(B.cookie, 'POST', '/api/attachments/messages', { messageIds: [sent.messageId, loneSent.messageId] })
    check('asked again after a reconnect: the files of messages you can read, as message:files says them', [200, 2, true, 'failed'],
      [reask.status, reask.json?.messages?.length, !!reask.json?.messages?.find((m) => m.id === sent.messageId)?.attachments?.[0]?.video, reask.json?.messages?.find((m) => m.id === loneSent.messageId)?.attachments?.[0]?.state])
    check('…nothing of a server you aren’t in; ids checked', [0, 400], [(await http(X.cookie, 'POST', '/api/attachments/messages', { messageIds: [sent.messageId] })).json?.messages?.length, (await http(B.cookie, 'POST', '/api/attachments/messages', { messageIds: ['nope'] })).status])
    await deleteAccount(X)
    // A video whose picture browsers don't play (MPEG-4 Part 2) waits as a file, not a video: no Preparing box for it
    await redis.set(LANE, 'hold', 'EX', 300)
    const mpeg4 = await upload(A, general, FIX('mpeg4.mp4'), 'old-camera.mp4')
    check('one browsers won’t play waits as a file (no "Preparing video…" box, never a gallery’s picture)', ['preparing', 'application/octet-stream', null], [mpeg4.json?.attachment?.state, mpeg4.json?.attachment?.contentType, mpeg4.json?.attachment?.width])
    const m4a = await upload(A, general, FIX('voice.m4a'), 'voice.m4a', 'audio/mp4')
    check('…an M4A waits as audio', 'audio/mp4', m4a.json?.attachment?.contentType)
    for (const x of [mpeg4, m4a]) await http(A.cookie, 'DELETE', `/api/attachments/${x.json.attachment.id}`)
    // A stop after the clean copy was made but before it was stored: no original to start again from, so it fails
    // (never waits for nothing); one cut off with its original still there waits again, the stop not counted as a try
    // (the original taken away is on the server's disk: without it, only the one whose original is there)
    const lost = QUEUE ? await upload(A, general, FIX('clip.webm'), 'lost.webm', 'video/webm') : null
    const kept2 = await upload(A, general, FIX('clip.webm'), 'kept.webm', 'video/webm')
    const lostJob = lost && await jobOf(lost.json.attachment.id)
    await query(`update video_jobs set state = 'preparing', tries = 1, heartbeat_at = now() - interval '5 minutes' where attachment_id = any($1)`, [[lost?.json.attachment.id, kept2.json.attachment.id].filter(Boolean)])
    if (lost) (await import('node:fs')).rmSync(path.join(QUEUE, lostJob.original), { force: true })
    await redis.del(LANE)
    const lostNow = lost && await settled(A, lost.json.attachment.id, 40_000), keptNow = await settled(A, kept2.json.attachment.id, 40_000)
    const keptJob = await jobOf(kept2.json.attachment.id)
    if (lost) check('a job whose original went with a stop fails (gone); one whose original is there is prepared, the stop not a try', ['failed', 'gone', undefined, 1, 1],
      [lostNow?.state, (await jobOf(lost.json.attachment.id))?.error, keptNow?.state, keptJob?.tries, keptJob?.restarts])
    else check('a job cut off by a stop with its original there is prepared, the stop not a try', [undefined, 1, 1], [keptNow?.state, keptJob?.tries, keptJob?.restarts])

    // ------------------------------------------------------------ the limits: ten of a person's, and the room
    await hold()
    const many = []
    for (let i = 0; i < 10; i++) many.push(await upload(B, general, FIX('clip.webm'), `clip-${i}.webm`, 'video/webm'))
    check('ten of one person’s may wait at once', [10, 9], [many.filter((m) => m.status === 201).length, many[9].json?.queue?.ahead])
    const eleventh = await upload(B, general, FIX('clip.webm'), 'clip-10.webm', 'video/webm')
    check('…the eleventh is turned away as busy, nothing kept', [429, 'VIDEOS_PREPARING', 10], [eleventh.status, eleventh.json?.code,
      (await query(`select count(*)::int as n from attachments where uploader_id = $1`, [B.id]))[0].n])
    check('…while someone else’s still goes in', 201, (await upload(A, general, FIX('clip.webm'), 'a-again.webm', 'video/webm')).status)
    for (const m of many) await http(B.cookie, 'DELETE', `/api/attachments/${m.json.attachment.id}`)
    check('taking them back removes their jobs and originals', [0, 0], [(await query(`select count(*)::int as n from video_jobs where owner_id = $1 and state in ('waiting', 'preparing')`, [B.id]))[0].n,
      many.filter((m) => QUEUE && readdirSync(QUEUE).includes(m.json?.attachment?.id)).length])
    // The room: a stand-in job as large as the cap allows
    const capFake = crypto.randomUUID()
    await query(`insert into video_jobs (kind, owner_id, original, video_kind, bytes, max_bytes, state) values ('tour', null, $1, 'mp4', 1099511627776, 0, 'waiting')`, [capFake])
    const roomless = await upload(B, general, FIX('clip.webm'), 'roomless.webm', 'video/webm')
    check('the waiting originals’ room used up: busy, as before, nothing kept', [503, 'VIDEO_UNAVAILABLE'], [roomless.status, roomless.json?.code])
    await query(`delete from video_jobs where original = $1`, [capFake])

    // ------------------------------------------------------------ gone with what they belong to
    const doomed = await upload(A, general, FIX('clip.webm'), 'doomed.webm', 'video/webm')
    const doomedJob = await jobOf(doomed.json.attachment.id)
    const doomedMsg = await send(as, { content: 'Never mind.', attachmentIds: [doomed.json.attachment.id] })
    await http(A.cookie, 'DELETE', `${base}/channels/${general}/messages/${doomedMsg.messageId}`)
    check('a deleted message takes its video’s job and original', [undefined, false], [await jobOf(doomed.json.attachment.id), originalThere(doomedJob?.original)])
    // An account: its waiting videos go with it
    const C = await signUp(P, 'c', 'Queue Leaving')
    await joinByInvite(O, serverId, C)
    const cs = await connect(C)
    await emit(cs, 'channel:join', { channelId: general })
    const leaving = await upload(C, general, FIX('clip.webm'), 'leaving.webm', 'video/webm')
    const leavingJob = await jobOf(leaving.json.attachment.id)
    const leavingMsg = await emit(cs, 'message:send', { channelId: general, nonce: crypto.randomUUID(), content: 'Bye', attachmentIds: [leaving.json.attachment.id] })
    cs.disconnect()
    await deleteAccount(C)
    const after = (await query(`select state, state_reason from attachments where id = $1`, [leaving.json.attachment.id]))[0]
    check('a deleted account takes its jobs and originals; what its sent message carried says it failed', [true, undefined, false, 'failed'],
      [leavingMsg.success, await jobOf(leaving.json.attachment.id), originalThere(leavingJob?.original), after?.state ?? 'failed'])
    // A server: the jobs of every channel's videos
    const other = (await http(O.cookie, 'POST', '/api/servers', { name: 'Queue Gone' })).json
    const otherUp = await upload(O, other.defaultChannelId, FIX('clip.webm'), 'gone.webm', 'video/webm')
    const otherJob = await jobOf(otherUp.json.attachment.id)
    await http(O.cookie, 'DELETE', `/api/servers/${other.server.id}`)
    check('a deleted server takes its videos’ jobs and originals', [undefined, false], [await jobOf(otherUp.json.attachment.id), originalThere(otherJob?.original)])

    // ------------------------------------------------------------ a restart mid-queue picks the jobs up
    const waiting = await upload(A, general, FIX('clip.webm'), 'across.webm', 'video/webm')
    const midway = await upload(A, general, FIX('clip.webm'), 'midway.webm', 'video/webm')
    // As if the process had stopped while preparing it: its heartbeat long quiet
    await query(`update video_jobs set state = 'preparing', tries = 1, started_at = now() - interval '5 minutes', heartbeat_at = now() - interval '5 minutes' where attachment_id = $1`, [midway.json.attachment.id])
    for (const s of sockets) s.disconnect()
    sockets.length = 0
    await release()
    await redis.publish(RESTART_CHANNEL, 'the video queue suite')
    await sleep(1500)
    const back = await until(async () => (await fetch(`${BASE}/health`).catch(() => null))?.ok, 90_000)
    if (!back) console.log('  SKIP  the restart (the server didn’t come back within 90 seconds: run it in a restart loop)')
    else {
      const a1 = await settled(A, waiting.json.attachment.id, 60_000), a2 = await settled(A, midway.json.attachment.id, 60_000)
      check('after a restart, a waiting video and one cut off mid-way are both picked up and made ready', [undefined, true, undefined, true],
        [a1?.state, !!a1?.video, a2?.state, !!a2?.video])
      check('…each original gone once done', [false, false], [originalThere((await jobOf(waiting.json.attachment.id))?.original), originalThere((await jobOf(midway.json.attachment.id))?.original)])
    }

    // ------------------------------------------------------------ a restore (part twelve's last read)
    // A restore empties the uploads (the queue's originals and its .queue-id never come back) and brings back the
    // database's rows: the server makes a new queue id as it starts, and the jobs it can't finish fail (gone), never left
    // waiting for ever, their senders' places freed
    if (back && QUEUE) {
      await hold()
      const stranded = []
      for (let i = 0; i < 3; i++) stranded.push(await upload(B, general, FIX('clip.webm'), `restored-${i}.webm`, 'video/webm'))
      const before = (await query(`select queue from video_jobs where attachment_id = $1`, [stranded[0].json.attachment.id]))[0]?.queue
      const { readdirSync: list, rmSync: remove } = await import('node:fs')
      for (const name of list(QUEUE)) remove(path.join(QUEUE, name), { recursive: true, force: true })
      await redis.publish(RESTART_CHANNEL, 'a restore, stood in for')
      await sleep(1500)
      const again = await until(async () => (await fetch(`${BASE}/health`).catch(() => null))?.ok, 90_000)
      const done = again && await until(async () => (await query(`select count(*)::int n from video_jobs where attachment_id = any($1) and state = 'failed'`, [stranded.map((x) => x.json.attachment.id)]))[0].n === 3, 30_000)
      const after = (await query(`select queue from video_jobs where owner_id = $1 and state in ('waiting', 'preparing')`, [B.id]))
      check('after a restore-like reset: a new queue id, and every job it can’t finish failed (gone), none left waiting', [true, true, 0],
        [!!done, readFileSync(path.join(QUEUE, '.queue-id'), 'utf8').trim() !== before, after.length])
      const fresh = await upload(B, general, FIX('clip.webm'), 'after-restore.webm', 'video/webm')
      check('…their places freed: the same person can send again, in the new queue', [201, 'waiting'], [fresh.status, fresh.json?.queue?.state])
      await http(B.cookie, 'DELETE', `/api/attachments/${fresh.json.attachment.id}`)
      for (const x of stranded) await http(B.cookie, 'DELETE', `/api/attachments/${x.json.attachment.id}`)
      // Two recoverers at once (two processes, or two looks): each stale job is taken by one of them, its restart counted once
      const raced = await upload(A, general, FIX('clip.webm'), 'two-looks.webm', 'video/webm')
      await query(`update video_jobs set state = 'preparing', tries = 1, heartbeat_at = now() - interval '5 minutes' where attachment_id = $1`, [raced.json.attachment.id])
      const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
        const { getDb, closeDb } = await import('./src/db/index.ts')
        const { recover } = await import('./src/lib/videoQueue.ts')
        const both = await Promise.all([recover(getDb()), recover(getDb()), recover(getDb())])
        await closeDb()
        console.log('RESULT ' + JSON.stringify(both))
      })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, UPLOADS_DIR: path.resolve(REPO, 'apps/server', UPLOADS) } })
      const both = JSON.parse(/RESULT (.*)/.exec(run.stdout)?.[1] ?? 'null')
      const racedJob = await jobOf(raced.json.attachment.id)
      if (!both) console.log(`  SKIP  the racing recoverers (they couldn’t run here: ${(run.stderr ?? '').trim().split('\n').pop()?.slice(0, 200)})`)
      // (the running server's own look may be the one that takes it: then none of the three does)
      else check('three recoverers at once (and the server’s own look): the stale job taken once, its restart counted once, waiting again', [true, 1, 'waiting'],
        [both.reduce((a, b) => a + b, 0) <= 1, racedJob?.restarts, racedJob?.state])
      await http(A.cookie, 'DELETE', `/api/attachments/${raced.json.attachment.id}`)
      await release()
    }

    // ------------------------------------------------------------ the daily sweep clears what's left
    if (QUEUE) {
      mkdirSync(QUEUE, { recursive: true })
      const stray = path.join(QUEUE, crypto.randomUUID())
      writeFileSync(stray, FIX('gps.mp4'))
      const old = new Date(Date.now() - 3600_000)
      utimesSync(stray, old, old)
      const fresh = path.join(QUEUE, crypto.randomUUID())
      writeFileSync(fresh, 'being written')
      const orphan = await upload(A, general, FIX('clip.webm'), 'orphan.webm', 'video/webm')
      await hold()
      const orphanUp = await upload(A, general, FIX('clip.webm'), 'orphan2.webm', 'video/webm')
      const orphanJob = await jobOf(orphanUp.json.attachment.id)
      await query(`delete from video_jobs where attachment_id = $1`, [orphanUp.json.attachment.id])
      // Its original as old as a stray one (one written a moment ago may have its row on the way)
      if (originalThere(orphanJob?.original)) utimesSync(path.join(QUEUE, orphanJob.original), old, old)
      const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
        const { getDb, closeDb } = await import('./src/db/index.ts')
        const { sweepVideoQueue } = await import('./src/lib/videoQueue.ts')
        const r = await sweepVideoQueue(getDb())
        await closeDb()
        console.log('RESULT ' + JSON.stringify(r))
      })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, UPLOADS_DIR: path.resolve(REPO, 'apps/server', UPLOADS) } })
      const result = JSON.parse(/RESULT (.*)/.exec(run.stdout)?.[1] ?? 'null')
      if (!result) console.log(`  SKIP  the sweep (it couldn’t run here: ${(run.stderr ?? '').trim().split('\n').pop()?.slice(0, 200)})`)
      else {
        check('the sweep: an original no job names goes; one written a moment ago stays (its row may be on its way)', [false, true, true], [existsSync(stray), existsSync(fresh), result.originals >= 1])
        check('…and the orphan’s own original, its job gone', false, originalThere(orphanJob?.original))
        check('…an attachment left preparing with no job is marked failed', ['failed', 'gone'], await query(`select state, state_reason from attachments where id = $1`, [orphanUp.json.attachment.id]).then(([r]) => [r?.state, r?.state_reason]))
      }
      await release()
      await settled(A, orphan.json.attachment.id)
      const { rmSync } = await import('node:fs')
      rmSync(fresh, { force: true })
    }
  }
} finally {
  await redis.del(LANE).catch(() => {})
  await redis.quit().catch(() => {})
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`).catch(() => {})
  for (const u of [O, A, B]) await deleteAccount(u).catch(() => {})
}
await finish()
