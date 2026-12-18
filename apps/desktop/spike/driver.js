// The shell spike's self-test, run inside the app when SLANDR_SPIKE_OUT is
// set: signs in, checks media, joins a voice channel, samples the call every
// five seconds and writes a report with screenshots. The other side of the
// call is spike/peer.mjs (headless Chromium with a fake microphone), started
// by spike/run.mjs.
//
//   SLANDR_SPIKE_OUT=dir SLANDR_SPIKE_EMAIL=… SLANDR_SPIKE_PASSWORD=…
//   SLANDR_SPIKE_SERVER=id SLANDR_SPIKE_CHANNEL=id SLANDR_SPIKE_MINUTES=1
import { app, ipcMain } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PROBE } from './probe.js'

const env = (name, fallback) => process.env[`SLANDR_SPIKE_${name}`] ?? fallback
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function drive(win) {
  const out = env('OUT')
  const server = env('SERVER'), channel = env('CHANNEL')
  const minutes = Number(env('MINUTES', '1'))
  mkdirSync(out, { recursive: true })
  const t0 = Date.now()
  const report = { started: new Date().toISOString(), electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, wayland: !!process.env.WAYLAND_DISPLAY, steps: [], console: [], samples: [], shortcuts: [] }
  const log = (step, data = {}) => {
    const entry = { t: Math.round((Date.now() - t0) / 100) / 10, step, ...data }
    report.steps.push(entry)
    console.log(JSON.stringify(entry))
  }
  const wc = win.webContents
  wc.on('console-message', (event) => {
    const line = `${event.level}: ${event.message}`.slice(0, 500)
    report.console.push(line)
    if (event.level === 'error' || event.level === 'warning') console.log('  [page]', line)
  })
  ipcMain.on('slandr:shortcut-seen', (_e, name) => report.shortcuts.push({ t: Date.now() - t0, name }))
  const run = (code) => wc.executeJavaScript(code, true)
  const shot = async (name) => {
    const image = await wc.capturePage()
    writeFileSync(path.join(out, `${name}.png`), image.toPNG())
    log('screenshot', { file: `${name}.png` })
  }
  const finish = async () => {
    report.finished = new Date().toISOString()
    writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1))
    console.log('REPORT ' + path.join(out, 'report.json'))
    app.quit()
  }

  try {
    await new Promise((resolve) => wc.once('did-finish-load', resolve))
    log('loaded', { url: wc.getURL() })
    await sleep(2000)
    // Sign in if the page asks for it.
    if (await run('location.pathname.startsWith("/login")')) {
      await shot('login')
      log('sign-in', { result: await run(`(() => {
        const set = (id, value) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }
        set('email', ${JSON.stringify(env('EMAIL'))}); set('password', ${JSON.stringify(env('PASSWORD'))})
        document.querySelector('button[type=submit]').click(); return 'submitted'
      })()`) })
      for (let i = 0; i < 30 && (await run('location.pathname.startsWith("/login")')); i++) await sleep(1000)
    }
    log('signed-in', { path: await run('location.pathname') })
    await sleep(1500)
    await shot('home')

    // Plain media checks, before the call.
    report.media = await run(`(async () => {
      const r = {}
      const step = async (name, fn) => { try { r[name] = await fn() } catch (e) { r[name] = 'ERR ' + (e && e.name ? e.name + ': ' + e.message : String(e)) } }
      await step('rtc', async () => typeof RTCPeerConnection)
      await step('getDisplayMedia', async () => typeof navigator.mediaDevices.getDisplayMedia)
      await step('devices', async () => (await navigator.mediaDevices.enumerateDevices()).map((d) => d.kind + ':' + (d.label || '(no label)')))
      await step('audio', async () => { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const out = s.getAudioTracks().map((t) => t.label + ' ' + t.readyState); s.getTracks().forEach((t) => t.stop()); return out })
      await step('video', async () => { const s = await navigator.mediaDevices.getUserMedia({ video: true }); const out = s.getVideoTracks().map((t) => t.label); s.getTracks().forEach((t) => t.stop()); return out })
      await step('desktopBridge', async () => typeof window.slandrDesktop + ' ' + (window.slandrDesktop && window.slandrDesktop.platform))
      return r
    })()`)
    log('media-checks', { result: report.media })
    if (window_shortcut_hook) await run(window_shortcut_hook)

    // The call.
    await run(`location.assign('/channels/${server}/${channel}')`)
    await sleep(3000)
    await run(`window.slandrVoice.getState().join('${server}', '${channel}')`)
    log('join-called')
    await sleep(1500)
    await shot('joining')
    const end = Date.now() + minutes * 60_000
    let n = 0
    while (Date.now() < end) {
      await sleep(5000)
      const sample = await run(PROBE)
      report.samples.push({ t: Math.round((Date.now() - t0) / 100) / 10, ...sample })
      if (n++ % 6 === 0 || Date.now() >= end) log('sample', sample)
    }
    await shot('in-call')
    await run('window.slandrVoice.getState().leave()')
    log('left')
  } catch (err) {
    log('driver-error', { error: String(err && (err.stack || err)) })
  }
  await finish()
}

// The page's side of the shortcut: count presses seen through the bridge.
const window_shortcut_hook = `window.slandrDesktop && window.slandrDesktop.onShortcut((name) => { console.log('shortcut seen in page: ' + name) })`
