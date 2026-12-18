// The video service's side of lib/video.ts (0.10.0, S104): with VIDEO_SERVICE_DIR set, every ffmpeg and ffprobe run is a
// job file in this process's folder of the work volume, and what the service writes back is read as untrusted. A stand-in
// for the service here (docker/video/runner.c is the real one) answers jobs as told: the folders' modes, the job's
// fields, an answer read; an answer that's a link to another file never followed; a service that never claims a job
// leaves videos refused, its job taken back. Since F6's fix round 1, what a taken-over service (uid 990) can leave in the
// jobs folder or a video's folder: a link where the server will write its cancel, a FIFO where it will read, a folder
// of its own swapped for a link while the server removes the video's folder; and a service busy with every run.
// Since 0.10.2: "not answering" is said once both asks' jobs are taken back (the folder is looked at that instant), and
// a job taken back by giving up and by the claim check on one instant is taken back once, with no cancel left for it.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import fsp, { readFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = mkdtempSync(path.join(process.env.VIDEO_SERVICE_TEST_DIR || tmpdir(), 'slandr-video-service-'))
process.env.VIDEO_SERVICE_DIR = root
const { prepareVideo, probeVideoBytes, removeServiceFolder, videoToolsAvailable, videoServiceAnswers, VideoNotReady } = await import('../../src/lib/video.ts')

// The stand-in: claims each job (renamed, as the runner does), hands it to `answer`, writes .out and .done
let answer = null
// Which jobs the stand-in claims (all, unless told otherwise)
let claimIf = () => true
const seen = []
const stand = setInterval(() => {
  if (!answer) return
  for (const proc of readdirSync(root).filter((n) => n.startsWith('proc-'))) {
    const jobs = path.join(root, proc, 'jobs')
    for (const name of existsSync(jobs) ? readdirSync(jobs) : []) {
      if (!name.endsWith('.job')) continue
      const id = name.slice(0, -4)
      if (!claimIf(id)) continue
      try { renameSync(path.join(jobs, name), path.join(jobs, `${id}.run`)) } catch { continue }
      const fields = readFileSync(path.join(jobs, `${id}.run`), 'utf8').split('\0')
      const [header, tool, ms, maxOut, maxFile, count, ...rest] = fields
      const args = rest.slice(0, Number(count))
      seen.push({ header, tool, ms: Number(ms), maxOut: Number(maxOut), maxFile: Number(maxFile), args, tail: rest.slice(Number(count)) })
      const a = answer({ jobs, id, tool, args })
      // (null: claimed, never answered)
      if (!a) continue
      if (a.out !== undefined) writeFileSync(path.join(jobs, `${id}.out`), a.out)
      if (a.link) symlinkSync(a.link, path.join(jobs, `${id}.out`))
      writeFileSync(path.join(jobs, `${id}.done-tmp`), `${a.line}\n${a.err ?? ''}`)
      renameSync(path.join(jobs, `${id}.done-tmp`), path.join(jobs, `${id}.done`))
    }
  }
}, 20)
stand.unref()

