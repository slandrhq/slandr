// A blocked microphone or camera, said for where the person is (0.10.2). A call report from an iPhone's installed app
// (2026-11-27): "Microphone is blocked … can't find a method of unblocking". Every notice said "Click the icon to the
// left of the address", which an iPhone's installed app (no address), Safari on an iPhone (no such icon), the desktop app
// and an Android installed app can't follow. lib/blockedMedia picks the steps; null keeps a browser's own sentence.
// Fix round 1: the installed app by the instance's name (S1), the desktop app on an instance's own pages (S2), Safari in
// a tab apart from the installed app (S3), Android apps from other browsers (N1), other apps on an iPhone (N2).
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { blockedPlaceOf, blockedHelpFor, looksLikeIos } = await import('../../src/lib/blockedMedia.ts')

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const CHROME_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ELECTRON = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Slandr/0.10.1 Chrome/138.0.0.0 Electron/37.2.0 Safari/537.36'
const ELECTRON_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Slandr/0.10.1 Chrome/138.0.0.0 Electron/37.2.0 Safari/537.36'
const FIREFOX_ANDROID = 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0'
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36'
const EDGE_ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.2903.87'
const IOS_APP = (tail) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ${tail}`
const IN_APP = {
  'Facebook': IOS_APP('[FBAN/FBIOS;FBAV/493.0.0.42.105;FBBV/700000000;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.6;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/5]'),
  'Instagram': IOS_APP('Instagram 360.0.0.30.109 (iPhone15,2; iOS 18_6; en_US; en; scale=3.00; 1179x2556; 680000000)'),
  'the Google app': IOS_APP('GSA/350.0.700000000 Safari/604.1'),
  'DuckDuckGo': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Ddg/18.6 Safari/604.1',
  'Opera': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 OPT/5.6.0',
  'Firefox Focus': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/7.0.4 Mobile/15E148 Version/15.0',
  'Snapchat': IOS_APP('Snapchat/13.20.0.37 (iPhone15,2; iOS 18.6; gzip)'),
}
const sign = (userAgent, over = {}) => ({ userAgent, platform: '', maxTouchPoints: 0, standalone: false, desktopPlatform: null, ...over })

const places = [
  ['Safari on an iPhone', sign(IPHONE, { platform: 'iPhone', maxTouchPoints: 5 }), 'ios-safari'],
  ['the installed app on an iPhone (the report\'s)', sign(IPHONE, { platform: 'iPhone', maxTouchPoints: 5, standalone: true }), 'ios-app'],
  ['an iPad asking for desktop pages', sign(IPAD_AS_MAC, { platform: 'MacIntel', maxTouchPoints: 5 }), 'ios-safari'],
  ['the installed app on an iPad', sign(IPAD_AS_MAC, { platform: 'MacIntel', maxTouchPoints: 5, standalone: true }), 'ios-app'],
  ['Chrome on an iPhone (its own iOS settings: the browser\'s words)', sign(CHROME_IPHONE, { platform: 'iPhone', maxTouchPoints: 5 }), 'browser'],
  ...Object.entries(IN_APP).map(([app, ua]) => [`${app} on an iPhone (N2: its own iOS settings, the browser's words)`, sign(ua, { platform: 'iPhone', maxTouchPoints: 5 }), 'browser']),
  ['an app installed from Chrome on an iPhone (the installed app\'s steps)', sign(CHROME_IPHONE, { platform: 'iPhone', maxTouchPoints: 5, standalone: true }), 'ios-app'],
  ['the desktop app on Windows', sign(ELECTRON, { platform: 'Win32', desktopPlatform: 'win32' }), 'desktop-windows'],
  ['the desktop app on Linux', sign(ELECTRON_LINUX, { platform: 'Linux x86_64', desktopPlatform: 'linux' }), 'desktop'],
  ['the app installed from Chrome on Android', sign(ANDROID, { platform: 'Linux armv81', maxTouchPoints: 5, standalone: true }), 'android-chrome'],
  ['an app installed from Samsung Internet (N1: not Chrome\'s menus)', sign(SAMSUNG, { platform: 'Linux armv81', maxTouchPoints: 5, standalone: true }), 'android-app'],
  ['an app installed from Firefox on Android (N1)', sign(FIREFOX_ANDROID, { platform: 'Linux armv81', maxTouchPoints: 5, standalone: true }), 'android-app'],
  ['an app installed from Edge on Android (N1)', sign(EDGE_ANDROID, { platform: 'Linux armv81', maxTouchPoints: 5, standalone: true }), 'android-app'],
  ['an app installed from Brave on Android (says Chrome; navigator.brave) (N1)', sign(ANDROID, { platform: 'Linux armv81', maxTouchPoints: 5, standalone: true, brave: true }), 'android-app'],
  ['Chrome on Android', sign(ANDROID, { platform: 'Linux armv81', maxTouchPoints: 5 }), 'browser'],
  ['Chrome on a Windows computer', sign(WINDOWS_CHROME, { platform: 'Win32' }), 'browser'],
  ['Safari on a Mac', sign(IPAD_AS_MAC, { platform: 'MacIntel', maxTouchPoints: 0 }), 'browser'],
  ['Chrome installed on a Windows computer (its title bar shows the blocked icon)', sign(WINDOWS_CHROME, { platform: 'Win32', standalone: true }), 'browser'],
]

for (const [name, signs, place] of places) {
  test(`where the person is: ${name} → ${place}`, () => assert.equal(blockedPlaceOf(signs), place))
}

