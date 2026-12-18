// Who may ask the shell what (0.10.0 DA, S42, S87, callers.js): plain Node, no Electron. bridge.js hands callerOf what
// Electron says of a message (its frame's address, whether that's the main frame, the view it came from).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CHANNELS, GESTURE_MS, PREF_SECTIONS, callerOf, firstCall, maySetPref, ownThemesOnly, pagesOf, question, reach, refusals, shortcutTarget, usedJustNow, whereFrom } from '../src/callers.js'

const B = 'https://kestrel.lan'
const A = 'http://127.0.0.2:3188'
const viewB = { instanceId: 'b', origin: B, kind: 'copy' }
// (0.10.0 P1: the kind the view was made to show, views.js's kindOf, not what instances.json says now)
const viewA = { instanceId: 'a', origin: A, kind: 'network' }
const copy = callerOf({ frameUrl: `${B}/channels/1`, isMainFrame: true, view: viewB })
const network = callerOf({ frameUrl: `${A}/`, isMainFrame: true, view: viewA })
const welcome = callerOf({ frameUrl: 'slandr-app://welcome/?address=x', isMainFrame: true, view: null, welcome: true })

test('a caller is a view’s main frame on a client path of its bound origin, or the welcome page', () => {
  assert.deepEqual(copy, { kind: 'copy', instanceId: 'b', origin: B })
  assert.deepEqual(network, { kind: 'network', instanceId: 'a', origin: A })
  assert.deepEqual(welcome, { kind: 'welcome', instanceId: null, origin: null })
})

test('an instance’s own pages: chosen, and its client says it has plugins (0.10.0 P1); else the copy', () => {
  const plugins = { version: '0.10.0', plugins: true }
  assert.equal(pagesOf({ pages: 'instance', client: plugins }), 'network')
  assert.equal(pagesOf({ pages: 'instance', client: { version: '0.11.2', plugins: true } }), 'network')
  for (const pages of [undefined, null, 'copy', 'Instance', 1]) assert.equal(pagesOf({ pages, client: plugins }), 'copy', String(pages))
  // Chosen, but its client doesn't say so (DA's hand-set `pages` alone no longer does it), says something else, or is too old
  for (const client of [undefined, null, { version: '0.10.0', plugins: false }, { version: '0.10.0', plugins: 'true' }, { version: '0.9.21', plugins: true }, { plugins: true }, { version: 'x', plugins: true }]) {
    assert.equal(pagesOf({ pages: 'instance', client }), 'copy', JSON.stringify(client))
  }
  // The bridge goes by the kind the view was made with, never by instances.json: a view made as the instance's own
  // pages stays that, and a view of no known kind is nobody
  const madeNetwork = { instanceId: 'a', origin: A, kind: 'network', pages: undefined, client: undefined }
  assert.equal(callerOf({ frameUrl: `${A}/`, isMainFrame: true, view: madeNetwork }).kind, 'network')
  for (const kind of [undefined, null, 'welcome', 'instance', 'Copy', '']) {
    assert.equal(callerOf({ frameUrl: `${A}/`, isMainFrame: true, view: { instanceId: 'a', origin: A, kind, pages: 'instance', client: plugins } }), null, String(kind))
  }
})

