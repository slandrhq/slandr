import { spawn } from 'node:child_process'
import { constants, createReadStream, createWriteStream, existsSync, watch, type FSWatcher } from 'node:fs'
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { setPriority } from 'node:os'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import sharp from 'sharp'
import { config } from '../config.js'

/*
 * Videos (0.9.18): MP4 (H.264 or H.265, with AAC) and WebM (VP8, VP9 or AV1, with Opus or Vorbis), recognised by their
 * content (the container's first bytes, then ffprobe's reading of its streams), never by their name. Each is copied
 * without its metadata (location, camera, dates, chapters, any stream but one video and one sound: a GoPro's GPS track
 * goes with them), nothing re-encoded, an MP4 with its index at the front so it plays before it has all arrived; and one
 * frame is taken as its cover, kept as a picture's preview is (WebP, at most 1280 px). One a browser doesn't play, and
 * (0.9.19) every other video container (sniffOtherVideo), is a download, copied the same way without its metadata; one that
 * can't be read or got ready is refused, never kept as it came.
 *
 * ffmpeg and ffprobe run as programs of their own (the image's static build, LGPL, with only the demuxers, decoders and
 * filters this needs and no network): arguments as an array, never a shell; each step with a time limit, and where
 * prlimit is there, memory, CPU time, output size and open files bounded; at a lower priority than the server. Without
 * them (FFMPEG_PATH and FFPROBE_PATH, else ffmpeg and ffprobe on the PATH) every video is refused (0.9.19).
 *
 * In the published images (0.10.0, S104) they don't run here at all: VIDEO_SERVICE_DIR names the work volume shared
 * with the video service (deploy/compose.yml's `video`, docker/video/runner.c), a container of its own with its own
 * user, no network, no secrets and none of Linux's capabilities, which sees only that volume. Each run is a job file in
 * this process's folder there; the service runs the tool with the limits and the wall-clock kill, and writes what it
 * printed and how it ended beside it. A run's input is copied into its folder there (an upload's bytes, or an original
 * from the queue, which stays in UPLOADS_DIR, never seen by the service). While the service isn't answering, videos are
 * refused (videoToolsAvailable) and Health says so. Unset, everything runs here as before.
 */

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'
const PRLIMIT = ['/usr/bin/prlimit', '/bin/prlimit'].find((p) => existsSync(p))
/** Address space for one run: decoding one frame of a 4K AV1 video stays well inside it */
const MEMORY = (Number(process.env.VIDEO_MEMORY_MB) || 1536) * 1024 * 1024
const COVER_SIDE = 1280
// The largest frame a video may say it has (8K): past it, a download
const MAX_SIDE = 8192

const BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso8', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash', 'MSNV'])
const CODECS = {
  mp4: { video: new Set(['h264', 'hevc']), audio: new Set(['aac']) },
  webm: { video: new Set(['vp8', 'vp9', 'av1']), audio: new Set(['opus', 'vorbis']) },
} as const
export type VideoKind = keyof typeof CODECS
/** Whether a picture of this codec plays in the page in this container (what prepareVideo keeps as a video). */
export const playsInPage = (kind: VideoKind, codec: string) => (CODECS[kind].video as ReadonlySet<string>).has(codec)
export const VIDEO_TYPES: Record<VideoKind, string> = { mp4: 'video/mp4', webm: 'video/webm' }

/**
 * Which container the first bytes say this is, if one of the two: an MP4's `ftyp` box with an MP4 brand (a QuickTime
 * .mov's `qt  ` or a phone's 3GP is not one), or an EBML header whose DocType is `webm` (a Matroska .mkv's is `matroska`).
 */
export function sniffVideo(data: Buffer): VideoKind | null {
  if (data.length >= 12 && data.toString('latin1', 4, 8) === 'ftyp') return BRANDS.has(data.toString('latin1', 8, 12)) ? 'mp4' : null
  if (data.length >= 8 && data.readUInt32BE(0) === 0x1a45dfa3) {
    // The header's elements: DocType is 0x4282, its size a variable-length integer (one byte, 0x80 | n, for short ones)
    const head = data.subarray(0, Math.min(data.length, 64))
    const at = head.indexOf(Buffer.from([0x42, 0x82]))
    if (at < 0 || at + 3 > head.length) return null
    const size = head[at + 2] & 0x7f
    if (!(head[at + 2] & 0x80) || at + 3 + size > head.length) return null
    return head.toString('latin1', at + 3, at + 3 + size) === 'webm' ? 'webm' : null
  }
  return null
}

export class ToolFailed extends Error {
  // Cut off: killed past its time, or by a limit (prlimit's memory, CPU or output size), not a refusal of the file
  constructor(message: string, readonly cutOff = false) { super(message) }
}

/**
 * A video its caller won't take, known from ffprobe's reading before anything is copied (0.9.19: a tour video's H.265
 * or length): thrown by prepareVideo when `refuse` says why, so the work stops there.
 */
export class VideoRefused extends Error {
  constructor(readonly why: string, readonly codec: string, readonly durationMs: number) { super(why) }
}

interface RunLimits { ms: number; maxOut?: number; maxFile?: number; signal?: AbortSignal }
/** One run of ffmpeg or ffprobe: stdout, kept up to `maxOut` bytes. Killed past `ms`, or when `signal` aborts. */
function run(tool: string, args: string[], p: RunLimits): Promise<Buffer> {
  return SERVICE_DIR ? runInService(tool, args, p) : runHere(tool, args, p)
}

/** The run in this process (no VIDEO_SERVICE_DIR): as before 0.10.0. */
function runHere(tool: string, args: string[], p: RunLimits): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Given up before it began (the request gone, its time spent): not started at all
    if (p.signal?.aborted) return reject(p.signal.reason ?? new Error('aborted'))
    const cpu = Math.ceil(p.ms / 1000) * 2
    const [cmd, ...rest] = PRLIMIT
      ? [PRLIMIT, `--as=${MEMORY}`, `--cpu=${cpu}`, '--nofile=64', '--core=0', ...(p.maxFile ? [`--fsize=${p.maxFile}`] : []), '--', tool, ...args]
      : [tool, ...args]
    const child = spawn(cmd, rest, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
    try { if (child.pid) setPriority(child.pid, 10) } catch { /* the priority is a courtesy */ }
    const out: Buffer[] = []
    let size = 0, err = ''
    let killed = false
    const kill = () => { killed = true; child.kill('SIGKILL') }
    const timer = setTimeout(kill, p.ms)
    p.signal?.addEventListener('abort', kill, { once: true })
    child.stdout.on('data', (b: Buffer) => { size += b.length; if (size > (p.maxOut ?? 1 << 20)) kill(); else out.push(b) })
    child.stderr.on('data', (b: Buffer) => { if (err.length < 4000) err += b.toString() })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      p.signal?.removeEventListener('abort', kill)
      if (code === 0) resolve(Buffer.concat(out))
      // A signal (ours past its time, or a limit's: SIGXCPU, SIGXFSZ, SIGKILL) or running out of memory is a cut-off
      else reject(new ToolFailed(`${path.basename(tool)} exited ${code ?? signal}: ${err.trim().slice(0, 500)}`, killed || !!signal || /cannot allocate memory|out of memory|file too large/i.test(err)))
    })
  })
}