const PROBED = JSON.stringify({ format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2.0' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 320, height: 240 }] })
const jobFiles = () => readdirSync(root).filter((n) => n.startsWith('proc-')).flatMap((p) => readdirSync(path.join(root, p, 'jobs')))

test('a run is a job in this process\'s folder, its fields as the runner reads them, its answer read', async () => {
  answer = ({ tool }) => (tool === 'ffprobe' ? { line: `exit 0 0 ${PROBED.length}`, out: PROBED } : { line: 'exit 0 0 0', out: '' })
  const got = await probeVideoBytes(Buffer.from('not really a video'), 'mp4')
  assert.deepEqual(got, { width: 320, height: 240, codec: 'h264', durationMs: 2000 })
  const job = seen.at(-1)
  assert.equal(job.header, 'slandr-video-job 1')
  assert.equal(job.tool, 'ffprobe')
  assert.equal(job.ms, 20_000)
  assert.deepEqual(job.tail, [''], 'every field ends with a NUL, nothing after the last')
  const input = job.args.at(-1)
  assert.match(input, new RegExp(`^${root}/proc-[0-9a-f]+/[0-9a-f]+/in\\.mp4$`), 'the input is copied into a video folder of the volume')
  const proc = readdirSync(root).find((n) => n.startsWith('proc-'))
  // The volume and the process's folder: the service's group may look, never change them; the jobs folder it writes in
  assert.equal(statSync(root).mode & 0o7777, 0o2750)
  assert.equal(statSync(path.join(root, proc)).mode & 0o7777, 0o2750)
  assert.equal(statSync(path.join(root, proc, 'jobs')).mode & 0o7777, 0o2770)
  assert.deepEqual(jobFiles(), [], 'the job\'s files are gone once read')
  assert.equal(existsSync(path.dirname(input)), false, 'and the video\'s folder')
})

test('an answer that is a link is never followed: a refusal, not the file it points at', async () => {
  const secret = path.join(root, 'secret.json')
  writeFileSync(secret, PROBED)
  answer = ({ tool }) => (tool === 'ffprobe' ? { line: `exit 0 0 ${PROBED.length}`, link: secret } : { line: 'exit 0 0 0', out: '' })
  await assert.rejects(probeVideoBytes(Buffer.from('x'), 'mp4'), (err) => err instanceof VideoNotReady && err.why === 'unreadable' && /ELOOP|symbolic link|not a file|isn/i.test(err.message))
  rmSync(secret)
})

// A prepare's steps as the stand-in sees them: the probe, the key frames, the bitstream filters, the copy (its output as
// `copy` says), the cover frame (none: a plain cover)
const preparing = (copy) => ({ tool, args }) => {
  if (tool === 'ffprobe') return args.includes('frame=key_frame') ? { line: 'exit 0 0 3', out: '1,\n' } : { line: `exit 0 0 ${PROBED.length}`, out: PROBED }
  if (args.includes('-bsfs')) return { line: 'exit 0 0 13', out: 'filter_units\n' }
  const out = args.at(-1)
  if (out.endsWith('out.mp4')) { copy(out); return { line: 'exit 0 0 0', out: '' } }
  return { line: 'exit 0 0 0', out: '' }
}

test('a prepared copy is taken only as a plain file, its folder closed to the service first', async () => {
  answer = preparing((out) => writeFileSync(out, 'the clean copy'))
  const ready = await prepareVideo(Buffer.from('x'), 'mp4', { maxBytes: 1 << 20 })
  assert.equal(ready.kind, 'mp4')
  assert.equal(ready.bytes, 'the clean copy'.length)
  assert.equal(readFileSync(ready.path, 'utf8'), 'the clean copy')
  assert.equal(statSync(path.dirname(ready.path)).mode & 0o7777, 0o2750, 'the service can no longer change what\'s in it')
  await ready.release()
  // The service leaving a link where the copy should be (to anything the server can read): refused, never stored
  const secret = path.join(root, 'secret.env')
  writeFileSync(secret, 'BETTER_AUTH_SECRET=not-for-the-service')
  answer = preparing((out) => symlinkSync(secret, out))
  await assert.rejects(prepareVideo(Buffer.from('x'), 'mp4', { maxBytes: 1 << 20 }), (err) => err instanceof VideoNotReady && err.why === 'unreadable')
  assert.deepEqual(readdirSync(readdirSync(root).filter((n) => n.startsWith('proc-')).map((p) => path.join(root, p))[0]).filter((n) => !n.startsWith('.') && n !== 'jobs'), [], 'its folder gone')
  rmSync(secret)
})

test('the tool failing, a limit, a signal: refused as unreadable or cut off as busy, as in the server\'s own process', async () => {
  answer = () => ({ line: 'exit 1 0 0', err: 'Invalid data found when processing input' })
  await assert.rejects(probeVideoBytes(Buffer.from('x'), 'mp4'), (err) => err instanceof VideoNotReady && err.why === 'unreadable' && /Invalid data/.test(err.message))
  answer = () => ({ line: 'signal 9 1 0' })
  await assert.rejects(probeVideoBytes(Buffer.from('x'), 'mp4'), (err) => err instanceof VideoNotReady && err.why === 'busy')
  answer = () => ({ line: 'error lost 0 0' })
  await assert.rejects(probeVideoBytes(Buffer.from('x'), 'mp4'), (err) => err instanceof VideoNotReady && err.why === 'busy')
  answer = () => ({ line: 'exit 0 0 99', out: 'x'.repeat((1 << 20) + 1) })
  await assert.rejects(probeVideoBytes(Buffer.from('x'), 'mp4'), (err) => err instanceof VideoNotReady, 'more than the run may print')
})

test('a service that answers, then one that never claims a job: videos refused, the job taken back', { timeout: 30_000 }, async () => {
  answer = () => ({ line: 'exit 0 0 7', out: 'version' })
  assert.equal(await videoToolsAvailable(), true)
  assert.equal(await videoServiceAnswers(1000), true)
  answer = null
  // Asked again once its half minute is up: here, at once, by moving the clock on
  const now = Date.now
  Date.now = () => now() + 31_000
  try {
    const started = now()
    assert.equal(await videoToolsAvailable(), false)
    const took = now() - started
    assert.ok(took >= 7_000 && took < 15_000, `its time and grace (5 s and 3 s), not longer: ${took} ms`)
  } finally { Date.now = now }
  assert.equal(await videoServiceAnswers(1000), false)
  assert.deepEqual(jobFiles(), [], 'nothing left for a service that comes back')
})

test('giving up and the claim check on one instant: the job taken back once, no cancel for a job that never ran', { timeout: 30_000 }, async () => {
  // An ask's time and grace (5 s and 3 s) are its claim time, so giving up and the claim check fall on one instant and
  // each took the job back with an unlink of its own. Whichever lost read "the service claimed it"; when that was
  // giving up, it wrote a cancel for a job that never ran, left until the ten-minute sweep (seen in about 1 run in 110: 8 of 900).
  // Here that order is forced: a job's first unlink waits until a second one has been answered, or 150 ms when no
  // second comes (taken back once: the fix)
  answer = null
  const unlink = fsp.unlink
  const held = new Map()
  fsp.unlink = (at, ...rest) => {
    if (!String(at).endsWith('.job')) return unlink(at, ...rest)
    const first = held.get(String(at))
    if (first) { const done = unlink(at, ...rest); done.then(first, first); return done }
    const second = new Promise((r) => { held.set(String(at), r) })
    return Promise.race([second, new Promise((r) => setTimeout(r, 150))]).then(() => unlink(at, ...rest))
  }
  syncBuiltinESMExports()
  // Asked again at once, whatever was asked before (the clock moved past the last ask's half minute and the test above's)
  const now = Date.now
  Date.now = () => now() + 70_000
  try {
    assert.equal(await videoToolsAvailable(), false)
    assert.equal(held.size, 2, 'both asks\' jobs were taken back through the held unlink')
    assert.deepEqual(jobFiles(), [], 'nothing in the jobs folder at the instant it says the service isn\'t answering')
    await new Promise((r) => setTimeout(r, 300))
    assert.deepEqual(jobFiles(), [], 'and nothing 300 ms later: no cancel for a job that never ran')
  } finally {
    Date.now = now
    fsp.unlink = unlink
    syncBuiltinESMExports()
  }
})

test('a cancel is never written through a link the service left at its name', async () => {
  const victim = path.join(root, 'victim-upload.webp')
  writeFileSync(victim, 'a picture someone uploaded')
  answer = ({ jobs, id }) => { symlinkSync(victim, path.join(jobs, `${id}.cancel`)); return null }
  const ac = new AbortController()
  setTimeout(() => ac.abort(new Error('the upload went away')), 300)
  await assert.rejects(probeVideoBytes(Buffer.from('x'), 'mp4', ac.signal))
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(readFileSync(victim, 'utf8'), 'a picture someone uploaded', 'the server\'s file as it was')
  rmSync(victim)
})

test('an answer left as a FIFO holds nothing: the next answer is read, and the server\'s file reads go on', { timeout: 30_000 }, async () => {
  let n = 0
  answer = ({ jobs, id }) => {
    if (++n === 1) { execFileSync('mkfifo', [path.join(jobs, `${id}.done`)]); return null }
    return { line: `exit 0 0 ${PROBED.length}`, out: PROBED }
  }
  const first = probeVideoBytes(Buffer.from('x'), 'mp4').then(() => 'answered', (e) => e)
  await new Promise((r) => setTimeout(r, 500))
  const t0 = Date.now()
  await probeVideoBytes(Buffer.from('x'), 'mp4')
  assert.ok(Date.now() - t0 < 2000, `the honest job answered in ${Date.now() - t0} ms`)
  assert.ok((await first) instanceof VideoNotReady, 'the FIFO is read as no answer, not waited on')
  // Four runs whose output is a FIFO: the server's four file threads stay free
  answer = ({ jobs, id }) => { execFileSync('mkfifo', [path.join(jobs, `${id}.out`)]); return { line: 'exit 0 0 2' } }
  const runs = [1, 2, 3, 4].map(() => probeVideoBytes(Buffer.from('x'), 'mp4').then(() => 'answered', (e) => e))
  await new Promise((r) => setTimeout(r, 1000))
  const t1 = Date.now()
  const r = await Promise.race([readFile(import.meta.filename).then(() => 'read'), new Promise((res) => setTimeout(() => res('still waiting'), 5000))])
  assert.equal(r, 'read', `a file read elsewhere: ${r} after ${Date.now() - t1} ms`)
  for (const x of await Promise.all(runs)) assert.ok(x instanceof VideoNotReady, 'a FIFO output is refused')
})

test('a folder removed while the service swaps folders of its own in it for links: nothing outside it goes', { timeout: 120_000 }, async () => {
  const victim = path.join(root, 'victim-dir')
  const racer = `const fs=require('fs');const [own,victim,i]=process.argv.slice(1);for(;;){try{fs.renameSync(own+'/d'+i,own+'/x'+i);fs.symlinkSync(victim,own+'/d'+i);fs.unlinkSync(own+'/d'+i);fs.renameSync(own+'/x'+i,own+'/d'+i)}catch{}}`
  let hits = 0
  const tries = Number(process.env.REMOVE_RACE_TRIES || 60)
  for (let t = 0; t < tries; t++) {
    rmSync(victim, { recursive: true, force: true }); mkdirSync(victim)
    for (let i = 0; i < 20; i++) writeFileSync(path.join(victim, `keep-${i}`), 'x')
    const dir = path.join(root, `proc-race${t}`, 'abcdef0123456789abcdef01'), own = path.join(dir, 'own')
    mkdirSync(own, { recursive: true })
    for (let i = 0; i < 8; i++) { mkdirSync(path.join(own, `d${i}`)); writeFileSync(path.join(own, `d${i}`, 'f'), 'x') }
    const racers = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => spawn(process.execPath, ['-e', racer, own, victim, String(i)], { stdio: 'ignore' }))
    await new Promise((r) => setTimeout(r, 100))
    // A video folder, then a stopped process's folder (as clearVideoWork removes it)
    await removeServiceFolder(dir)
    await removeServiceFolder(path.dirname(dir))
    for (const r of racers) { r.kill('SIGKILL'); await new Promise((d) => r.once('exit', d)) }
    if (readdirSync(victim).length < 20) hits++
    rmSync(path.dirname(dir), { recursive: true, force: true })
  }
  assert.equal(hits, 0, `${hits} of ${tries} removals took files from outside`)
})

test('a service busy with every run: a job unclaimed past the claim time waits while others are answered', { timeout: 60_000 }, async () => {
  let held = null
  const releaseAt = Date.now() + 13_000
  // The first job is left unclaimed for 13 s (every run busy); every other job is answered at once
  claimIf = (id) => { held ??= id; return id !== held || Date.now() > releaseAt }
  answer = () => ({ line: `exit 0 0 ${PROBED.length}`, out: PROBED })
  const waited = probeVideoBytes(Buffer.from('x'), 'mp4').then(() => 'answered', (e) => `${e.constructor.name}: ${e.message}`)
  const others = (async () => { while (Date.now() < releaseAt + 1000) { await probeVideoBytes(Buffer.from('y'), 'mp4'); await new Promise((r) => setTimeout(r, 1000)) } })()
  assert.equal(await waited, 'answered')
  await others
  claimIf = () => true
})

test.after(() => { clearInterval(stand); rmSync(root, { recursive: true, force: true }) })