test('nobody: a frame inside the page, a view that went to another origin, a frame that’s gone, any instance path', () => {
  const nobody = [
    // a subframe, even of the instance's own origin
    { frameUrl: `${B}/channels/1`, isMainFrame: false, view: viewB },
    { frameUrl: `${B}/channels/1`, view: viewB },
    // the view moved to another origin (another instance's, the other scheme, another port), or to the instance's own answers
    { frameUrl: `${A}/`, isMainFrame: true, view: viewB },
    { frameUrl: 'http://kestrel.lan/', isMainFrame: true, view: viewB },
    { frameUrl: 'https://kestrel.lan:8443/', isMainFrame: true, view: viewB },
    { frameUrl: 'https://kestrel.lan.evil.example/', isMainFrame: true, view: viewB },
    { frameUrl: `${B}/api/x`, isMainFrame: true, view: viewB },
    { frameUrl: `${B}/%61pi/x`, isMainFrame: true, view: viewB },
    { frameUrl: `${B}/MEDIA/x`, isMainFrame: true, view: viewB },
    { frameUrl: 'about:blank', isMainFrame: true, view: viewB },
    { frameUrl: 'data:text/html,x', isMainFrame: true, view: viewB },
    { frameUrl: `blob:${B}/1234`, isMainFrame: true, view: viewB },
    // a frame that's gone (Electron gives no frame, so no address)
    { frameUrl: null, isMainFrame: true, view: viewB },
    { frameUrl: '', isMainFrame: true, view: viewB },
    // not a view of an instance, nor the welcome page
    { frameUrl: `${B}/`, isMainFrame: true, view: null },
    { frameUrl: 'slandr-app://welcome/', isMainFrame: true, view: null },
    // the welcome view on another address of the app's, or anywhere else
    { frameUrl: 'slandr-app://share/', isMainFrame: true, view: null, welcome: true },
    { frameUrl: `${B}/`, isMainFrame: true, view: null, welcome: true },
    { frameUrl: 'slandr-app://welcome/', isMainFrame: false, view: null, welcome: true },
  ]
  for (const from of nobody) {
    assert.equal(callerOf(from), null, JSON.stringify(from))
    for (const ch of CHANNELS) assert.equal(reach(ch, callerOf(from)), null)
  }
})

test('each channel answers the kinds its table says (S42), and an unknown channel nobody', () => {
  const table = {
    // own view
    'state:unread': ['own', 'own', null], 'state:call': ['own', 'own', null], 'state:ring': ['own', 'own', null], 'state:signed-in': ['own', 'own', null],
    'window:show': ['own', 'own', null], 'window:holding': ['own', 'own', null], 'updates:get': ['own', 'own', null], 'shortcuts:get': ['own', 'own', null], 'startup:get': ['own', 'own', null],
    'prefs:get': ['own', 'own', 'all'], 'prefs:read': ['own', 'own', 'all'], 'keys:backend': ['own', 'own', 'all'], 'keys:backend-sync': ['own', 'own', 'all'],
    'theme:set': ['own', 'own', 'all'],
    // screen share (0.10.2): whether the app's own picker is used, read as any page starts; a page's devices for its own
    // next share, from the pages that may share at all (a frame inside the page, another view: nobody, above)
    'share:caps-sync': ['own', 'own', 'all'], 'share:devices': ['own', 'own', null],
    // the Windows 10 helper's sound (0.10.2 win10-sound): a page taking it, and stopping its own share's; never the
    // welcome page (nor a frame inside a page or another view: nobody, above)
    'share:sound-ready': ['own', 'own', null], 'share:sound-stop': ['own', 'own', null],
    // the keychain: an instance's page, its own instance's records (0.10.0 P1: its own pages too)
    'keys:get': ['own', 'own', null], 'keys:put': ['own', 'own', null], 'keys:remove': ['own', 'own', null], 'keys:removePrefix': ['own', 'own', null],
    // the list and switching (0.10.0 P1, decision 3: an instance's own pages too); looking up and adding: the app's pages
    'instances:list': ['all', 'all', 'all'], 'instances:switch': ['all', 'all', 'all'],
    'instances:probe': ['all', null, 'all'], 'instances:add': ['all', null, 'all'], 'instances:openAdd': ['all', 'all', null],
    // removing: an instance's own pages, their own only (and the app asks)
    'instances:remove': ['all', 'own', null],
    // whose pages (0.10.0 P1 slice 3): answered on the copy only; own pages open the copy for it
    'instances:pages': ['own', null, null], 'instances:openAppPages': [null, 'own', null],
    'media:list': ['all', 'own', null], 'media:reset': ['all', null, null],
    'prefs:set': ['all', 'own', 'all'],
    'startup:set': ['all', null, null], 'shortcuts:set': ['all', null, null],
    'updates:check': ['all', null, null], 'updates:download': ['all', null, null], 'updates:restart': ['all', null, null],
    'close:answer': ['own', 'own', 'own'], 'link:answer': ['own', 'own', 'own'],
    'debug:tray': ['all', null, 'all'], 'debug:link': ['all', null, 'all'], 'debug:share': ['all', null, 'all'],
  }
  assert.deepEqual(Object.keys(table).sort(), [...CHANNELS].sort())
  for (const [ch, [c, n, w]] of Object.entries(table)) {
    assert.equal(reach(ch, copy), c, `${ch} copy`)
    assert.equal(reach(ch, network), n, `${ch} network`)
    assert.equal(reach(ch, welcome), w, `${ch} welcome`)
  }
  for (const ch of ['debug:anything', 'instances:wipe', 'constructor', '__proto__', 'hasOwnProperty', '']) assert.equal(reach(ch, copy), null, ch)
})