/** The video service's work volume (0.10.0, S104): unset, ffmpeg and ffprobe run in this process. */
const SERVICE_DIR = config.VIDEO_SERVICE_DIR ? path.resolve(config.VIDEO_SERVICE_DIR) : null
/** Whether videos are handed to the video service (VIDEO_SERVICE_DIR set) rather than run here. */
export const videoService = () => SERVICE_DIR !== null
// How long past its own time a run may take to be claimed and answered before it counts as cut off (the service stopped
// or busy with others): the job is then taken back, or cancelled
const SERVICE_GRACE_MS = 15_000
// A job the service hasn't claimed in this long (it claims within a twentieth of a second while it runs, sixteen at
// once): taken back, the service counted as not answering, and asked again before the next video is taken
const SERVICE_CLAIM_MS = 10_000
const SERVICE_POLL_MS = 100
// The most the server reads of a job's answer (its line and the tool's stderr, 4,000 bytes at most from the service)
const DONE_MAX = 16 * 1024
// How long reading one answer may take (a plain file on the volume's disk: milliseconds)
const READ_MS = 5_000

interface Waiting { done: (answer: string | null) => void }
// When the service last answered or claimed one of this process's jobs
let serviceSeenAt = 0
const serviceSeenRecently = () => Date.now() - serviceSeenAt < 1_000
const waiting = new Map<string, Waiting>()
// Jobs given up on (cancelled, or past their time) whose files go once the service answers them, or at the latest then
const abandoned = new Map<string, number>()
let poller: NodeJS.Timeout | null = null
let watcher: FSWatcher | null = null

/**
 * A file the service wrote, read without following a link (the service could leave one there pointing at anything the
 * server can read) and without waiting on it (O_NONBLOCK: a FIFO left there would hold one of the server's file threads
 * until something wrote to it), only when it's a plain file, at most `max` bytes (more is an error), within READ_MS
 */
