// The share's sound on Windows 10 (0.10.2): the main process's side of slandr-share-sound.exe
// (windows/share-sound/ShareSound.cs). Chromium leaves the app's own sound (the call) out of a share's sound only on
// Windows 11; on Windows 10 the helper captures everything the computer plays except the main process's tree (the
// audio service that plays the call is a child of main) and main hands its sound to the page over a MessageChannelMain
// port. This module starts and watches the helper; src/share.js decides when (it is not wired in yet: 0102-win10-sound
// W2). No electron import, so the tests run it in plain Node with a fake child (test/shareSound.test.mjs) or the Node
// stand-in (test/stand-in/share-sound-stub.mjs).
//
// What it promises:
// - available(): what the helper's `--check` said, waiting at most 1.5 s for it. Only a definite answer is kept for the
//   run (exit 0 yes, exit 2 no); a check that ran out of time (8 s), couldn't start, said Windows' sound wasn't ready
//   (exit 75: its activation timed out, or the audio service or the output device wasn't there yet) or ended any
//   other way is "not now": false this once, and the next call tries again (one check at a time, at most once a
//   minute after one like that). The helper waits for its activation until just before the 8 s (--wait-ms). prime()
//   starts the first check early (at app start) so a picker rarely waits on a cold start. Three starts in a row without
//   a HELLO make it false for the rest of the run; a start the helper ends with exit 75 (Windows' sound wasn't ready:
//   the same reasons as --check's, its activation waiting at most 1 s of the 1.5 s HELLO limit) doesn't count.
// - start(): at most one helper at a time (a new start ends the one before), its arguments fixed here (no page picks
//   the PID or the mode, and `exclude` must be main's own `parent` or 'self'), no shell, no window. Resolves { port }
//   once the helper says HELLO (≤ 1.5 s, checked once main has read what was waiting), else null.
// - After that its PCM goes to the port as { pcm: ArrayBuffer } (s16le stereo 48 kHz) and its silence as
//   { silence: frames }. A helper that sends nothing at all for 2 s (it beats every 500 ms) is killed; the clock is
//   monotonic, and a stall is only believed once main has read what was waiting (a main process that was itself busy
//   for 2 s doesn't count against the helper, but a dead helper under a busy main is still noticed). A helper that
//   dies after running ≥ 5 s is started again once, onto the same port (a gap, nothing else); any other end, or a
//   second, closes the port and calls onEnded({ reason }).
// - stop() kills it and closes the port, with no onEnded. The helper also ends by itself when its stdin ends (main
//   gone, however it went) or when main's process does (--parent).
import { spawn as spawnChild } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BEAT, ERROR, HELLO, PCM, SILENCE, createFrameReader, helloOk } from './shareSoundFrames.js'

export const EXE_NAME = 'slandr-share-sound.exe'
// checkMs: the longest a picker waits on --check; checkLimitMs: the longest a --check may run before it counts as "not
// now"; retryMs: the shortest time between a "not now" and the next --check; startFailures: starts in a row without a
// HELLO that turn the helper off for the run
export const TIMING = Object.freeze({ checkMs: 1500, checkLimitMs: 8000, retryMs: 60000, startFailures: 3, helloMs: 1500, stallMs: 2000, restartAfterMs: 5000 })
const STDERR_KEPT = 2048
// A confirming setImmediate that ran later than this after it was asked for (main busy between) looks again
const CONFIRM_LATE_MS = 100
// --check's exit codes: 0 it works, 2 it can't (kept for the run), 75 not now (Windows' sound wasn't ready); the stream
// mode also ends with 75 when it can't open its capture for one of those reasons
export const CHECK_NOT_NOW = 75

const here = path.dirname(fileURLToPath(import.meta.url))

/** Windows' build number from os.release() ("10.0.19045" → 19045); 0 when it isn't one. */
export const windowsBuild = (release = os.release()) => Number(String(release).split('.')[2]) || 0

