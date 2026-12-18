// The other side of the spike call: headless Chromium (Playwright's) with a
// fake microphone playing a 440 Hz tone, signed in as a second account, in
// the same voice channel. Prints one JSON line per sample.
//   node peer.mjs EMAIL PASSWORD SERVER CHANNEL [minutes] [instance]
import { chromium } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PROBE } from './probe.js'

const [email, password, server, channel, minutesArg, instanceArg] = process.argv.slice(2)
const minutes = Number(minutesArg ?? '1')
const instance = (instanceArg ?? 'http://localhost:5173').replace(/\/$/, '')

function toneFile() {
  const rate = 48000, samples = rate * 5
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), 44 + i * 2)
  const file = path.join(tmpdir(), 'slandr-spike-tone.wav')
  writeFileSync(file, wav)
  return file
}

const t0 = Date.now()
const log = (o) => console.log(JSON.stringify({ t: Math.round((Date.now() - t0) / 100) / 10, ...o }))
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${toneFile()}`, '--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage()
page.on('pageerror', (e) => log({ pageerror: String(e) }))
await page.goto(`${instance}/login`)
await page.fill('#email', email)
await page.fill('#password', password)
await page.click('button[type=submit]')
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })
log({ step: 'signed-in' })
await page.goto(`${instance}/channels/${server}/${channel}`)
await page.waitForTimeout(2500)
await page.evaluate(([s, c]) => { window.slandrVoice.getState().join(s, c) }, [server, channel])
log({ step: 'join-called' })
const end = Date.now() + minutes * 60_000
let n = 0
while (Date.now() < end) {
  await page.waitForTimeout(5000)
  const sample = await page.evaluate(PROBE)
  if (n++ % 6 === 0 || Date.now() >= end) log({ step: 'sample', ...sample })
}
await page.evaluate(() => window.slandrVoice.getState().leave())
log({ step: 'left' })
await browser.close()