test('every channel the bridge answers is in the table, and the preload asks only for those', () => {
  const bridge = readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8')
  const handled = [...bridge.matchAll(/\b(?:handle|on)\('([a-z]+:[a-zA-Z-]+)'/g)].map((m) => m[1])
  assert.ok(handled.length >= 30)
  for (const ch of handled) assert.ok(CHANNELS.includes(ch), `${ch} handled but not in the table`)
  assert.equal((bridge.match(/ipcMain\.(handle|on)\(/g) ?? []).length, 2, 'every handler goes through the check')
  const preload = readFileSync(new URL('../src/preload.cjs', import.meta.url), 'utf8')
  for (const m of preload.matchAll(/ipcRenderer\.(?:invoke|send|sendSync)\('([^']+)'/g)) assert.ok(CHANNELS.includes(m[1]), `${m[1]} asked by the preload but not in the table`)
  // The test bridge only with --slandr-debug=1, which views.js passes only unpackaged (S87)
  assert.match(preload, /arg\('slandr-debug'\) === '1' \? \{ debug:/)
  assert.match(readFileSync(new URL('../src/views.js', import.meta.url), 'utf8'), /if \(debug && !app\.isPackaged\)/)
  assert.match(bridge, /if \(!app\.isPackaged\) \{\n {4}handle\('debug:tray'/)
  // (0.10.2) The page offers devices only where the app's own picker lists them (not Wayland's portal), and the sync
  // question gets an answer even when refused
  assert.match(preload, /\.\.\.\(ipcRenderer\.sendSync\('share:caps-sync'\)\?\.ownPicker === true \? \{ devices: \{ offer: \(list\) => ipcRenderer\.send\('share:devices', list\) \} \} : \{\}\)/)
  assert.match(bridge, /const SYNC = new Set\(\[[^\]]*'share:caps-sync'/)
  // (0.10.2 win10-sound) No channel starts the helper: the page only says it takes its sound and stops its own share's,
  // and the bridge hands share.js the sender (the page's own share only) and a whole number or nothing as the share
  assert.match(bridge, /on\('share:sound-ready', \(event\) => share\.takesSound\(event\.sender\)\)/)
  assert.match(bridge, /on\('share:sound-stop', \(event, _c, _r, id\) => share\.stopSound\(\{ contents: event\.sender, id: Number\.isSafeInteger\(id\) \? id : null \}\)\)/)
  assert.deepEqual([...bridge.matchAll(/share\.(startSound|setUpSound|start)\b/g)].map((m) => m[0]), [])
  assert.deepEqual([...preload.matchAll(/ipcRenderer\.(?:send|invoke|sendSync)\('(share:sound[^']*)'/g)].map((m) => m[1]).sort(), ['share:sound-ready', 'share:sound-stop'])
})

test('preferences: each kind its sections; shortcuts, startup and repairs never; a plain object under its size; the zoom a number', () => {
  const ok = { appearance: { theme: 'dark' }, voice: { input: 'x' }, notifications: { desktop: true, sound: false }, closing: { mode: 'tray' }, updates: { auto: false }, zoom: 1.1 }
  for (const [kind, who] of [['copy', copy], ['network', network], ['welcome', welcome]]) {
    for (const [section, value] of Object.entries(ok)) assert.equal(maySetPref(who, section, value), PREF_SECTIONS[kind].includes(section), `${kind} ${section}`)
    for (const section of ['shortcuts', 'startup', 'repairs', 'constructor', '__proto__', '', null, 3]) assert.equal(maySetPref(who, section, {}), false, `${kind} ${section}`)
  }
  // (0.10.0 P1 fix round 1: an instance's own pages, the look and the zoom; never the computer's voice or notifications)
  assert.deepEqual(PREF_SECTIONS.network, ['appearance', 'zoom'])
  for (const section of ['voice', 'notifications', 'closing', 'updates']) assert.equal(maySetPref(network, section, ok[section]), false, `network ${section}`)
  assert.equal(maySetPref(network, 'voice', { mode: 'voiceActivity', autoSensitivity: false, sensitivity: 0 }), false)
  assert.equal(maySetPref(null, 'appearance', {}), false)
  // Shapes
  for (const bad of [null, [], 'dark', 3, true, new Date(), new Map()]) assert.equal(maySetPref(copy, 'voice', bad), false, String(bad))
  for (const bad of ['1', NaN, Infinity, 0, 0.1, 6, null, {}]) assert.equal(maySetPref(copy, 'zoom', bad), false, String(bad))
  assert.equal(maySetPref(copy, 'zoom', 0.8), true)
  // Sizes: 16 KB a section, the look 1 MB (theme files of 16 KB each, kept per instance)
  assert.equal(maySetPref(copy, 'voice', { x: 'a'.repeat(16 * 1024 - 20) }), true)
  assert.equal(maySetPref(copy, 'voice', { x: 'a'.repeat(16 * 1024) }), false)
  assert.equal(maySetPref(copy, 'appearance', { instanceThemes: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`https://i${i}.lan`, 'x'.repeat(16 * 1024)])) }), true)
  assert.equal(maySetPref(copy, 'appearance', { customTheme: 'x'.repeat(1024 * 1024) }), false)
  const loop = {}; loop.self = loop
  assert.equal(maySetPref(copy, 'voice', loop), false)
})

test('an instance’s own page keeps the other instances’ themes as they were', () => {
  const stored = { theme: 'light', instanceThemes: { [B]: 'B’s theme', 'https://c.lan': 'C’s theme' } }
  const sent = { theme: 'dark', instanceThemes: { [B]: 'replaced', [A]: 'A’s own', 'https://new.lan': 'planted' } }
  assert.deepEqual(ownThemesOnly(sent, stored, A), { theme: 'dark', instanceThemes: { [B]: 'B’s theme', 'https://c.lan': 'C’s theme', [A]: 'A’s own' } })
  // …and removing its own takes only its own
  assert.deepEqual(ownThemesOnly({ theme: 'x' }, { instanceThemes: { [A]: 'old', [B]: 'kept' } }, A), { theme: 'x', instanceThemes: { [B]: 'kept' } })
  assert.deepEqual(ownThemesOnly({ instanceThemes: 'nope' }, undefined, A), { instanceThemes: {} })
})

test('a question: only the page asked answers, once; a second question answers the first “dropped”', () => {
  const q = question('cancel')
  const got = []
  assert.equal(q.answer(7, 'add'), false, 'nobody asked')
  q.ask(7, (a) => got.push(['first', a]))
  assert.equal(q.answer(8, 'add'), false, 'another page')
  assert.deepEqual(got, [])
  assert.equal(q.answer(7, 'browser'), true)
  assert.equal(q.answer(7, 'add'), false, 'once')
  assert.deepEqual(got, [['first', 'browser']])
  q.ask(7, (a) => got.push(['second', a]))
  q.ask(9, (a) => got.push(['third', a]))
  assert.equal(q.pending(), 9)
  assert.equal(q.answer(7, 'add'), false)
  assert.equal(q.answer(9, 'add'), true)
  assert.deepEqual(got, [['first', 'browser'], ['second', 'cancel'], ['third', 'add']])
})

test('a shortcut goes to the page in a call, else the one on screen, never every page', () => {
  assert.equal(shortcutTarget('a', 'b'), 'a')
  assert.equal(shortcutTarget(undefined, 'b'), 'b')
  assert.equal(shortcutTarget(null, null), null)
})

test('the call that counts: the copy’s before one an instance’s own pages report, else the first (fix round 1)', () => {
  const rank = (id) => (id.startsWith('own') ? 1 : 0)
  const call = (channel) => ({ call: { channel, server: 's', muted: false, deafened: false } })
  // An instance's own pages reporting a call that isn't, first and over and over, don't take it from the copy's real one
  assert.equal(firstCall(new Map([['own-p', call('Not a call')], ['q', call('A real call')]]), rank).instanceId, 'q')
  assert.equal(firstCall(new Map([['q', call('A real call')], ['own-p', call('Not a call')]]), rank).channel, 'A real call')
  // A real call on an instance's own pages, alone, is the one (push to talk works there)
  assert.deepEqual(firstCall(new Map([['own-p', call('Lounge')], ['q', { call: null }]]), rank), { instanceId: 'own-p', channel: 'Lounge', server: 's', muted: false, deafened: false })
  // Two of a kind: the first reported, as before
  assert.equal(firstCall(new Map([['a', call('1')], ['b', call('2')]]), rank).instanceId, 'a')
  assert.equal(firstCall(new Map([['a', { call: null }], ['b', {}]]), rank), null)
  assert.equal(firstCall(new Map(), rank), null)
  const tray = readFileSync(new URL('../src/tray.js', import.meta.url), 'utf8')
  const bridge = readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8')
  assert.match(tray, /return firstCall\(state, \(id\) => rankOf\(id\)\)/)
  assert.match(bridge, /tray\.rankCalls\(\(id\) => \(views\.kindOf\(views\.webContentsOf\(id\)\) === 'network' \? 1 : 0\)\)/)
})

test('an instance’s own pages: switching just after the person’s click (never a key), showing the window only when it isn’t in use (fix round 1)', () => {
  const now = 1_000_000
  assert.equal(usedJustNow(now - 50, now), true)
  assert.equal(usedJustNow(now - GESTURE_MS, now), true)
  for (const at of [now - GESTURE_MS - 1, now - 60_000, now + 10, null, undefined, 'x', NaN]) assert.equal(usedJustNow(at, now), false, String(at))
  const bridge = readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8')
  assert.match(bridge, /caller\.kind === 'network' && !usedJustNow\(views\.lastInputAt\(event\.sender\)\)\) return refuse\('instances:switch'/)
  assert.match(bridge, /caller\.kind === 'network' && win && win\.isVisible\(\) && !win\.isMinimized\(\) && win\.isFocused\(\) && views\.shownInstance\(\) !== caller\.instanceId\) return refuse\('window:show'/)
  const views = readFileSync(new URL('../src/views.js', import.meta.url), 'utf8')
  assert.match(views, /webContents\.on\('input-event', \(_event, input\) => \{ if \(PERSON\.has\(input\.type\)\) inputAt\.set/)
  // Clicks and taps, never keys (read round 2)
  assert.match(views, /const PERSON = new Set\(\['mouseDown', 'mouseUp', 'gestureTap', 'touchStart', 'touchEnd'\]\)/)
  assert.match(bridge, /views\.show\(id, \{ focus: caller\.kind !== 'network' \}\)/)
})

test('one log line per channel a minute, and only the frame’s origin and path', () => {
  let t = 0
  const log = refusals(() => t)
  const lines = []
  for (let i = 0; i < 50; i++) { if (log('instances:remove')) lines.push(t); if (log('prefs:set')) lines.push(t); t += 1000 }
  assert.equal(lines.length, 2)
  t = 61_000
  assert.equal(log('instances:remove'), true)
  assert.equal(whereFrom(`${A}/attack?token=secret#x`), `${A}/attack`)
  assert.equal(whereFrom('slandr-app://welcome/?address=x'), 'slandr-app://welcome/')
  assert.equal(whereFrom(null), '(a frame that has gone)')
})

test('what an instance’s client paths come from follows its view, and the bridge asks the view (0.10.0 P1)', async () => {
  const { release, servedAs, settle } = await import('../src/served.js')
  assert.equal(servedAs(A), 'copy')
  settle(A, 'network')
  assert.equal(servedAs(A), 'network')
  assert.equal(servedAs(B), 'copy')
  settle(B, 'instance')
  assert.equal(servedAs(B), 'copy', 'only the word network')
  release(A)
  assert.equal(servedAs(A), 'copy')
  const views = readFileSync(new URL('../src/views.js', import.meta.url), 'utf8')
  const bridge = readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
  assert.match(views, /const kind = copy \|\| standIn \? 'copy' : pagesOf\(inst\)\n {2}settle\(inst\.origin, kind\)/)
  // (slice 4) An instance's own pages that fail to load, or answer 502/503/504, are made again as the copy standing in
  assert.match(views, /if \(kind === 'network'\) standInWhenDown\(id, view, inst\.origin\)/)
  assert.match(views, /const DOWN = new Set\(\[502, 503, 504\]\)/)
  assert.match(views, /if \(isMainFrame && code !== -3\) down/)
  assert.match(views, /--slandr-pages=\$\{kind === 'network' \? 'instance' : 'copy'\}/)
  assert.match(views, /\{ debug: kind === 'copy' \}/)
  assert.equal((bridge.match(/kind: views\.kindOf\(contents\)/g) ?? []).length, 2)
  assert.doesNotMatch(bridge, /pages: inst\.pages/)
  assert.match(client, /const fromNetwork = \(inst\) => servedAs\(inst\.origin\) === 'network' \|\| devClient\(\)/)
  assert.doesNotMatch(client, /import \{ pagesOf/)
})

test('a stand-in waits 30 s, twice as long after its instance’s own pages failed again right after coming back, 10 min at most (fix round 2)', async () => {
  const { standInWait } = await import('../src/served.js')
  assert.equal(standInWait(undefined, false), 30_000)
  const waits = []
  let w
  for (let i = 0; i < 7; i++) { w = standInWait(w, i > 0); waits.push(w / 1000) }
  assert.deepEqual(waits, [30, 60, 120, 240, 480, 600, 600])
  // A stand-in that wasn't right after a return (its own pages had loaded) starts over
  assert.equal(standInWait(480_000, false), 30_000)
  for (const bad of [NaN, -1, Infinity, 0]) assert.equal(standInWait(bad, true), 60_000, String(bad))
  // Five minutes of a front page that answers while its own pages answer 503: its own pages come back at 30, 90 and
  // 210 s (the next at 450 s), three times
  let t = 0, back = 0, wait
  for (let first = true; ; first = false) { wait = standInWait(wait, !first); t += wait / 1000; if (t > 300) break; back++ }
  assert.equal(back, 3)
  const views = readFileSync(new URL('../src/views.js', import.meta.url), 'utf8')
  assert.match(views, /const failedAgain = justBack\.delete\(id\)/)
  assert.match(views, /if \(hasOwnPages\(read\)\) justBack\.add\(id\)/)
})

test('an instance’s own pages hear only the name and address of the other instances (fix round 2)', () => {
  const bridge = readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8')
  assert.match(bridge, /const named = \(i\) => \(\{ id: i\.id, origin: i\.origin, host: new URL\(i\.origin\)\.host, name: i\.name \}\)/)
  assert.match(bridge, /caller\.kind === 'network' && i\.id !== caller\.instanceId \? named\(i\) : pub\(i\)/)
})