async function readServiceFile(at: string, max: number): Promise<Buffer> {
  const fh = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let timer: NodeJS.Timeout | undefined
  try {
    const st = await fh.stat()
    if (!st.isFile()) throw new Error(`${path.basename(at)} isn't a file`)
    if (st.size > max) throw new Error(`${path.basename(at)} is larger than ${max} bytes`)
    const read = (async () => {
      const buf = Buffer.alloc(st.size)
      let at0 = 0
      while (at0 < buf.length) {
        const { bytesRead } = await fh.read(buf, at0, buf.length - at0, at0)
        if (!bytesRead) break
        at0 += bytesRead
      }
      return buf.subarray(0, at0)
    })()
    return await Promise.race([read, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${path.basename(at)} took past ${READ_MS} ms to read`)), READ_MS) })])
  } finally {
    clearTimeout(timer)
    await fh.close()
  }
}

/**
 * A file of the server's in a folder the service can write (the jobs folder, a video's folder while it's open): only
 * ever made new (O_CREAT|O_EXCL, which never follows a link left at its name), never opened if anything is there
 */
async function writeNew(at: string, data: string | Buffer) {
  const fh = await open(at, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640)
  try { await fh.writeFile(data) } finally { await fh.close() }
}
/** A name gone from a folder the service can write: unlinked (never followed, never a folder's contents). */
const unlinkName = (at: string) => unlink(at).then(() => true, () => false)

/**
 * A folder of the server's under the work volume, removed without ever going into anything the service made
 * (fs.rm's recursive walk checks a folder, then lists it by name: a link swapped in between is followed). The folder
 * is closed to the service first (2750: it can no longer add, rename or remove anything in it), then each name in it is
 * looked at once: anything but a folder (a file, a link, a FIFO) is unlinked, which never follows it; a folder is only
 * rmdir'd, which removes nothing in it, so one with something in it stays, for the runner to empty as its own user and
 * a later look to remove (leftovers). The one folder gone into is the server's own layout: a process's folder (`proc-*`,
 * a stopped one's at start) holds its jobs folder and its video folders, which the server made, so those are removed
 * the same way, one level and no deeper. True when the folder is gone.
 */
const me = process.getuid?.() ?? -1
export async function removeServiceFolder(dir: string, layout = path.basename(dir).startsWith('proc-')): Promise<boolean> {
  const st = await lstat(dir).catch(() => null)
  if (!st) return true
  if (!st.isDirectory()) return unlinkName(dir)
  if (st.uid !== me) return rmdir(dir).then(() => true, () => false)
  await chmod(dir, 0o2750).catch(() => {})
  let all = true
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const at = path.join(dir, name)
    const e = await lstat(at).catch(() => null)
    if (!e) continue
    if (e.isDirectory()) {
      if (layout && e.uid === me) all = (await removeServiceFolder(at, false)) && all
      else all = (await rmdir(at).then(() => true, () => false)) && all
    } else all = (await unlinkName(at)) && all
  }
  if (!all) { leftovers.add(dir); retryLeftovers(); return false }
  const gone = await rmdir(dir).then(() => true, () => false)
  if (gone) leftovers.delete(dir)
  return gone
}
const leftovers = new Set<string>()
let leftoverTimer: NodeJS.Timeout | null = null
function retryLeftovers() {
  if (leftoverTimer) return
  leftoverTimer = setTimeout(() => {
    leftoverTimer = null
    void (async () => { for (const dir of [...leftovers]) { leftovers.delete(dir); await removeServiceFolder(dir) } })()
  }, 30_000)
  leftoverTimer.unref()
}
/** The original gone from its folder once the copy exists: unlinked by name where the service can write there. */
const dropInput = (at: string) => (SERVICE_DIR ? unlinkName(at) : rm(at, { force: true }))
/** A video's work folder gone: the service's way (above) where there's one, else as before. */
const removeWorkFolder = (dir: string) => (SERVICE_DIR ? removeServiceFolder(dir).then(() => {}) : rm(dir, { recursive: true, force: true })).catch(() => {})

const jobFile = (id: string, ext: string) => path.join(PROC_DIR, 'jobs', `${id}${ext}`)
const jobFiles = (id: string) => Promise.all(['.job', '.run', '.out', '.done', '.done-tmp', '.cancel', '.job-tmp'].map((e) => unlinkName(jobFile(id, e))))

/** Looks for each waiting job's answer (and the answers to jobs given up on, whose files then go). */
async function lookForAnswers() {
  for (const [id, w] of waiting) {
    const answer = await readServiceFile(jobFile(id, '.done'), DONE_MAX).then((b) => b.toString(), (err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? null : `error unreadable 0 0\n${err.message}`))
    if (answer !== null) { serviceSeenAt = Date.now(); waiting.delete(id); w.done(answer) }
    // A job claimed is a sign of the service too
    else if (!serviceSeenRecently() && existsSync(jobFile(id, '.run'))) serviceSeenAt = Date.now()
  }
  for (const [id, since] of abandoned) {
    if (existsSync(jobFile(id, '.done')) || Date.now() - since > 10 * 60_000) { abandoned.delete(id); await jobFiles(id) }
  }
  if (!waiting.size && !abandoned.size) {
    if (poller) { clearInterval(poller); poller = null }
    watcher?.close()
    watcher = null
  }
}
let looking = false, lookAgain = false
const look = () => {
  // An answer that arrives during a look is looked for again straight after, not at the next poll
  if (looking) { lookAgain = true; return }
  looking = true
  void lookForAnswers().finally(() => { looking = false; if (lookAgain) { lookAgain = false; look() } })
}
function watchJobs() {
  if (!poller) { poller = setInterval(look, SERVICE_POLL_MS); poller.unref() }
  if (!watcher) {
    // The answer's rename is seen at once where the folder can be watched; the poll is there either way
    try { watcher = watch(path.join(PROC_DIR, 'jobs'), () => look()); watcher.unref(); watcher.on('error', () => { watcher?.close(); watcher = null }) } catch { watcher = null }
  }
}

/**
 * The run handed to the video service: a job file in this process's jobs folder (written under another name, then
 * renamed, so the service never reads half of one), its answer waited for. The service's limits are the ones runHere
 * sets; the server's own time limit is the run's and SERVICE_GRACE_MS more (the service stopped, or every one of its
 * runs busy), after which the job is taken back unstarted or cancelled, and it's cut off (busy, tried again later).
 */
async function runInService(tool: string, args: string[], p: RunLimits & { graceMs?: number; asking?: boolean }): Promise<Buffer> {
  if (p.signal?.aborted) throw p.signal.reason ?? new Error('aborted')
  const name = tool === FFPROBE ? 'ffprobe' : 'ffmpeg'
  if (args.some((a) => a.includes('\0'))) throw new ToolFailed(`${name}: an argument with a NUL in it`)
  await keepAlive()
  const id = randomBytes(12).toString('hex')
  const body = ['slandr-video-job 1', name, String(p.ms), String(p.maxOut ?? 1 << 20), String(p.maxFile ?? 0), String(args.length), ...args].map((f) => `${f}\0`).join('')
  await writeNew(jobFile(id, '.job-tmp'), body)
  // (a rename replaces whatever is at the new name, a link included, and never follows it)
  await rename(jobFile(id, '.job-tmp'), jobFile(id, '.job'))
  let unclaimed = false
  const answer = await new Promise<string | null>((resolve) => {
    let settled = false
    const end = (a: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(claim)
      p.signal?.removeEventListener('abort', onAbort)
      resolve(a)
    }
    waiting.set(id, { done: end })
    watchJobs()
    // The job taken back, asked once: giving up and the claim check can fall on the same instant (an ask's time and
    // grace are its claim time), and two unlinks would give two answers, the loser's reading as "the service claimed
    // it": a cancel written for a job that never ran, left until the sweep. Both read this one answer
    let takenBack: Promise<boolean> | null = null
    const takeBack = () => (takenBack ??= unlinkName(jobFile(id, '.job')))
    const giveUp = async () => {
      waiting.delete(id)
      // Never claimed (the service isn't there): taken back. Claimed: cancelled, its files gone once it's answered
      const taken = await takeBack()
      if (taken) { unclaimed = true; await jobFiles(id) }
      else {
        // A new file only: whatever the service left at that name (a link to a file of the server's) goes first, and
        // if it's put back meanwhile there's no cancel: the run is killed at its own time all the same
        await unlinkName(jobFile(id, '.cancel'))
        await writeNew(jobFile(id, '.cancel'), '').catch(() => {})
        abandoned.set(id, Date.now()); watchJobs()
      }
    }
    const timer = setTimeout(() => { void giveUp().finally(() => end(null)) }, p.ms + (p.graceMs ?? SERVICE_GRACE_MS))
    const claimMs = Math.min(SERVICE_CLAIM_MS, p.ms + (p.graceMs ?? SERVICE_GRACE_MS))
    const checkClaim = () => {
      // Still unclaimed while the service answers others (all its runs busy: VIDEO_PREPARES, or several servers on one
      // service): it waits on, its own time still running. Unclaimed with no sign of the service in that long: taken back
      // now rather than at the end of its time (claimed meanwhile: it runs on)
      if (!existsSync(jobFile(id, '.job'))) return
      if (Date.now() - serviceSeenAt < claimMs) { claim = setTimeout(checkClaim, claimMs); claim.unref(); return }
      void takeBack().then((taken) => { if (taken) { waiting.delete(id); unclaimed = true; void jobFiles(id).finally(() => end(null)) } })
    }
    let claim = setTimeout(checkClaim, claimMs)
    claim.unref()
    const onAbort = () => { void giveUp().finally(() => end(null)) }
    p.signal?.addEventListener('abort', onAbort, { once: true })
  })
  if (p.signal?.aborted) throw p.signal.reason ?? new Error('aborted')
  if (answer === null) {
    // Not answering: the next video waits for it to be asked again (videoToolsAvailable), and is refused if it still isn't
    if (!p.asking) { answering = false; available = null }
    throw new ToolFailed(`${name}: the video service ${unclaimed ? "didn't take the run" : "didn't answer in time"}`, true)
  }
  try {
    const [line = '', ...rest] = answer.split('\n')
    const err = rest.join('\n')
    const [how = 'error', what = 'bad-answer', killedWord = '0'] = line.split(' ')
    const killed = killedWord === '1'
    if (how === 'exit' && what === '0' && !killed) return await readServiceFile(jobFile(id, '.out'), p.maxOut ?? 1 << 20)
    // 'lost' (the service stopped mid-run) and 'no-room' say nothing about the file: cut off, as a run past its time
    if (how === 'error') throw new ToolFailed(`${name}: the video service couldn't run it (${what})`, what !== 'bad-job')
    // A signal (the service's past its time, or a limit's: SIGXCPU, SIGXFSZ, SIGKILL) or running out of memory is a cut-off
    throw new ToolFailed(`${name} exited ${how === 'exit' ? what : `on signal ${what}`}: ${err.trim().slice(0, 500)}`, killed || how === 'signal' || /cannot allocate memory|out of memory|file too large/i.test(err))
  } finally {
    await jobFiles(id)
  }
}

let available: Promise<boolean> | null = null
let availableAt = 0
let answering: boolean | null = null
/**
 * Whether ffmpeg and ffprobe are there to run: asked once here; with the video service (0.10.0), asked again every half
 * minute while it answers and every five seconds while it doesn't, so a service stopped or started again is seen.
 */
export function videoToolsAvailable(): Promise<boolean> {
  if (SERVICE_DIR) {
    if (!available || Date.now() - availableAt > (answering ? 30_000 : 5_000)) {
      availableAt = Date.now()
      const ask = (tool: string) => runInService(tool, ['-hide_banner', '-version'], { ms: 5_000, graceMs: 3_000, asking: true })
      // Both asks waited for, the one that failed first too: "not answering" is said once both jobs are taken back,
      // never with the second still in the folder a few milliseconds behind the first
      available = Promise.allSettled([ask(FFMPEG), ask(FFPROBE)]).then((asks) => asks.every((a) => a.status === 'fulfilled')).then((ok) => {
        if (ok !== answering) {
          if (ok) console.info(`The video service answers (${SERVICE_DIR}): videos are prepared there`)
          else console.warn(`The video service isn't answering (${SERVICE_DIR}): videos are refused until it does`)
        }
        answering = ok
        availableAt = Date.now()
        return ok
      })
    }
    return available
  }
  available ??= Promise.all([run(FFMPEG, ['-hide_banner', '-version'], { ms: 10_000 }), run(FFPROBE, ['-hide_banner', '-version'], { ms: 10_000 })])
    .then(() => true, () => false)
  return available
}
/**
 * Health's word on the video service (0.10.0): null when there's none (videos run here), else whether it answered the
 * last time it was asked (asked now when that was a while ago; a look that can't wait gets the last answer)
 */
export async function videoServiceAnswers(waitMs: number): Promise<boolean | null> {
  if (!SERVICE_DIR) return null
  const asked = videoToolsAvailable()
  return Promise.race([asked, new Promise<boolean>((r) => setTimeout(() => r(answering ?? false), waitMs).unref())])
}

interface Probed {
  format?: { format_name?: string; duration?: string }
  streams?: { index: number; codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string; disposition?: { attached_pic?: number }; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[]
}

export interface PreparedVideo {
  kind: VideoKind
  // The copy, a file in the work folder (streamed to storage from there, never read into memory), and its size
  path: string
  bytes: number
  // Takes the work folder away: the caller's, once the copy is stored
  release: () => Promise<void>
  cover: Buffer
  width: number
  height: number
  durationMs: number
  // Its picture's codec as ffprobe names it (h264, hevc, vp8, vp9, av1): a tour video (0.9.19) refuses H.265 (hevc),
  // which plays only in some browsers
  codec: string
}

/**
 * Where videos are worked on: beside the uploads (on their disk, not in memory), outside the stored keys, and left out
 * of backups. It holds originals still carrying their metadata for the moments they're worked on. With the video
 * service (0.10.0), the volume shared with it instead; the queue (below) stays here.
 */
const UPLOADS_VIDEO_DIR = path.join(path.resolve(config.UPLOADS_DIR), '.video')
export const VIDEO_WORK_DIR = SERVICE_DIR ?? UPLOADS_VIDEO_DIR

/**
 * Originals waiting their turn (0.9.19, part twelve, lib/videoQueue.ts): in the work folder too, so they're never served
 * and never backed up (the backup service leaves out .video), and kept across a restart, each until its clean copy
 * exists or its job ends.
 */
export const VIDEO_QUEUE_DIR = path.join(UPLOADS_VIDEO_DIR, 'queue')

/**
 * Each server process works in a folder of its own (0.9.19, part twelve), `proc-<random>`, with an `.alive` file it
 * touches every half minute: a second process starting on the same disk clears only what a stopped one left.
 *
 * With the video service (0.10.0) the modes keep each side to its own: the volume and each process's folder are the
 * server's, the service's group may look in them but never add, rename or remove anything there (2750); the jobs folder
 * and a video's folder, once its original is in it, are the two it writes in (2770). So the service can't put a link
 * where the server will read (a result is read without following one, and its folder closed to the service first) or
 * write the server's input for it.
 */
const PROC_DIR = path.join(VIDEO_WORK_DIR, `proc-${randomBytes(6).toString('hex')}`)
const ALIVE_MS = 30_000
let alive: NodeJS.Timeout | null = null
let aliveMaking: Promise<void> | null = null
async function keepAlive() {
  if (alive) return
  aliveMaking ??= makeAlive().finally(() => { aliveMaking = null })
  return aliveMaking
}
async function makeAlive() {
  if (alive) return
  if (SERVICE_DIR) {
    // The volume as the image makes it (the server's, group slandr-video, 2750); a folder made otherwise (a platform's
    // bind mount) is given those modes where it's the server's to give
    await chmod(SERVICE_DIR, 0o2750).catch(() => {})
    await mkdir(PROC_DIR, { mode: 0o750 })
    await chmod(PROC_DIR, 0o2750)
    await mkdir(path.join(PROC_DIR, 'jobs'), { mode: 0o770 })
    await chmod(path.join(PROC_DIR, 'jobs'), 0o2770)
  } else await mkdir(PROC_DIR, { recursive: true })
  const touch = () => writeFile(path.join(PROC_DIR, '.alive'), String(Date.now())).catch(() => {})
  await touch()
  alive = setInterval(touch, ALIVE_MS)
  alive.unref()
}

/**
 * Anything a stop left in the work folder (a crash mid-copy) goes when the server starts: the folders of processes that
 * stopped and anything from before them. The queue's originals stay, and so does a live process's work. A process is
 * judged by what its `.alive` says (its own clock's time, not the file's mtime): one that says it was touched within four
 * touches is looked at again 45 seconds later, and goes then if it hasn't been touched since.
 */
const aliveSeen = new Map<string, string>()
let secondLook = false
// What a stopped process left: under the work volume the service's way (removeServiceFolder), beside the uploads (the
// server's alone) as before
const removeLeft = (at: string) => (SERVICE_DIR && at.startsWith(SERVICE_DIR + path.sep) ? removeServiceFolder(at).then(() => {}) : rm(at, { recursive: true, force: true })).catch(() => {})
export async function clearVideoWork(again = false) {
  // With the video service (0.10.0), its volume, and what an earlier version left beside the uploads
  const left = [
    ...(await readdir(VIDEO_WORK_DIR).catch(() => [] as string[])).map((name) => ({ name, at: path.join(VIDEO_WORK_DIR, name) })),
    ...(SERVICE_DIR ? (await readdir(UPLOADS_VIDEO_DIR).catch(() => [] as string[])).map((name) => ({ name, at: path.join(UPLOADS_VIDEO_DIR, name) })) : []),
  ]
  for (const { name, at } of left) {
    if (at === VIDEO_QUEUE_DIR || at === PROC_DIR) continue
    if (name.startsWith('proc-')) {
      const says = (await readFile(path.join(at, '.alive'), 'utf8').catch(() => '')).trim()
      if (again) {
        // Kept at the first look: gone now only if it wasn't touched in between
        if (aliveSeen.has(name) && aliveSeen.get(name) === says) await removeLeft(at)
        continue
      }
      const when = Number(says)
      if (Number.isFinite(when) && when > 0 && Math.abs(Date.now() - when) < ALIVE_MS * 4) { aliveSeen.set(name, says); continue }
    }
    if (again) continue
    await removeLeft(at)
  }
  if (!again && !secondLook && aliveSeen.size) {
    secondLook = true
    setTimeout(() => { secondLook = false; void clearVideoWork(true).finally(() => aliveSeen.clear()) }, 45_000).unref()
  }
}

/**
 * A temporary folder for one video, in this process's own. With the video service (0.10.0) it's the server's alone until
 * its original is in it (openFolder), and closed to the service again before its result is read (closeFolder).
 */
async function workFolder() {
  await keepAlive()
  const dir = path.join(PROC_DIR, randomBytes(12).toString('hex'))
  await mkdir(dir, SERVICE_DIR ? { mode: 0o700 } : { recursive: true })
  return dir
}
async function openFolder(dir: string) {
  if (SERVICE_DIR) await chmod(dir, 0o2770)
}
/**
 * The result the caller will store, once nothing more runs on it: its folder closed to the service (it can't swap the
 * file for another, or a link, from now), and the file checked to be a plain one of its own. Its size as it is now.
 */
async function closeFolder(dir: string, file: string) {
  if (!SERVICE_DIR) return (await stat(file)).size
  await chmod(dir, 0o2750)
  const st = await lstat(file)
  if (!st.isFile() || st.nlink !== 1) throw new VideoNotReady('unreadable', `${path.basename(file)} from the video service isn't a plain file`)
  return st.size
}

/**
 * A video that couldn't be got ready (0.9.19, part ten): 'busy' when a step was cut off (its time, or its memory, CPU
 * or output size under prlimit), 'unreadable' when ffmpeg can't read it as what its first bytes say. Either way its
 * original, metadata and all, is never kept: the caller refuses it.
 */
export class VideoNotReady extends Error {
  constructor(readonly why: 'busy' | 'unreadable', detail: string) { super(detail) }
}
const notReady = (err: unknown) => new VideoNotReady(err instanceof ToolFailed && err.cutOff ? 'busy' : 'unreadable', err instanceof Error ? err.message : String(err))

/**
 * Other video containers (0.9.19, part ten and eleven), by their first bytes: a QuickTime .mov (an iPhone's, with its
 * location; with an `ftyp` of `qt  `, or none, starting with its `moov`, `mdat`, `wide`, `free` or `skip` box), a phone's
 * 3GP, any other ISO media file that isn't a picture (a Sony XAVC, a Canon, a CMAF or F4V file: `isobmff`), a Matroska
 * .mkv, an AVI (its INFO tags), an MPEG transport stream (a camcorder's .mts or .m2ts, its service names), a WMV/ASF
 * (its title and author) and an FLV (its onMetaData). They don't play in every browser, so they're downloads; their
 * metadata goes all the same (stripVideo).
 */
export type OtherVideoKind = 'mov' | '3gp' | 'isobmff' | 'mkv' | 'avi' | 'ts' | 'm2ts' | 'asf' | 'flv'
interface Other { format: string; demux: string; type: string; extension: string; keeps: string[]; muxArgs?: string[] }
const OTHER: Record<OtherVideoKind, Other> = {
  mov: { format: 'mov', demux: 'mov', type: 'video/quicktime', extension: 'mov', keeps: ['mov', 'qt'] },
  '3gp': { format: '3gp', demux: 'mov', type: 'video/3gpp', extension: '3gp', keeps: ['3gp', '3g2'] },
  // Served as a download all the same: only the two kinds prepareVideo makes are ever a video's type
  // (an audio-only M4A or M4B audiobook keeps its own extension, 0.9.19 part twelve)
  isobmff: { format: 'mp4', demux: 'mov', type: 'application/octet-stream', extension: 'mp4', keeps: ['mp4', 'm4v', 'f4v', 'mp4v', 'xavc', 'm4a', 'm4b'] },
  mkv: { format: 'matroska', demux: 'matroska', type: 'video/x-matroska', extension: 'mkv', keeps: ['mkv'] },
  avi: { format: 'avi', demux: 'avi', type: 'video/x-msvideo', extension: 'avi', keeps: ['avi'] },
  ts: { format: 'mpegts', demux: 'mpegts', type: 'video/mp2t', extension: 'ts', keeps: ['ts', 'mts', 'm2ts', 'm2t', 'tod', 'mod'] },
  m2ts: { format: 'mpegts', demux: 'mpegts', type: 'video/mp2t', extension: 'm2ts', keeps: ['m2ts', 'mts', 'ts', 'm2t'], muxArgs: ['-mpegts_m2ts_mode', '1'] },
  asf: { format: 'asf', demux: 'asf', type: 'video/x-ms-asf', extension: 'wmv', keeps: ['wmv', 'asf'] },
  flv: { format: 'flv', demux: 'flv', type: 'video/x-flv', extension: 'flv', keeps: ['flv'] },
}
/** What an other container's video is served as once it's a download (its type while it waits its turn, too). */
export const otherVideoType = (kind: OtherVideoKind) => OTHER[kind].type
const MOV: Other = OTHER.mov
const MKV: Other = OTHER.mkv

/**
 * An ISO media file's brands that are pictures, not videos (HEIF and HEIC, AVIF, their sequences) or a Canon CR3 raw:
 * left to the pictures' rules (lib/imageEncode.ts), never copied as a video.
 */
export const IMAGE_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'mif2', 'msf1', 'avif', 'avis', 'avio', 'crx '])
/** An audio-only ISO media file by its brand (an M4A, an M4B audiobook, a protected M4P): "audio", not "video", in what's said. */
export const AUDIO_BRANDS = new Set(['M4A ', 'M4B ', 'M4P '])
/** The `ftyp`'s major brand, if the file starts with one. */
export const majorBrand = (data: Buffer) => (data.length >= 12 && data.toString('latin1', 4, 8) === 'ftyp' ? data.toString('latin1', 8, 12) : null)

/** A list `ffmpeg -muxers` or `-demuxers` prints, as a set of names ("matroska,webm" is two). Rejects when it can't be read. */
const formatList = (flag: '-muxers' | '-demuxers', line: RegExp) => run(FFMPEG, ['-hide_banner', flag], { ms: 10_000 })
  .then((out) => new Set(out.toString().split('\n').map((l) => line.exec(l)?.[1]).filter((m): m is string => !!m).flatMap((m) => m.split(','))))
let muxers: Promise<Set<string>> | null = null
let demuxers: Promise<Set<string>> | null = null
/**
 * The containers this ffmpeg writes (asked once it answers: a failed ask, ffmpeg busy or briefly missing, isn't kept,
 * and is asked again next time): the image's has mov, 3gp, matroska, avi, mpegts, asf and flv since 0.9.19; one without
 * a container's own writes matroska or mov instead.
 */
function canWrite(format: string) {
  muxers ??= formatList('-muxers', /^\s*[D ]E[ d]?\s+(\S+)/).catch((err) => { muxers = null; throw err })
  return muxers.then((m) => m.has(format), () => false)
}
/** The containers this ffmpeg reads (the same): the image's reads avi, mpegts, asf and flv since 0.9.19, part eleven. */
function canRead(format: string) {
  demuxers ??= formatList('-demuxers', /^\s*D[ E]?[ d]?\s+(\S+)/).catch((err) => { demuxers = null; throw err })
  return demuxers.then((m) => m.has(format), () => false)
}

/**
 * H.264's SEI user data (0.9.19, part twelve): a camcorder (AVCHD) writes its date, time and GPS there, inside the
 * picture's own stream, where taking the container's metadata away doesn't reach. Every H.264 stream is copied through
 * filter_units with SEI (NAL type 6) removed: nothing else in the stream is touched, nothing re-encoded. An H.265 stream's
 * SEI stays (its HDR metadata lives there). An ffmpeg without filter_units (one older than the image's, named by
 * FFMPEG_PATH) can't do it: such a video is refused as busy, never kept with it.
 */
const H264_SEI_OFF = ['-bsf:v', 'filter_units=remove_types=6']
let bsfs: Promise<Set<string>> | null = null
function canFilter(name: string) {
  bsfs ??= run(FFMPEG, ['-hide_banner', '-bsfs'], { ms: 10_000 }).then((out) => new Set(out.toString().split('\n').map((l) => l.trim()).filter((l) => /^[a-z0-9_]+$/.test(l))))
    .catch((err) => { bsfs = null; throw err })
  return bsfs.then((b) => b.has(name), () => false)
}
/** What copying this stream needs: SEI removed from H.264 (VideoNotReady 'busy' where this ffmpeg can't). */
async function streamArgs(codec: string | undefined) {
  if (codec !== 'h264') return []
  if (!(await canFilter('filter_units'))) throw new VideoNotReady('busy', 'this ffmpeg can’t remove H.264’s SEI (no filter_units)')
  return H264_SEI_OFF
}
/**
 * Whether an H.264 stream has an IDR picture (a key frame) among its first 60 frames, by ffprobe decoding them on one
 * thread. One it can't read that way counts as having none: kept as a download, never a player that shows nothing. Cut
 * off (its time, a limit, out of memory) says nothing about the file: VideoNotReady('busy'), tried again later.
 * `runner` is the tests' stand-in for ffprobe.
 */
export async function startsWithIdr(input: string, demux: string[], index: number, signal?: AbortSignal, runner: typeof run = run) {
  const out = await runner(FFPROBE, ['-hide_banner', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file', ...demux, '-select_streams', String(index), '-read_intervals', '%+#60',
    '-show_entries', 'frame=key_frame', '-of', 'csv=p=0', input], { ms: 20_000, signal })
    .catch((err: unknown) => {
      if (signal?.aborted) throw err
      if (err instanceof ToolFailed && err.cutOff) throw notReady(err)
      return Buffer.alloc(0)
    })
  return out.toString().split('\n').some((l) => l.trim().startsWith('1'))
}

/** The first video stream's codec in another container, by ffprobe (null when it can't say). */
async function codecIn(input: string, demux: string[], signal?: AbortSignal) {
  const out = await run(FFPROBE, ['-hide_banner', '-v', 'error', '-protocol_whitelist', 'file', ...demux, '-select_streams', 'V:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', input], { ms: 20_000, signal })
    .catch((err) => { if (signal?.aborted) throw err; return Buffer.alloc(0) })
  return out.toString().trim().split('\n')[0] || null
}

const ASF_GUID = Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex')
// QuickTime files from before `ftyp` (and some still) start with one of these boxes
const QT_BOXES = new Set(['moov', 'mdat', 'wide', 'free', 'skip', 'pnot'])
/**
 * An MPEG transport stream: the 0x47 sync byte every `size` bytes from `from`, five packets of it at least (0.9.19, part
 * twelve: three, or two in a short file, took a GIF, whose first byte is 0x47, for one)
 */
const SYNCS = 5
const syncs = (data: Buffer, from: number, size: number) => {
  if (data.length < from + SYNCS * size) return false
  for (let i = 0; i < SYNCS; i++) if (data[from + i * size] !== 0x47) return false
  return true
}

export function sniffOtherVideo(data: Buffer): OtherVideoKind | null {
  const brand = majorBrand(data)
  if (brand !== null) {
    if (brand === 'qt  ') return 'mov'
    if (/^3g[p2]/.test(brand)) return '3gp'
    // The two a browser plays are sniffVideo's; a picture's or a raw's are the pictures'
    if (BRANDS.has(brand) || IMAGE_BRANDS.has(brand)) return null
    return 'isobmff'
  }
  if (data.length >= 8 && data.readUInt32BE(0) === 0x1a45dfa3) {
    const head = data.subarray(0, Math.min(data.length, 64))
    const at = head.indexOf(Buffer.from([0x42, 0x82]))
    if (at < 0 || at + 3 > head.length || !(head[at + 2] & 0x80)) return null
    const size = head[at + 2] & 0x7f
    return at + 3 + size <= head.length && head.toString('latin1', at + 3, at + 3 + size) === 'matroska' ? 'mkv' : null
  }
  // A RIFF file whose form is `AVI ` (a WAV's is `WAVE`)
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'AVI ') return 'avi'
  if (data.length >= 16 && data.subarray(0, 16).equals(ASF_GUID)) return 'asf'
  if (data.length >= 9 && data.toString('latin1', 0, 3) === 'FLV' && data[3] === 1) return 'flv'
  if (data.length >= 12 && QT_BOXES.has(data.toString('latin1', 4, 8)) && data.readUInt32BE(0) >= 8) return 'mov'
  // A GIF is never a transport stream, whatever its bytes
  if (data.toString('latin1', 0, 4) === 'GIF8') return null
  if (syncs(data, 0, 188)) return 'ts'
  // A Blu-ray or AVCHD .m2ts: four bytes of time before each packet
  if (syncs(data, 4, 192)) return 'm2ts'
  return null
}