test('lib/pwa\'s isIos is the same test it was (iPhone, iPad, iPod in the agent, or a Mac with a touch screen)', () => {
  assert.equal(looksLikeIos(IPHONE, 'iPhone', 5), true)
  assert.equal(looksLikeIos(IPAD_AS_MAC, 'MacIntel', 5), true)
  assert.equal(looksLikeIos(IPAD_AS_MAC, 'MacIntel', 0), false)
  assert.equal(looksLikeIos(ANDROID, 'Linux armv81', 5), false)
})

const HERE = { host: 'esports.boisestate.edu', name: 'Boise State Esports' }
const OWN = { ...HERE, ownPages: true }
const words = {
  'ios-app': [
    'Open Settings → Apps → Safari → Microphone, choose Ask or Allow, then close Boise State Esports and open it again.',
    'Open Settings → Apps → Safari → Camera, choose Ask or Allow, then close Boise State Esports and open it again.',
  ],
  'ios-safari': [
    'In Safari, tap the Page Menu button at the left of the address, tap More, then under Website Settings set Microphone to Allow, and reload the page. Or open Settings → Apps → Safari → Microphone, choose Ask or Allow, and reload the page.',
    'In Safari, tap the Page Menu button at the left of the address, tap More, then under Website Settings set Camera to Allow, and reload the page. Or open Settings → Apps → Safari → Camera, choose Ask or Allow, and reload the page.',
  ],
  'desktop-windows': [
    'If you chose Don’t allow when Slandr asked, press Reset beside esports.boisestate.edu in Settings → This computer. If not, open Windows Settings → Privacy & security → Microphone (on Windows 10: Privacy → Microphone). Turn on Microphone access. Then turn on Let desktop apps access your microphone, and try again.',
    'If you chose Don’t allow when Slandr asked, press Reset beside esports.boisestate.edu in Settings → This computer. If not, open Windows Settings → Privacy & security → Camera (on Windows 10: Privacy → Camera). Turn on Camera access. Then turn on Let desktop apps access your camera, and try again.',
  ],
  desktop: [
    'If you chose Don’t allow when Slandr asked, press Reset beside esports.boisestate.edu in Settings → This computer. If not, your computer’s sound or privacy settings may be blocking the microphone. Then try again.',
    'If you chose Don’t allow when Slandr asked, press Reset beside esports.boisestate.edu in Settings → This computer. If not, your computer’s privacy settings may be blocking the camera. Then try again.',
  ],
  'android-chrome': [
    'In Chrome, open Settings → Site settings → Microphone and allow esports.boisestate.edu, or long-press the Boise State Esports icon and tap App info. Then close Boise State Esports and open it again.',
    'In Chrome, open Settings → Site settings → Camera and allow esports.boisestate.edu, or long-press the Boise State Esports icon and tap App info. Then close Boise State Esports and open it again.',
  ],
  'android-app': [
    'In your browser’s Site settings, allow the microphone for esports.boisestate.edu, or long-press the Boise State Esports icon and tap App info. Then close Boise State Esports and open it again.',
    'In your browser’s Site settings, allow the camera for esports.boisestate.edu, or long-press the Boise State Esports icon and tap App info. Then close Boise State Esports and open it again.',
  ],
}

for (const [place, [mic, camera]] of Object.entries(words)) {
  test(`the steps for ${place}: the microphone's and the camera's`, () => {
    assert.equal(blockedHelpFor('microphone', place, HERE), mic)
    assert.equal(blockedHelpFor('camera', place, HERE), camera)
  })
}

test('S1: the installed app is called by the instance\'s name (its manifest\'s), never "Slandr"; the desktop app is Slandr', () => {
  for (const place of ['ios-app', 'android-chrome', 'android-app']) for (const device of ['microphone', 'camera']) {
    const said = blockedHelpFor(device, place, HERE)
    assert.match(said, /Boise State Esports/)
    assert.doesNotMatch(said, /Slandr/)
  }
})

test('S3: Safari in a tab reloads the page and names its Page Menu; the installed app closes and opens again', () => {
  for (const device of ['microphone', 'camera']) {
    assert.match(blockedHelpFor(device, 'ios-safari', HERE), /Page Menu button.*Website Settings.*reload the page/)
    assert.doesNotMatch(blockedHelpFor(device, 'ios-safari', HERE), /close .* and open it again/)
    assert.match(blockedHelpFor(device, 'ios-app', HERE), /close Boise State Esports and open it again\.$/)
  }
})

test('S2: the desktop app on an instance\'s own pages says to open the app\'s own pages first (they have no Reset)', () => {
  const own = 'If you chose Don’t allow when Slandr asked, open Settings → This computer, choose Open the app’s own pages, then press Reset beside esports.boisestate.edu.'
  for (const place of ['desktop-windows', 'desktop']) for (const device of ['microphone', 'camera']) {
    const said = blockedHelpFor(device, place, OWN)
    assert.ok(said.startsWith(`${own} If not, `), said)
    assert.equal(said.slice(own.length), blockedHelpFor(device, place, HERE).slice(blockedHelpFor(device, place, HERE).indexOf(' If not, ')))
  }
})

test('N1: only Chrome\'s installed app is told "In Chrome"', () => {
  assert.match(blockedHelpFor('microphone', 'android-chrome', HERE), /^In Chrome, /)
  assert.doesNotMatch(blockedHelpFor('microphone', 'android-app', HERE), /Chrome/)
})

test('a browser: no steps, so each notice keeps its own sentence ("Click the icon to the left of the address…")', () => {
  assert.equal(blockedHelpFor('microphone', 'browser', HERE), null)
  assert.equal(blockedHelpFor('camera', 'browser', HERE), null)
})
