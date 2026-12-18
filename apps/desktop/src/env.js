// The app's switches for development and tests (0.10.0 DA, S90): read only by an app run from source. A packaged
// app ignores them, so nothing that can set a variable before it starts (a shortcut, a launcher, another program)
// can point it at an instance's own pages, another update folder, another instance or the spike's driver; it names
// each one it ignored in its log. Kept in packaged builds: SLANDR_DATA_DIR (another data folder; the update hand
// check uses it) and SLANDR_SHARE_OWN_BAR (only how the share bar looks). The SLANDR_SPLASH_* variables
// (updating.js) are the app's own, set for the PowerShell it starts, not read here. Plain functions, so the tests can
// run them without Electron.
import path from 'node:path'

/** The switches only an unpackaged app reads. */
// (SLANDR_TEST_PUBLIC, fix round 2: addresses the suites' stand-ins have that count as public, client.js;
// SLANDR_TEST_STANDIN_MS, 0.10.0 P1: how often a stand-in looks at its instance, for the suites, views.js;
// SLANDR_TEST_HCAPTCHA, 0.10.0 k4d-hide: hCaptcha's frame page served while policy.js's HCAPTCHA_OFFERED is false, client.js;
// SLANDR_TEST_STRIP, 0.10.2 fullscreen: Windows' title strip and overlaid buttons on Linux too, for the full-screen e2e, views.js;
// SLANDR_TEST_SHARE_SOUND, 0.10.2 win10-sound: how a share's sound is taken, share.js, read by shareSoundSwitch below)
export const DEV_SWITCHES = Object.freeze(['SLANDR_DEV_CLIENT', 'SLANDR_UPDATE_URL', 'SLANDR_INSTANCE', 'SLANDR_SPIKE_OUT', 'SLANDR_TEST_PUBLIC', 'SLANDR_TEST_STANDIN_MS', 'SLANDR_TEST_HCAPTCHA', 'SLANDR_TEST_STRIP', 'SLANDR_TEST_SHARE_SOUND'])

/** A development switch's value: what the variable holds in an unpackaged app; in a packaged one, nothing. */
export const devSwitch = (name, packaged, env = process.env) => (packaged || !DEV_SWITCHES.includes(name) ? undefined : env[name] || undefined)

/**
 * SLANDR_TEST_SHARE_SOUND (0.10.2 win10-sound), what an app run from source does for a share's sound: `helper`, the
 * Windows 10 helper on any Windows (11 too); `everything`, the helper leaving only itself out, so the call is in the
 * share's sound (the control a no-echo check needs); `off`, as if the helper weren't there (Windows 10's box as before
 * 0.10.2); `stub:<absolute path>`, the Node stand-in at that path in the helper's place, on any system (the e2e on
 * Linux). `{ mode, stub }`, or null when it isn't set, is set in a packaged app (devSwitch), or isn't one of these.
 * @param {string | undefined} value what devSwitch gave
 * @param {(line: string) => void} [log]
 */
export function shareSoundSwitch(value, log = () => {}) {
  if (!value) return null
  if (value === 'helper' || value === 'everything' || value === 'off') return { mode: value, stub: null }
  if (value.startsWith('stub:')) {
    const file = value.slice(5)
    if (path.isAbsolute(file)) return { mode: 'stub', stub: file }
  }
  log(`switches: SLANDR_TEST_SHARE_SOUND=${JSON.stringify(value.slice(0, 200))} isn't helper, everything, off or stub:<absolute path>; ignored`)
  return null
}

/** The environment as a packaged app reads it: without the development switches. Unpackaged, as it is. */
export function devEnv(packaged, env = process.env) {
  if (!packaged) return env
  const kept = { ...env }
  for (const name of DEV_SWITCHES) delete kept[name]
  return kept
}

/**
 * Chromium's own switches that let another program drive or watch the app (the fuses, electron-builder.yml, cover
 * Node's --inspect, not these): the DevTools protocol (run script in a page, read its cookies, call its bridge), and
 * (fix round 1) the TLS secrets written to a file, a certificate taken that shouldn't be, another proxy or another
 * address for a name, every request written to a file. A packaged app removes them before Chromium starts anything
 * that reads them, and SSLKEYLOGFILE from its environment.
 */
export const DRIVING_SWITCHES = Object.freeze([
  'remote-debugging-port', 'remote-debugging-pipe',
  'ssl-key-log-file', 'ignore-certificate-errors', 'ignore-certificate-errors-spki-list',
  'proxy-server', 'proxy-pac-url', 'host-resolver-rules', 'host-rules', 'log-net-log',
])
/** The variables a packaged app drops from its own environment for the same reason (Chromium's network reads it). */
export const DRIVING_VARIABLES = Object.freeze(['SSLKEYLOGFILE'])

/** The development switches set for a packaged app, which it ignores (for its log). */
export const ignoredSwitches = (packaged, env = process.env) => (packaged ? DEV_SWITCHES.filter((name) => env[name]) : [])