/**
 * A video kept as a download, its metadata gone (stripVideo): a file in the work folder, as a prepared video's copy. Its
 * name keeps its own extension when it's one of `keeps`, else takes `extension` (a .avi copied into a .mkv is named so).
 */
export interface StrippedVideo {
  kind: 'stripped'; path: string; bytes: number; release: () => Promise<void>; contentType: string; extension: string; keeps?: string[]
  // Why an MP4 or WebM became a download: its H.264 has no key frame near its start (0.9.19, part twelve)
  why?: 'no-keyframe'
}

const STRIP = ['-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact']
const COMMON = ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe']

/**
 * Its pictures and sounds copied as they are into the same kind of container, nothing re-encoded, without the
 * container's metadata (location, camera, dates, titles), chapters, data tracks or attached pictures. Throws
 * VideoNotReady when it can't be done: the original is never what's kept.
 */
async function strip(dir: string, input: string, demux: string[], format: string, extension: string, p: { signal?: AbortSignal; maxBytes: number }, muxArgs: string[] = [], videoArgs: string[] = []) {
  const output = path.join(dir, `stripped.${extension}`)
  try {
    await run(FFMPEG, [...COMMON, ...demux, '-i', input, '-map', '0:V?', '-map', '0:a?', '-c', 'copy', ...videoArgs, ...STRIP, ...muxArgs, '-f', format, '-y', output],
      { ms: 180_000, maxFile: p.maxBytes + (1 << 20), signal: p.signal })
  } catch (err) {
    if (p.signal?.aborted) throw err
    throw notReady(err)
  }
  return output
}

