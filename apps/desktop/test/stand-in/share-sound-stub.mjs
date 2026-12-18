// A stand-in for slandr-share-sound.exe (0.10.2, windows/share-sound/ShareSound.cs) that runs anywhere Node does: the
// same arguments and the same frames (src/shareSoundFrames.js), with a 1 kHz tone on the left and 1.5 kHz on the
// right instead of the computer's sound, in real time. For the supervisor's tests (test/shareSound.test.mjs) and the
// app's end-to-end run on Linux (the development switch SLANDR_TEST_SHARE_SOUND=stub:<this file>).
//
//   node share-sound-stub.mjs [--stub-mode <mode>] [--pid-file <file>] --exclude <pid> --parent <pid> | --check [--wait-ms <n>] | --version
//
// Modes (or SLANDR_STUB_MODE): normal; silent (HELLO, then BEATs only: a quiet computer); die-after:<s> (exits 1
// after s seconds); garbage (random bytes after half a second); stall (nothing at all after half a second, still
// running); huge-length (a PCM header saying 4 GB); no-hello (nothing, ever); error (an ERROR frame instead of HELLO);
// start-later (an ERROR frame, then exit 75: Windows' sound wasn't ready); check-fails (--check exits 2); check-later
// (--check exits 75, "not now"). --pid-file appends its PID, so a test can
// look for it afterwards. Like the helper, it ends when its stdin ends and when the --parent process does.
import { appendFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { HEADER, MAX_PCM, PCM, encodeBeat, encodeError, encodeFrame, encodeHello } from '../../src/shareSoundFrames.js'

const args = process.argv.slice(2)
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const mode = option('--stub-mode') ?? process.env.SLANDR_STUB_MODE ?? 'normal'
const pidFile = option('--pid-file')
if (pidFile) appendFileSync(pidFile, `${process.pid}\n`)

if (args.includes('--version')) { console.log('slandr-share-sound 0.0.0-stub protocol 1'); process.exit(0) }
if (args.includes('--check')) process.exit({ 'check-fails': 2, 'check-later': 75 }[mode] ?? 0)
if (!option('--exclude')) { console.error('stub: --exclude <pid> is the app\'s mode'); process.exit(64) }

const RATE = 48_000
const AMP = 0.25
const out = process.stdout
let quiet = false // stall: write nothing more
const write = (b) => { if (!quiet) out.write(b) }
out.on('error', () => process.exit(3)) // nobody reads us any more

// The ends the helper has: stdin's end, the parent's end
process.stdin.on('data', () => {})
process.stdin.on('end', () => process.exit(0))
process.stdin.on('error', () => process.exit(0))
const parent = Number(option('--parent'))
if (parent > 0) {
  setInterval(() => { try { process.kill(parent, 0) } catch { process.exit(0) } }, 250)
}

if (mode === 'no-hello') { setInterval(() => {}, 1000) } else if (mode === 'error') {
  write(encodeError('activate', '0x80070005'))
  setTimeout(() => process.exit(2), 50)
} else if (mode === 'start-later') {
  write(encodeError('initialize', '0x8889000A'))
  setTimeout(() => process.exit(75), 50)
} else {
  write(encodeHello())
  let frame = 0 // samples written so far, per channel
  const started = process.hrtime.bigint()
  const pcm = (frames) => {
    const b = Buffer.allocUnsafe(frames * 4)
    for (let i = 0; i < frames; i++, frame++) {
      b.writeInt16LE(Math.round(AMP * 32767 * Math.sin(2 * Math.PI * 1000 * frame / RATE)), i * 4)
      b.writeInt16LE(Math.round(AMP * 32767 * Math.sin(2 * Math.PI * 1500 * frame / RATE)), i * 4 + 2)
    }
    return b
  }
  // Every 10 ms, what real time says is due (at most 100 ms in one frame, as the helper)
  setInterval(() => {
    if (mode === 'silent') return
    const due = Number((process.hrtime.bigint() - started) * BigInt(RATE) / 1_000_000_000n) - frame
    for (let left = due; left > 0;) {
      const n = Math.min(left, MAX_PCM / 4)
      write(encodeFrame(PCM, pcm(n)))
      left -= n
    }
  }, 10)
  setInterval(() => write(encodeBeat()), 500)
  const after = (ms, fn) => setTimeout(fn, ms)
  const dieAfter = /^die-after:(\d+(?:\.\d+)?)$/.exec(mode)
  if (dieAfter) after(Number(dieAfter[1]) * 1000, () => process.exit(1))
  if (mode === 'garbage') after(500, () => { write(randomBytes(64 * 1024)) })
  if (mode === 'stall') after(500, () => { quiet = true })
  if (mode === 'huge-length') {
    after(200, () => {
      const h = Buffer.alloc(HEADER)
      h.write('SS', 0, 'latin1'); h[2] = PCM; h[3] = 0; h.writeUInt32LE(0xFFFFFFFF, 4)
      write(h)
      quiet = true
    })
  }
}