/**
 * Whether a share's sound goes through the helper: Windows before build 22000 (Windows 10), where Chromium can't
 * leave the call out. `mode` is the development switch (W2, an app run from source): 'off' never, 'helper' or
 * 'everything' on any Windows, 'stub' anywhere.
 */
export function wanted({ platform = process.platform, release = os.release(), mode } = {}) {
  if (mode === 'off') return false
  if (mode === 'stub') return true
  if (platform !== 'win32') return false
  if (mode === 'helper' || mode === 'everything') return true
  const build = windowsBuild(release)
  return build > 0 && build < 22000
}

/** Where the exe is: the package's resources, or the build's output beside the source in an app run from source. */
export const helperPath = ({ packaged, resourcesPath }) => (packaged
  ? path.join(resourcesPath, 'share-sound', EXE_NAME)
  : path.resolve(here, '..', 'windows', 'share-sound', 'bin', EXE_NAME))

/**
 * The supervisor. `command` (and `prefix`, arguments before the helper's own, for the stand-in run by Node) is what to
 * start; `exclude` main's PID (or 'self', the control that leaves only the helper out); `parent` the PID whose end ends
 * the helper; `makeChannel` gives { port1, port2 } (Electron's MessageChannelMain in the app).
 */
export function createShareSound({
  command, prefix = [], env, exclude = process.pid, parent = process.pid, makeChannel,
  spawn = spawnChild, log = (line) => console.log(`share-sound: ${line}`), timing = {},
}) {
  // Leaving out any process but main's own tree (or, for the development switch, everything but the helper) would put
  // the call into the share; W2 allows 'self' only in an app run from source
  if (exclude !== 'self' && exclude !== parent) throw new Error(`share-sound: exclude must be the parent (${parent}) or 'self', not ${exclude}`)
  const t = { ...TIMING, ...timing }
  const now = () => performance.now() // monotonic: a clock set forward is not a stall
  const alive = new Set() // children not yet gone
  let known // true or false once --check has answered for good (exit 0 or 2), or starts kept failing
  let checking = null // the --check running now: a promise of true, false, or null ("not now")
  let notNowAt = -Infinity // when the last --check that gave no answer ended
  let failedStarts = 0 // starts in a row without a HELLO
  let current = null // the share's session: { port, onEnded, child, helloAt, restarts, closed }

  const options = (stdin) => ({ stdio: [stdin, 'pipe', 'pipe'], windowsHide: true, shell: false, ...(env ? { env } : {}) })

  function kill(child) {
    if (!child) return
    try { child.stdin?.destroy() } catch { /* already closed */ }
    if (child.exitCode === null && child.signalCode === null) { try { child.kill() } catch { /* already gone */ } }
  }

  function track(child) {
    alive.add(child)
    child.once('exit', () => alive.delete(child))
    child.once('error', () => { if (child.pid === undefined) alive.delete(child) })
  }

  /** One helper for a session; resolves true at its HELLO, false if it never says one. */
  function launch(s) {
    s.notNow = false
    return new Promise((resolve) => {
      let child
      try {
        child = spawn(command, [...prefix, '--exclude', String(exclude), '--parent', String(parent)], options('pipe'))
      } catch (err) { log(`couldn't start: ${err?.message ?? err}`); resolve(false); return }
      track(child)
      s.child = child
      let hello = false
      let done = false
      let lastFrame = now()
      let lastTick = now()
      let skipped = false // the tick before was late and skipped
      let confirming = false
      let stderr = ''
      let refused = null // an ERROR before the HELLO: its exit code, which follows, says whether it was "not now"
      // After main has been busy, timers run before the pipe is read, so neither deadline below is a verdict by itself:
      // it is checked again in a setImmediate, after the poll phase has read what was waiting. A setImmediate that
      // itself came late (main busy again in between) looks once more, after the next read.
      const confirm = (still, verdict, from) => setImmediate(() => {
        const at = now()
        if (still() && at - from > CONFIRM_LATE_MS) { confirm(still, verdict, at); return }
        verdict(still())
      })
      const helloBy = now() + t.helloMs
      const noHello = () => !hello && !done
      let helloTimer = setTimeout(function due() {
        if (!noHello()) return
        const left = helloBy - now()
        if (left > 0) { helloTimer = setTimeout(due, Math.ceil(left)); return }
        confirm(noHello, (yes) => { if (yes) gone(refused === null ? 'no-hello' : `error:${refused}`) }, now())
      }, t.helloMs)
      // A tick that came a stall time late means main was the one stalled, and is skipped, but only one in a row: a
      // dead helper under a main busy that often is still noticed (about two stall times after main frees up)
      const stalled = () => hello && !done && now() - lastFrame > t.stallMs
      const watchdog = setInterval(() => {
        const at = now()
        const late = at - lastTick > t.stallMs && !skipped
        skipped = late
        lastTick = at
        if (late || confirming || !stalled()) return
        confirming = true
        confirm(stalled, (yes) => { confirming = false; if (yes) gone('stalled') }, at)
      }, Math.max(10, Math.min(250, t.stallMs / 4)))
      watchdog.unref?.()

      function gone(reason) {
        if (done) return
        done = true
        clearTimeout(helloTimer)
        clearInterval(watchdog)
        kill(child)
        if (stderr) log(`the helper said: ${stderr.trim().slice(0, STDERR_KEPT)}`)
        if (!hello) { log(`no start (${reason})`); resolve(false); return }
        died(s, child, reason)
      }

      const reader = createFrameReader({
        onBad: (why) => gone(`garbage:${why}`),
        onFrame: (type, payload) => {
          lastFrame = now()
          if (refused !== null) return
          if (!hello) {
            if (type === HELLO && helloOk(payload)) {
              hello = true
              clearTimeout(helloTimer)
              s.helloAt = now()
              resolve(true)
            } else if (type === ERROR) refused = payload.toString('utf8').slice(0, 200) // ended at its exit
            else gone('garbage:before-hello')
            return
          }
          if (type === PCM) s.port?.postMessage({ pcm: payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length) })
          else if (type === SILENCE) s.port?.postMessage({ silence: payload.readUInt32LE(0) })
          else if (type === ERROR) gone(`error:${payload.toString('utf8').slice(0, 200)}`)
          else if (type !== BEAT) gone('garbage:hello-again')
        },
      })
      child.stdout?.on('data', (chunk) => { if (!done) reader.push(chunk) })
      child.stderr?.on('data', (chunk) => { if (stderr.length < STDERR_KEPT) stderr += chunk.toString('utf8') })
      child.stdin?.on('error', () => { /* the helper went first */ })
      child.once('error', (err) => gone(`spawn:${err?.code ?? err?.message ?? err}`))
      child.once('exit', (code, signal) => {
        if (!hello && !done && code === CHECK_NOT_NOW) s.notNow = true
        gone(refused === null ? `exit:${signal ?? code}` : `error:${refused}`)
      })
    })
  }

  function end(s, reason) {
    if (s.closed) return
    s.closed = true
    if (current === s) current = null
    kill(s.child)
    s.child = null
    try { s.port?.close() } catch { /* closed */ }
    s.port = null
    log(`ended (${reason})`)
    s.onEnded?.({ reason })
  }

  // A helper that was running stopped: once, if it had run ≥ 5 s, start another onto the same port
  function died(s, child, reason) {
    if (s.child !== child || s.closed) return
    s.child = null
    if (s.restarts < 1 && now() - s.helloAt >= t.restartAfterMs) {
      s.restarts++
      log(`the helper stopped (${reason}) after ${Math.round((now() - s.helloAt) / 1000)} s; starting it again`)
      launch(s).then((ok) => { if (!ok) end(s, `restart-failed:${reason}`) })
      return
    }
    end(s, reason)
  }

  /** One --check at a time, ended after `limitMs`: true (exit 0) or false (exit 2) are kept for the run, null is "not now". */
  function check(limitMs) {
    if (known !== undefined) return Promise.resolve(known)
    if (checking) return checking
    if (now() - notNowAt < t.retryMs) return Promise.resolve(null)
    checking = new Promise((resolve) => {
      let child
      // The helper's own activation wait ends just before this limit, so the limit is the one in force
      const waitMs = Math.max(250, Math.round(limitMs) - 500)
      try { child = spawn(command, [...prefix, '--check', '--wait-ms', String(waitMs)], options('ignore')) } catch (err) { log(`--check couldn't start: ${err?.message ?? err}`); resolve(null); return }
      track(child)
      let stderr = ''
      child.stderr?.on('data', (c) => { if (stderr.length < STDERR_KEPT) stderr += c.toString('utf8') })
      child.stdout?.resume()
      const timer = setTimeout(() => { log(`--check gave no answer in ${limitMs} ms; not now`); kill(child); resolve(null) }, limitMs)
      child.once('error', (err) => { clearTimeout(timer); log(`--check couldn't start: ${err?.code ?? err?.message}; not now`); resolve(null) })
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        if (code === 0) { resolve(true); return }
        if (code === 2) { log(`--check: not available ${stderr.trim().slice(0, 300)}`); resolve(false); return }
        if (code === CHECK_NOT_NOW) { log(`--check: Windows' sound wasn't ready; not now ${stderr.trim().slice(0, 300)}`); resolve(null); return }
        log(`--check ended (${signal ?? code}); not now ${stderr.trim().slice(0, 300)}`)
        resolve(null)
      })
    }).then((answer) => {
      checking = null
      if (answer === null) notNowAt = now()
      else if (known === undefined) known = answer
      return known ?? null
    })
    return checking
  }

  /** Can this Windows do it? What's known, or the --check's answer if it comes within `waitMs` (1.5 s); else false. */
  function available({ waitMs = t.checkMs } = {}) {
    if (known !== undefined) return Promise.resolve(known)
    const answer = check(t.checkLimitMs)
    let timer
    const waited = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); timer.unref?.() })
    return Promise.race([answer, waited]).then((a) => { clearTimeout(timer); return a === true })
  }

  /** The first --check, early (W2 calls it at app start), with the whole limit (8 s) to answer; resolves its answer. */
  function prime({ limitMs = t.checkLimitMs } = {}) {
    return check(limitMs).then((a) => a === true)
  }

  /** The share stopped (or the page went): kill the helper, close the port. */
  function stop() {
    const s = current
    if (!s) return
    s.closed = true
    current = null
    kill(s.child)
    s.child = null
    try { s.port?.close() } catch { /* closed */ }
    s.port = null
  }

  /** Starts the helper for a share (ending any before it); { port } for the page once it's running, else null. */
  async function start({ onEnded } = {}) {
    stop()
    const { port1, port2 } = makeChannel()
    const s = { port: port1, onEnded, child: null, helloAt: 0, restarts: 0, closed: false }
    current = s
    const ok = await launch(s)
    if (ok) failedStarts = 0
    if (ok && current === s && !s.closed) return { port: port2 }
    if (!s.closed) {
      s.closed = true
      if (current === s) current = null
      kill(s.child)
      // A start can fail once for a passing reason (a slow first run); three in a row and this run's later pickers show
      // the Windows 10 box as before, rather than offer a helper that doesn't start. One the helper called "not now"
      // (exit 75) is neither counted nor a HELLO: the count and available() stay as they were
      if (!ok && s.notNow) log('the helper couldn\'t start: Windows\' sound wasn\'t ready; not now')
      else if (!ok && ++failedStarts >= t.startFailures && known !== false) {
        known = false
        log(`${failedStarts} starts in a row without a HELLO; off for this run`)
      }
    }
    try { port1.close() } catch { /* closed */ }
    try { port2.close() } catch { /* closed */ }
    return null
  }

  return {
    /** Children started and not yet gone (the tests count them). */
    get alive() { return alive.size },
    get running() { return current !== null },
    available,
    prime,
    start,
    stop,
  }
}