/**
 * The original to work on: its bytes (written into the work folder), or (0.9.19, part twelve) a file waiting in the
 * queue's folder (lib/videoQueue.ts), read where it lies. Either way it's removed the moment the clean copy exists.
 */
export type VideoInput = Buffer | { path: string }
async function placeInput(input: VideoInput, dir: string, name: string) {
  // With the video service (0.10.0), a queued original is copied in: the queue's folder is the server's alone
  if (!Buffer.isBuffer(input) && !SERVICE_DIR) return input.path
  const at = path.join(dir, name)
  // A new file (never one already there, nor through a link), in the folder's group, the service's, which may read it
  // (copyFile would keep the queued original's own group); the folder is still the server's alone here
  if (Buffer.isBuffer(input)) await writeFile(at, input, { flag: 'wx', mode: 0o640 })
  else await pipeline(createReadStream(input.path), createWriteStream(at, { flags: 'wx', mode: 0o640 }))
  await openFolder(dir)
  return at
}

/** Another container's video (OtherVideoKind), kept as a download without its metadata. */
export async function stripVideo(data: VideoInput, kind: OtherVideoKind, p: { signal?: AbortSignal; maxBytes: number }): Promise<StrippedVideo> {
  const dir = await workFolder()
  const release = () => removeWorkFolder(dir)
  try {
    const input = await placeInput(data, dir, 'in')
    const o = OTHER[kind]
    const demux = ['-f', o.demux, ...(o.demux === 'mov' ? ['-enable_drefs', '0'] : [])]
    // An ffmpeg that can't read the container at all (one older than the image's part-eleven build) is the server's
    // shortcoming, not the file's: refused as busy, to try again, never kept as it came
    if (!(await canRead(o.demux))) throw new VideoNotReady('busy', `this ffmpeg doesn't read ${o.demux}`)
    // Into the same container; where this ffmpeg can't write that one (or its streams don't fit), a WebM for a .mkv's
    // WebM streams, then a Matroska .mkv (which takes nearly any stream), then a QuickTime .mov; the name follows
    // An H.264 stream's SEI goes too (a camcorder's date and GPS)
    const videoArgs = await streamArgs((await codecIn(input, demux, p.signal)) ?? undefined)
    const tries: Other[] = [o, ...(kind === 'mkv' ? [{ format: 'webm', demux: 'matroska', type: 'video/webm', extension: 'webm', keeps: ['webm'] }] : []), MKV, MOV]
      .filter((t, i, all) => all.findIndex((u) => u.format === t.format && u.extension === t.extension) === i)
    let last: unknown = null
    for (const t of tries) {
      if (!(await canWrite(t.format))) continue
      try {
        const output = await strip(dir, input, demux, t.format, t.extension, p, t === o ? o.muxArgs : undefined, videoArgs)
        await dropInput(input)
        return { kind: 'stripped', path: output, bytes: await closeFolder(dir, output), release, contentType: t.type, extension: t.extension, keeps: t.keeps }
      } catch (err) {
        // Cut off (busy) or given up: no other container will do better
        if (!(err instanceof VideoNotReady) || err.why === 'busy') throw err
        last = err
      }
    }
    // None written: a refusal, unreadable when ffmpeg tried and couldn't, busy when this ffmpeg writes none of them
    throw last ?? new VideoNotReady('busy', `this ffmpeg writes none of the containers for a ${kind}`)
  } catch (err) {
    await release()
    throw err
  }
}

// The container read as the one its first bytes said, whatever ffmpeg would guess; an MP4's references to other files
// (data references) never followed. Both matter where FFMPEG_PATH names a distribution's full build.
const demuxFor = (kind: VideoKind) => (kind === 'mp4' ? ['-f', 'mov', '-enable_drefs', '0'] : ['-f', 'matroska'])

/** ffprobe's reading of the container and its streams: VideoNotReady when it can't read them, or is cut off. */
async function readStreams(input: string, kind: VideoKind, signal?: AbortSignal): Promise<Probed> {
  try {
    return JSON.parse((await run(FFPROBE, ['-hide_banner', '-v', 'error', '-protocol_whitelist', 'file', ...demuxFor(kind), '-print_format', 'json', '-show_format', '-show_streams', input], { ms: 20_000, signal })).toString()) as Probed
  } catch (err) {
    if (signal?.aborted) throw err
    throw notReady(err)
  }
}

type ProbedStream = NonNullable<Probed['streams']>[number]
/** Turned a quarter (a phone held upright): shown the other way round. */
function turned(video: ProbedStream) {
  const rotation = Number(video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0)
  return Math.abs(Math.round(rotation / 90)) % 2 === 1
}

/**
 * What an MP4 or WebM waiting its turn (0.9.19, part twelve) is, read before it waits: its picture's size as it plays
 * (for the "Preparing video…" box), its codec and its length (a tour video's H.265 or length refused at once), all null
 * when it isn't one a browser plays (it will be a download). Throws VideoNotReady when ffprobe can't read it at all
 * ('unreadable', refused at once) or is cut off ('busy': it waits all the same, its size unknown). Only ffprobe runs,
 * over the container's headers, for a moment: the copy itself waits for the queue.
 */
export async function probeVideo(input: string, kind: VideoKind, signal?: AbortSignal): Promise<{ width: number | null; height: number | null; codec: string | null; durationMs: number | null }> {
  const probed = await readStreams(input, kind, signal)
  const video = (probed.streams ?? []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const seconds = Number(probed.format?.duration ?? video?.duration)
  const durationMs = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null
  if (!video?.width || !video.height || video.width > MAX_SIDE || video.height > MAX_SIDE) return { width: null, height: null, codec: video?.codec_name ?? null, durationMs }
  const sideways = turned(video)
  return { width: sideways ? video.height : video.width, height: sideways ? video.width : video.height, codec: video.codec_name ?? null, durationMs }
}

/**
 * probeVideo of an upload's bytes (lib/videoQueue.ts's look before it waits), in a work folder of its own, gone after.
 */
export async function probeVideoBytes(data: Buffer, kind: VideoKind, signal?: AbortSignal) {
  const dir = await workFolder()
  try {
    return await probeVideo(await placeInput(data, dir, `in.${kind}`), kind, signal)
  } finally {
    await removeWorkFolder(dir)
  }
}

/**
 * The video, ready to store: copied without its metadata, with its cover, size and length. When its streams aren't
 * ones a browser plays (another codec, too large a frame, no picture), it's kept as a download instead, still copied
 * without its metadata (0.9.19). Throws VideoNotReady when ffmpeg can't read it or a step is cut off, and its cover is
 * a plain one when no frame can be taken: no path keeps the original.
 */
export async function prepareVideo(data: VideoInput, kind: VideoKind, p: { signal?: AbortSignal; maxBytes: number; refuse?: (found: { codec: string; durationMs: number }) => string | null }): Promise<PreparedVideo | StrippedVideo> {
  const dir = await workFolder()
  const release = () => removeWorkFolder(dir)
  let kept = false
  try {
    const input = await placeInput(data, dir, `in.${kind}`), output = path.join(dir, `out.${kind}`)
    const demux = demuxFor(kind)
    const probed = await readStreams(input, kind, p.signal)
    // Not one a browser plays: a download, its metadata gone all the same
    const asFile = async (why?: StrippedVideo['why']): Promise<StrippedVideo> => {
      const first = (probed.streams ?? []).find((x) => x.codec_type === 'video' && !x.disposition?.attached_pic)
      const stripped = await strip(dir, input, demux, kind === 'webm' ? 'matroska' : 'mp4', kind, p, [], await streamArgs(first?.codec_name))
      await dropInput(input)
      const bytes = await closeFolder(dir, stripped)
      kept = true
      return { kind: 'stripped', path: stripped, bytes, release, contentType: 'application/octet-stream', extension: kind, ...(why && { why }) }
    }
    const formats = (probed.format?.format_name ?? '').split(',')
    if (!formats.includes(kind === 'mp4' ? 'mp4' : 'webm')) return await asFile()
    const streams = probed.streams ?? []
    const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
    const audio = streams.find((s) => s.codec_type === 'audio')
    if (!video?.codec_name || !CODECS[kind].video.has(video.codec_name)) return await asFile()
    if (audio && (!audio.codec_name || !CODECS[kind].audio.has(audio.codec_name))) return await asFile()
    if (!video.width || !video.height || video.width > MAX_SIDE || video.height > MAX_SIDE) return await asFile()
    const seconds = Number(probed.format?.duration ?? video.duration)
    if (!Number.isFinite(seconds) || seconds <= 0) return await asFile()
    // An H.264 stream with no IDR picture near its start (a broadcast's or a camcorder's cut mid-way, refreshed a slice at
    // a time): it starts decoding at a recovery point that only its SEI marks, and the SEI goes from every copy, so
    // Chromium and Firefox would show nothing. It's a download instead, its SEI gone all the same (0.9.19, part twelve)
    if (video.codec_name === 'h264' && !(await startsWithIdr(input, demux, video.index, p.signal))) return await asFile('no-keyframe')
    // What the caller won't take, said before the copy (a tour video's H.265 or length, 0.9.19)
    const why = p.refuse?.({ codec: video.codec_name, durationMs: Math.round(seconds * 1000) })
    if (why) throw new VideoRefused(why, video.codec_name, Math.round(seconds * 1000))
    const sideways = turned(video)
    // One video and one sound, as they are, and nothing else: none of the container's metadata, chapters, data tracks or
    // the muxer's own name, nor (0.9.19, part twelve) an H.264 stream's SEI; nothing else inside the streams is touched,
    // nothing re-encoded
    const videoArgs = await streamArgs(video.codec_name)
    try {
      await run(FFMPEG, [...COMMON, ...demux, '-i', input, '-map', `0:${video.index}`, ...(audio ? ['-map', `0:${audio.index}`] : []), '-c', 'copy', ...videoArgs, ...STRIP,
        ...(kind === 'mp4' ? ['-movflags', '+faststart', ...(video.codec_name === 'hevc' ? ['-tag:v', 'hvc1'] : [])] : []),
        '-f', kind, '-y', output], { ms: 180_000, maxFile: p.maxBytes + (1 << 20), signal: p.signal })
    } catch (err) {
      if (p.signal?.aborted) throw err
      throw notReady(err)
    }
    // The original, metadata and all, goes now; the copy waits in the folder until it's stored
    await dropInput(input)
    const width = sideways ? video.height : video.width, height = sideways ? video.width : video.height
    // Its cover: a frame a little way in (the first is often black), turned as it plays, no larger than needed; a plain
    // one of its shape when no frame can be taken
    const at = seconds > 2 ? Math.min(1, seconds / 4) : 0
    const frame = async (from: number) => run(FFMPEG, [...COMMON, '-threads', '2', ...(from ? ['-ss', String(from)] : []), ...demux, '-i', output, '-map', '0:v:0', '-frames:v', '1', '-an',
      '-vf', `scale=w='min(${COVER_SIDE * 2},iw)':h='min(${COVER_SIDE * 2},ih)':force_original_aspect_ratio=decrease`, '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
    { ms: 60_000, maxOut: 64 << 20, signal: p.signal }).catch((err) => { if (p.signal?.aborted) throw err; return Buffer.alloc(0) })
    let png = await frame(at)
    if (!png.length && at) png = await frame(0)
    p.signal?.throwIfAborted()
    const side = Math.min(COVER_SIDE, Math.max(width, height))
    const cover = png.length
      ? await sharp(png).resize({ width: COVER_SIDE, height: COVER_SIDE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85, effort: 4 }).toBuffer()
      : await sharp({ create: { width: Math.max(1, Math.round(side * width / Math.max(width, height))), height: Math.max(1, Math.round(side * height / Math.max(width, height))), channels: 3, background: '#1d1f24' } }).webp({ quality: 85 }).toBuffer()
    const bytes = await closeFolder(dir, output)
    kept = true
    return {
      kind, path: output, bytes, release, cover,
      width, height, durationMs: Math.round(seconds * 1000), codec: video.codec_name,
    }
  } finally {
    if (!kept) await release()
  }
}
