// 0.9.2: theme packages. An Admin installs a theme for the whole instance
// (Instance admin → Themes): a zip of theme.json and its WOFF2 fonts, or
// a theme file alone. Everyone picks it in Appearance. A package is a file
// a stranger made: values and fonts, nothing else, all checked first.
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, connect, sleep, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const P = 'it-thpkg'
await cleanupLeftovers(P)
const users = []
const installed = []
// The instance's own themes, in their order, put back at the end (0.9.14)
const before = (await query(`select id from instance_themes order by position, created_at`)).map((r) => r.id)
const font = new Uint8Array(readFileSync(path.join(REPO, 'apps/client/public/fonts/newsreader-latin.woff2')))
const theme = { slandrTheme: 2, name: `Onyx ${Date.now()}`, author: 'Slandr', base: 'midnight',
  tokens: { paper: '0 0 0', ink: '242 242 242', accent: '255 122 26', 'on-accent': '0 0 0', 'font-display': "'Onyx Display', Georgia, serif" },
  corners: { control: 0, card: 0, pill: 0, avatar: 0 }, display: { case: 'upper', tracking: 8 },
  fonts: [{ family: 'Onyx Display', file: 'fonts/display.woff2', weight: '400 700' }] }
const pack = (t = theme, files = { 'fonts/display.woff2': font }) => zipSync({ 'theme.json': strToU8(JSON.stringify(t)), ...files })
const send = async (user, bytes, { check: only = false, name = 'theme.slandrtheme' } = {}) => {
  const form = new FormData()
  form.append('file', new Blob([bytes]), name)
  const res = await fetch(`${BASE}/api/instance/themes${only ? '?check=1' : ''}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const bad = async (bytes) => send(users[0], bytes).then((r) => [r.status, r.json?.checks?.some((c) => !c.ok) ?? false])

try {
  const A = await signUp(P, 'a', 'Ada Admin')
  const U = await signUp(P, 'u', 'Uma User', { host: false })
  users.push(A, U)
  check('installing takes an Admin', 403, (await send(U, pack())).status)
  check('…and so does the list of installed themes', 403, (await http(U.cookie, 'GET', '/api/instance/themes')).status)
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ check, then install
  const looked = await send(A, pack(), { check: true })
  check('a package is checked without being installed', [200, true, theme.name, true, 0],
    [looked.status, looked.json?.ok, looked.json?.name, looked.json?.checks?.every((c) => c.ok), (await query(`select count(*)::int as n from instance_themes where name = $1`, [theme.name]))[0].n])
  check('the checks say what\'s in it: its fonts, and that nothing comes from elsewhere', [true, true],
    [looked.json.checks.some((c) => /1 font inside the package/.test(c.text)), looked.json.checks.some((c) => /nothing loaded from elsewhere/.test(c.text))])
  const put = await send(A, pack())
  check('installed', [201, theme.name, true, 2], [put.status, put.json?.theme?.name, put.json?.theme?.enabled, put.json?.theme?.format])
  const id = put.json.theme.id
  installed.push(id)

  // ------------------------------------------------------------ everyone can pick it
  const offered = (await http(U.cookie, 'GET', '/api/themes')).json.themes
  check('it\'s offered to everyone, with the package it came from', [true, id], [offered.some((t) => t.id === id), offered.find((t) => t.id === id)?.theme.package])
  const f = await fetch(`${BASE}/api/themes/${id}/fonts/display.woff2`)
  // (0.9.18: decoded and encoded again before it's kept, so its bytes are the re-encoded font's, near the original's size)
  const servedFont = new Uint8Array(await f.arrayBuffer())
  check('its font is served as a font, re-encoded, cacheable, to anyone', [200, 'font/woff2', 'wOF2', true, 'nosniff'], [f.status, f.headers.get('content-type'), String.fromCharCode(...servedFont.subarray(0, 4)), Math.abs(servedFont.length - font.length) < font.length * 0.1, f.headers.get('x-content-type-options')])
  check('a font the theme doesn\'t name isn\'t served', [404, 404], [(await fetch(`${BASE}/api/themes/${id}/fonts/other.woff2`)).status, (await fetch(`${BASE}/api/themes/${id}/fonts/..%2F..%2Fsecret`)).status])
  const wear = await http(U.cookie, 'PUT', '/api/users/me/instance-theme', { id })
  const me = (await http(U.cookie, 'GET', '/api/auth/me')).json.user
  check('someone puts it on: it\'s their theme now, pointing at the package', [200, 'custom', id, 0], [wear.status, me.theme, JSON.parse(me.customTheme).package, JSON.parse(me.customTheme).corners.control])
  check('the Admin sees how many wear it', 1, (await http(A.cookie, 'GET', '/api/instance/themes')).json.themes.find((t) => t.id === id)?.wearers)
  check('a theme file someone loads for themselves can\'t carry fonts or name a package', [400, 400],
    [(await http(U.cookie, 'PUT', '/api/users/me/theme', theme)).status, (await http(U.cookie, 'PUT', '/api/users/me/theme', { ...theme, fonts: undefined, package: id })).status])

  // ------------------------------------------------------------ off, and removed
  check('turned off, it\'s no longer offered or picked', [200, false, 404],
    [(await http(A.cookie, 'PATCH', `/api/instance/themes/${id}`, { enabled: false })).status, (await http(U.cookie, 'GET', '/api/themes')).json.themes.some((t) => t.id === id), (await http(U.cookie, 'PUT', '/api/users/me/instance-theme', { id })).status])
  const off = (await http(U.cookie, 'GET', '/api/auth/me')).json.user
  check('…and whoever wore it is back on System', ['system', null], [off.theme, off.customTheme ?? null])
  check('on again: offered, and nobody wears it until they pick it', [200, true, 'system', 0], [(await http(A.cookie, 'PATCH', `/api/instance/themes/${id}`, { enabled: true })).status,
    (await http(U.cookie, 'GET', '/api/themes')).json.themes.some((t) => t.id === id), (await http(U.cookie, 'GET', '/api/auth/me')).json.user.theme, (await http(A.cookie, 'GET', '/api/instance/themes')).json.themes.find((t) => t.id === id)?.wearers])
  await http(U.cookie, 'PUT', '/api/users/me/instance-theme', { id })
  check('removed', 204, (await http(A.cookie, 'DELETE', `/api/instance/themes/${id}`)).status)
  const after = (await http(U.cookie, 'GET', '/api/auth/me')).json.user
  check('…whoever wore it is back on System, and its font is gone', ['system', null, 404], [after.theme, after.customTheme ?? null, (await fetch(`${BASE}/api/themes/${id}/fonts/display.woff2`)).status])

  // ------------------------------------------------------------ a theme file alone, and what's refused
  const plain = await send(A, strToU8(JSON.stringify({ slandrTheme: 1, name: `House ${Date.now()}`, base: 'light', tokens: { accent: '47 111 94' } })), { name: 'house.json' })
  check('a theme file with no fonts installs without a package', [201, 1], [plain.status, plain.json?.theme?.format])
  installed.push(plain.json.theme.id)
  check('not a theme at all', [400, true], await bad(strToU8('hello')))
  check('a zip with no theme.json', [400, true], await bad(zipSync({ 'readme.txt': strToU8('hi') })))
  check('a font that\'s named but isn\'t in the package', [400, true], await bad(pack(theme, {})))
  check('a font that isn\'t a WOFF2 font', [400, true], await bad(pack(theme, { 'fonts/display.woff2': strToU8('<svg onload=alert(1)>') })))
  check('a theme with fonts sent as a bare file', [400, true], await bad(strToU8(JSON.stringify(theme))))
  check('a font-family that reaches outside', [400, true], await bad(pack({ ...theme, tokens: { ...theme.tokens, 'font-display': "url('https://fonts.example.net/x.woff2')" } })))
  check('a font file path outside fonts/', [400, true], await bad(pack({ ...theme, fonts: [{ family: 'X', file: '../x.woff2' }] })))
  check('a theme that names its own package', [400, true], await bad(strToU8(JSON.stringify({ slandrTheme: 2, name: 'Sneaky', base: 'dark', tokens: { paper: '1 1 1' }, package: '00000000-0000-4000-8000-000000000000' }))))
  const later = await send(A, strToU8(JSON.stringify({ slandrTheme: 7, name: 'Later', base: 'dark', tokens: { paper: '1 1 1' } })), { name: 'later.json', check: true })
  check('a format newer than this version says so', true, (later?.json?.checks ?? []).some((c) => !c.ok && /format 7, newer than this version of Slandr reads \(format 6 at the most\)/.test(c.text)))
  check('text nobody could read', [400, true], await bad(strToU8(JSON.stringify({ slandrTheme: 1, name: 'Fog', base: 'light', tokens: { paper: '200 200 200', ink: '190 190 190' } }))))
  // ------------------------------------------------------------ 0.9.13: format 4, and the pairs the install check measures
  const file = (t) => strToU8(JSON.stringify(t))
  const said = async (t) => (await send(A, file(t), { name: 'x.json', check: true })).json?.checks ?? []
  const failed = async (t) => (await said(t)).filter((c) => !c.ok).map((c) => c.text)
  const six = { accent: '72 210 190', 'accent-dark': '110 226 208', 'accent-soft': '14 56 58', 'accent-ink': '110 226 208', 'on-accent': '4 22 24', wordmark: '72 210 190' }
  const deep = { slandrTheme: 4, name: `Deep ${Date.now()}`, base: 'dark', tokens: { paper: '10 24 36', surface: '20 40 56', ink: '222 236 242', selected: '26 56 76', ...six, danger: '240 104 96', 'on-danger': '20 6 10', leave: '192 84 79' } }
  const looked4 = await send(A, file(deep), { name: 'deep.json', check: true })
  check('a format 4 theme passes, and the checks name each pair', [200, true, ['Format 4, which this version of Slandr understands', 'Text passes contrast on the page', 'The keyboard’s focus ring shows on the page and on cards', 'The words on a destructive button pass contrast', 'The words on Leave, in a call, pass contrast', 'A switch shows which option is on, and its words pass contrast']],
    [looked4.status, looked4.json?.ok, ['Format 4', 'Text passes', 'focus ring', 'destructive button', 'Leave', 'A switch'].map((part) => looked4.json?.checks?.find((c) => c.ok && c.text.includes(part))?.text)])
  check('…each check is ok and text, and nothing warns', [['ok', 'text']], [...new Set(looked4.json.checks.map((c) => JSON.stringify(Object.keys(c))))].map((k) => JSON.parse(k)))
  const put4 = await send(A, file(deep), { name: 'deep.json' })
  check('…and installs as format 4, with its on-danger', [201, 4, '20 6 10'], [put4.status, put4.json?.theme?.format, put4.json?.theme?.theme?.tokens?.['on-danger']])
  if (put4.json?.theme?.id) installed.push(put4.json.theme.id)
  // …and depth (0.9.13): a midnight package that draws its depth as a plain shadow installs as format 4 with it
  const plainNight = { slandrTheme: 4, name: `Plain night ${Date.now()}`, base: 'midnight', tokens: { paper: '26 12 38', sidebar: '20 9 31', surface: '44 22 60', ink: '255 240 246' }, depth: 'shadow' }
  const putPlain = await send(A, file(plainNight), { name: 'plain.json' })
  check('a package with a depth installs as format 4, and keeps it', [201, 4, 'shadow'], [putPlain.status, putPlain.json?.theme?.format, putPlain.json?.theme?.theme?.depth])
  if (putPlain.json?.theme?.id) installed.push(putPlain.json.theme.id)
  check('…one that says 3 is refused, and told which number it needs', ['It isn’t a theme this version understands: Depth needs "slandrTheme": 4 (depth).'], await failed({ ...plainNight, slandrTheme: 3 }))
  check('on-danger in a package that says 3 is refused, and told which number it needs', ['It isn’t a theme this version understands: The on-danger token needs "slandrTheme": 4 (tokens.on-danger).'], await failed({ ...deep, slandrTheme: 3 }))
  const noOwn = Object.fromEntries(Object.entries(deep.tokens).filter(([name]) => name !== 'on-danger'))
  check('a light red under the base’s white words', [true, 1], await failed({ ...deep, slandrTheme: 1, tokens: noOwn }).then((f) => [/^The words on a destructive button are hard to read \(on-danger on danger: contrast 3\.\d\d; 4\.5 is the least\)\. Its on-danger is the dark base’s own/.test(f[0] ?? ''), f.length]))
  check('an accent the page hides: no focus ring, and no chosen segment', [true, true, 2], await failed({ ...deep, tokens: { ...deep.tokens, accent: '24 44 60' } }).then((f) => [/^The keyboard’s focus ring is hard to see on (the page|cards) \(the accent on (paper|surface): contrast 1\.\d\d; 3 is the least\)\.$/.test(f[0] ?? ''), /^A switch’s chosen option is hard to tell from the others \(accent on selected: contrast 1\.\d\d; 3 is the least\)\.$/.test(f[1] ?? ''), f.length]))
  check('a Leave red the base’s white words don’t carry', ['The words on Leave, in a call, are hard to read (the dark base’s white words on leave: contrast 4.22; 4.5 is the least). A file can’t set those words: pick a leave that carries them.'], await failed({ ...deep, tokens: { ...deep.tokens, leave: '200 88 82' } }))
  // A reader's accent that draws weakly on a theme's page is a warning: listed, and the theme installs.
  const haze = { slandrTheme: 1, name: `Haze ${Date.now()}`, base: 'dark', tokens: { paper: '95 95 95', surface: '100 100 100' } }
  const hazy = await send(A, file(haze), { name: 'haze.json', check: true })
  const warned = (hazy.json?.checks ?? []).filter((c) => c.warning)
  // (two warnings since 0.9.15: its grey cards also carry no code colors of the dark base's, so its code is one color;
  // four since 0.10.0: the dark base's muted, and the readers' accents as links, fall short on that grey page too)
  check('a page moved under the readers’ accents: checked, it passes with a warning that names them', [200, true, true, 4, true],
    [hazy.status, hazy.json?.ok, hazy.json?.checks?.every((c) => c.ok), warned.length, /^With (every built-in accent|the [a-z, ]+ accents?), the keyboard’s focus ring is weak on this theme’s (page|cards) \(\w+ on (paper|surface): contrast \d\.\d\d; 3 is the least\)\. (People who pick (it|them)( and use it over the theme’s own accent)?|Everyone|Anyone who uses their own accent over the theme’s) will see a faint ring\.$/.test(warned[0]?.text ?? '')])
  check('…a warning is ok, text and warning: true; the other checks stay ok and text', [['ok', 'text', 'warning'], true, ['ok', 'text']], [Object.keys(warned[0] ?? {}), warned[0]?.warning, [...new Set(hazy.json.checks.filter((c) => !c.warning).flatMap((c) => Object.keys(c)))]])
  const putHaze = await send(A, file(haze), { name: 'haze.json' })
  check('…the second and third are the page’s own: muted text, then links in the readers’ accents', [true, true],
    [/^Some text is hard to read on the page itself: muted text has contrast \d\.\d\d on paper \(4\.5 is the least\)\. Pick colors that carry it\.$/.test(warned[1]?.text ?? ''), /^With (every built-in accent|the [a-z, ]+ accents?), links are hard to read on this theme’s page \(\w+ on paper: contrast \d\.\d\d; 4\.5 is the least\)\./.test(warned[2]?.text ?? '')])
  check('…the last is code’s', true, /^Code shows in one color on this theme: the dark base’s code colors are hard to read in (a code block|inline code)/.test(warned[3]?.text ?? ''))
  check('…and it installs, the warnings in the answer', [201, 4], [putHaze.status, (putHaze.json?.checks ?? []).filter((c) => c.warning).length])
  if (putHaze.json?.theme?.id) installed.push(putHaze.json.theme.id)
  check('the theme’s own colors falling short still refuse: its words on a track it moved', [400, true], await send(A, file({ slandrTheme: 1, name: 'Slab', base: 'dark', tokens: { paper: '120 120 120', surface: '130 130 130', ink: '0 0 0' } })).then((r) => [r.status, r.json.checks.some((c) => !c.ok && /^The words of a switch’s other options are hard to read/.test(c.text))]))
  check('one of ink and paper alone is measured against the base’s other', ['Text is hard to read on the page (contrast 1.1; 4.5 is the least).'], (await failed({ slandrTheme: 1, name: 'Dusk', base: 'light', tokens: { paper: '40 40 40' } })).filter((t) => t.startsWith('Text')))
  check('a theme that sets none of a pair’s tokens gets no line for it', ['Format 1, which this version of Slandr understands', '1 value for the documented tokens, on dark', 'No code, and nothing loaded from elsewhere'], (await said({ slandrTheme: 1, name: 'Pin', base: 'dark', tokens: { pin: '240 200 110' } })).map((c) => c.text))
  // ------------------------------------------------------------ 0.9.15: format 5, a texture of Slandr's own tiles, measured
  const slate = { slandrTheme: 5, name: `Slate ${Date.now()}`, base: 'dark', tokens: { paper: '31 31 31', ink: '220 220 220' }, texture: { chat: [{ tile: 'grain-d', blend: 'overlay', strength: 30 }], columns: [{ tile: 'tooth-d', blend: 'overlay', strength: 22, soften: 0.8 }] } }
  const lookedSlate = await send(A, file(slate), { name: 'slate.json', check: true })
  check('a format 5 theme with a texture that only darkens passes, the texture measured and named among the checks', [200, true, true, true],
    [lookedSlate.status, lookedSlate.json?.ok, (lookedSlate.json?.checks ?? []).some((c) => c.ok && c.text === 'Text passes contrast over the theme’s texture'), (lookedSlate.json?.checks ?? []).some((c) => c.ok && /^a texture from Slandr’s own tiles: values only$/i.test(c.text))])
  const putSlate = await send(A, file(slate), { name: 'slate.json' })
  check('…and installs as format 5, with its texture', [201, 5, 'tooth-d', 0.8], [putSlate.status, putSlate.json?.theme?.format, putSlate.json?.theme?.theme?.texture?.columns?.[0]?.tile, putSlate.json?.theme?.theme?.texture?.columns?.[0]?.soften])
  // (removed again at once: the order checks below count the four installed above)
  if (putSlate.json?.theme?.id) check('…and is removed', 204, (await http(A.cookie, 'DELETE', `/api/instance/themes/${putSlate.json.theme.id}`)).status)
  check('a tile that lightens a dark theme past what its text allows is refused, the tile named', ['Text is hard to read over the texture in the chat window: the smear tile lightens it until muted text falls to contrast 4.00 (4.5 is the least). Lower its strength, or use a tile that only darkens.'],
    await failed({ ...slate, texture: { chat: [{ tile: 'smear', strength: 70 }, { tile: 'grain-d', blend: 'overlay', strength: 30 }] } }))
  check('a texture in a package that says 4 is refused, and told which number it needs', ['It isn’t a theme this version understands: Texture needs "slandrTheme": 5 (texture).'], await failed({ ...slate, slandrTheme: 4 }))
  // A lines layer's feed holes (0.9.15): a package that has them passes the same checks, and one saying 4 is told the number
  const fed = { slandrTheme: 5, name: `Fanfold ${Date.now()}`, base: 'light', tokens: { paper: '247 250 244', ink: '30 36 32' }, backdrop: { layers: [{ type: 'lines', color: '170 212 170', strength: 25, size: 88, weight: 44, feed: { width: 22, hole: 4, spacing: 24, perforation: 'dashed' } }], paper: 100, sidebar: 100, panel: 100 } }
  const lookedFed = await send(A, file(fed), { name: 'fanfold.json', check: true })
  check('a package with feed holes passes, its backdrop values only', [200, true, true], [lookedFed.status, lookedFed.json?.ok, (lookedFed.json?.checks ?? []).some((c) => c.ok && /^a backdrop: values only$/i.test(c.text))])
  // (0.10.0, K8 T1: and the text over its backdrop, with nothing to warn of)
  check('…its text passes over its backdrop, and nothing warns', [true, 0], [(lookedFed.json?.checks ?? []).some((c) => c.ok && !c.warning && c.text === 'Text passes contrast over the theme’s backdrop'), (lookedFed.json?.checks ?? []).filter((c) => c.warning).length])
  // A strong wash (0.10.0): its own text falls short over it, a warning that names the color, its figure and the place; it installs
  const wash = { slandrTheme: 5, name: `Wash ${Date.now()}`, base: 'light', tokens: { paper: '250 250 250', ink: '30 30 30', 'ink-soft': '30 30 30', muted: '30 30 30' }, backdrop: { layers: [{ type: 'linear', color: '40 40 40', strength: 60 }] } }
  const lookedWash = await send(A, file(wash), { name: 'wash.json', check: true })
  check('a package with a strong wash passes, warned of its text over it by color, figure and place', [200, true, 'Text may be hard to read over this theme’s backdrop: ink text falls to contrast 3.99 where its layers are strongest (4.5 is the least). Lower their strength, or move the text colors further from them.', true],
    [lookedWash.status, lookedWash.json?.ok, (lookedWash.json?.checks ?? []).find((c) => c.warning)?.text, (lookedWash.json?.checks ?? []).every((c) => c.ok)])
  const putWash = await send(A, file(wash), { name: 'wash.json' })
  check('…and installs, the warnings in the answer', [201, 2], [putWash.status, (putWash.json?.checks ?? []).filter((c) => c.warning).length])
  // (removed again, so the four the order checks below count are still the four)
  if (putWash.json?.theme?.id) check('…and is removed', 204, (await http(A.cookie, 'DELETE', `/api/instance/themes/${putWash.json.theme.id}`)).status)
  check('feed holes in a package that says 4 are refused, and told which number it needs', ['It isn’t a theme this version understands: A lines layer with feed holes needs "slandrTheme": 5 (backdrop.layers.0).'], await failed({ ...fed, slandrTheme: 4 }))
  check('a tile that isn\'t one of Slandr\'s is refused before anything is measured', [true], await failed({ ...slate, texture: { chat: [{ tile: 'https://evil.example/n.png', strength: 30 }] } }).then((f) => [/^It (points at something outside this instance, which a theme can’t do|isn’t a theme this version understands): A tile is one of Slandr's own/.test(f[0] ?? '')]))
  // ------------------------------------------------------------ 0.9.15: format 5, code colors, measured on a block and inline
  const syntax = { slandrTheme: 5, name: `Syntax ${Date.now()}`, base: 'dark', tokens: { paper: '30 33 40', panel: '36 40 48', surface: '44 49 58', ink: '220 224 230', 'code-keyword': '196 124 222', 'code-string': '156 198 124', 'code-number': '212 158 106', 'code-comment': '146 154 168', 'code-function': '102 178 238', 'code-punctuation': '192 198 208' }, code: { comment: { italic: true }, keyword: { weight: 600 } } }
  const lookedSyntax = await send(A, file(syntax), { name: 'syntax.json', check: true })
  check('a format 5 theme with its own code colors passes, code measured and its type named among the checks', [200, true, true, true],
    [lookedSyntax.status, lookedSyntax.json?.ok, (lookedSyntax.json?.checks ?? []).some((c) => c.ok && c.text === 'Code colors pass contrast in a code block and inline'), (lookedSyntax.json?.checks ?? []).some((c) => c.ok && /^Code’s weight, italics and underline: values only$/.test(c.text))])
  const putSyntax = await send(A, file(syntax), { name: 'syntax.json' })
  check('…and installs as format 5, with its code colors and type', [201, 5, '196 124 222', true], [putSyntax.status, putSyntax.json?.theme?.format, putSyntax.json?.theme?.theme?.tokens?.['code-keyword'], putSyntax.json?.theme?.theme?.code?.comment?.italic])
  if (putSyntax.json?.theme?.id) check('…and is removed', 204, (await http(A.cookie, 'DELETE', `/api/instance/themes/${putSyntax.json.theme.id}`)).status)
  check('a code color under 4.5 to 1 on a block or inline is refused, the token named', [1, true],
    await failed({ ...syntax, tokens: { ...syntax.tokens, 'code-comment': '96 102 112' } }).then((f) => [f.length, /^Code is hard to read in (a code block|inline code) \(code-comment on (panel|surface): contrast \d\.\d\d; 4\.5 is the least\)\.$/.test(f[0] ?? '')]))
  check('a code color in a package that says 4 is refused, and told which number it needs', ['It isn’t a theme this version understands: The code-keyword token needs "slandrTheme": 5 (tokens.code-keyword).'], await failed({ ...syntax, slandrTheme: 4, code: undefined }))
  const blueprint = { slandrTheme: 3, name: `Blue slate ${Date.now()}`, base: 'dark', tokens: { paper: '12 50 102', sidebar: '10 44 92', panel: '16 58 114', surface: '22 68 128', ink: '246 250 255', 'ink-soft': '226 238 252', muted: '212 228 248' } }
  const blue = await send(A, file(blueprint), { name: 'blue.json', check: true })
  check('a theme its base’s code colors don’t read on passes, warned that its code shows in one color', [200, true, [true]],
    [blue.status, blue.json?.ok, (blue.json?.checks ?? []).filter((c) => c.warning).map((c) => /^Code shows in one color on this theme: the dark base’s code colors are hard to read in (a code block|inline code) \(code-comment on (panel|surface): contrast 3\.\d\d; 4\.5 is the least\)\. Set the six code colors, in a file that says format 5, to color it\.$/.test(c.text))])
  check('a package over the size limit', 400, (await send(A, new Uint8Array(2 * 1024 * 1024 + 10))).status)
  check('a theme.json too large to be one is not unpacked', [400, true], await bad(zipSync({ 'theme.json': strToU8(JSON.stringify({ ...theme, name: 'x'.repeat(40_000) })) })))
  check('none of those was installed', 0, (await query(`select count(*)::int as n from instance_themes where name in ('Sneaky', 'Fog', 'Slab', 'Dusk')`))[0].n)
  // ------------------------------------------------------------ 0.10.0: format 6, a theme's own shades of readers' accents
  const shaded = { slandrTheme: 6, name: `Shaded ${Date.now()}`, base: 'dark', tokens: { ink: '236 238 242' } }
  const refusedAt = async (accents, where, words = /./) => { const no = await failed({ ...shaded, accents }); return no.length === 1 && no[0].endsWith(`(${where}).`) && words.test(no[0]) }
  check('format 6: a shade that isn’t one is refused, by its path', [true, true, true, true, true, true, true],
    [await refusedAt({ red: { accent: '1 2 3' } }, 'accents'), await refusedAt({ violet: { mark: '1 2 3' } }, 'accents.violet'), await refusedAt({ violet: { paper: '1 2 3' } }, 'accents.violet'),
      await refusedAt({ violet: { accent: '#fff' } }, 'accents.violet.accent', /^It isn’t a theme this version understands: A color is "R G B", each 0 to 255/),
      await refusedAt({ violet: { accent: 'url(https://evil.example/x.png)' } }, 'accents.violet.accent', /^It points at something outside this instance, which a theme can’t do/),
      await refusedAt({ violet: {} }, 'accents.violet', /A shade names at least one of accent, accent-dark, accent-soft, accent-ink, on-accent or wordmark/),
      await refusedAt({}, 'accents', /Accents names at least one of the nine accents/)])
  check('…shades in a file that says 5: refused, by the number they need', true, (await failed({ ...shaded, slandrTheme: 5, accents: { violet: { accent: '200 180 250' } } })).some((l) => l.includes('Shades of readers’ accents need "slandrTheme": 6 (accents)')))
  check('…a shade for a token the theme sets itself: refused, named', true, (await failed({ ...shaded, tokens: { ...shaded.tokens, accent: '120 200 255' }, accents: { violet: { accent: '200 180 250' } } }))[0]?.includes('The theme sets accent itself, so a reader’s violet never shows there: take it out of the shade, or out of the tokens (accents.violet.accent)'))
  const padded = strToU8(JSON.stringify({ ...shaded, accents: { violet: { accent: '200 180 250' } } }, null, 2).replace('{', '{' + ' '.repeat(16 * 1024)))
  check('…a file past 16 KB is still too big, shades or not', [400, true], await bad(padded))
  const reads = await said({ ...shaded, accents: { violet: { accent: '200 180 250' } } })
  check('a shade that reads installs: format 6, its shades listed among the values', [true, true, true],
    [reads.length > 0 && reads.every((c) => c.ok), reads.some((c) => /^Format 6, which this version of Slandr understands/.test(c.text)), reads.some((c) => c.text === 'Shades of readers’ accents: values only')])
  // ------------------------------------------------------------ 0.9.14: the Admin's order
  // Upgrading: migration 0099 numbers the themes already installed by when they were installed. Run on a stand-in table
  // (a temporary one of the same name hides the real one inside the transaction, and goes with the rollback).
  const migration = readFileSync(path.join(REPO, 'apps/server/src/db/migrations/0099_theme_position.sql'), 'utf8').split('--> statement-breakpoint')
  await query('begin')
  try {
    await query(`create temp table instance_themes (id uuid primary key, created_at timestamptz not null)`)
    await query(`insert into instance_themes values ('00000000-0000-4000-8000-000000000003', now()), ('00000000-0000-4000-8000-000000000001', now() - interval '2 days'), ('00000000-0000-4000-8000-000000000002', now() - interval '1 day')`)
    for (const statement of migration) await query(statement)
    check('upgrading numbers the installed themes by when they were installed, from 0', [['…01', 0], ['…02', 1], ['…03', 2]],
      (await query(`select id, position from instance_themes order by created_at`)).map((r) => [`…${r.id.slice(-2)}`, r.position]))
  } finally {
    await query('rollback')
  }
  const listed = async (who = A) => (await http(who.cookie, 'GET', '/api/instance/themes')).json.themes.map((t) => t.id)
  const order0 = await listed()
  // The four of ours still installed (the first was removed above), in the order they were installed
  const ours = order0.filter((id) => installed.includes(id))
  check('a new one goes last, each after the one before', installed.filter((id) => ours.includes(id)), order0.slice(-4))
  // Ours first, last installed first, then the instance's own as they were; one of ours is off and keeps its place
  const mine = [...ours].reverse()
  const wanted = [...mine, ...order0.filter((id) => !ours.includes(id))]
  await http(A.cookie, 'PATCH', `/api/instance/themes/${mine[1]}`, { enabled: false })
  const watcher = await connect(U)
  let told = 0
  watcher.on('themes:changed', () => { told += 1 })
  const audits = async () => (await query(`select details from audit_log where actor_id = $1 and action = 'instance.theme.order' order by created_at`, [A.id])).map((r) => r.details)
  check('reordering takes Manage access', [403, 403], [(await http(U.cookie, 'PUT', '/api/instance/themes/order', { ids: wanted })).status, (await http(U.cookie, 'GET', '/api/instance/themes')).status])
  const shuffle = await http(A.cookie, 'PUT', '/api/instance/themes/order', { ids: wanted })
  await sleep(300)
  check('the Admin reorders them: saved, in the Admin’s list (the one that’s off too)', [200, wanted], [shuffle.status, await listed()])
  check('…everyone’s list follows the order, without the one that’s off', wanted.filter((id) => id !== mine[1]), (await http(U.cookie, 'GET', '/api/themes')).json.themes.map((t) => t.id))
  check('…everyone connected is told, once', 1, told)
  const names = new Map((await query(`select id::text, name from instance_themes`)).map((r) => [r.id, r.name]))
  check('…written to the audit log once, with the order', [wanted.map((id) => names.get(id))], (await audits()).map((d) => d.names))
  const same = await http(A.cookie, 'PUT', '/api/instance/themes/order', { ids: wanted })
  await sleep(300)
  check('the same order again changes nothing: no second entry, nobody told', [200, 1, 1], [same.status, (await audits()).length, told])
  const refused = async (ids) => (await http(A.cookie, 'PUT', '/api/instance/themes/order', { ids })).status
  check('an order missing a theme, with one twice, with one more, with a stranger’s id, or not ids, is refused', [400, 400, 400, 400, 400, 400],
    [await refused(wanted.slice(1)), await refused([...wanted.slice(1), wanted[1]]), await refused([...wanted, '00000000-0000-4000-8000-000000000009']),
      await refused([...wanted.slice(1), '00000000-0000-4000-8000-000000000009']), await refused(['x', ...wanted.slice(1)]), (await http(A.cookie, 'PUT', '/api/instance/themes/order', {})).status])
  check('…and nothing moved', wanted, await listed())
  await http(A.cookie, 'PATCH', `/api/instance/themes/${mine[1]}`, { enabled: true })
  watcher.close()
  check('the audit log has the install and the removal', ['instance.theme.install', 'instance.theme.remove'],
    await query(`select action from audit_log where actor_id = $1 and action like 'instance.theme.%' and details->>'name' = $2 order by created_at`, [A.id, theme.name]).then((r) => r.map((x) => x.action)))

  // ------------------------------------------------------------ the limit (0.9.16)
  // Installing a whole set ran into the shared upload limit after ten themes (a check and an install each). A second
  // API, with RATE_LIMITS on, beside the development one (which runs with them off), on the same database and Redis.
  const PORT = 3991, LIMITED = `http://localhost:${PORT}`
  const api = spawn(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['src/app.ts'], { cwd: path.join(REPO, 'apps/server'), env: { ...process.env, NODE_ENV: envVar('NODE_ENV') ?? 'test', PORT: String(PORT), RATE_LIMITS: 'on' }, stdio: ['ignore', 'ignore', 'pipe'] })
  let started = false, apiErr = ''
  api.stderr.on('data', (d) => { apiErr += d })
  for (let i = 0; i < 120 && !started; i++) { await sleep(500); started = await fetch(`${LIMITED}/api/instance`).then((r) => r.ok).catch(() => false) }
  const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
  const redis = new Redis(envVar('REDIS_URL'))
  const limitKey = `limit:themeInstall:${A.id}`
  try {
    // Where a second API can't run from this checkout (CI's API is a container, the checkout only the tests' side), the
    // limit's checks are skipped with the reason instead of failing; the local runs cover them.
    if (!started) console.log(`  SKIP  the theme-install limit (a second API with the limits on couldn't start from this checkout: ${(apiErr.trim().split('\n').filter(Boolean).pop() ?? 'no output').slice(0, 160)})`)
    else {
    await redis.del(limitKey, `limit:upload:${A.id}`)
    const sendThere = async (bytes, only) => {
      const form = new FormData()
      form.append('file', new Blob([bytes]), 'theme.slandrtheme')
      const res = await fetch(`${LIMITED}/api/instance/themes${only ? '?check=1' : ''}`, { method: 'POST', body: form, headers: { cookie: A.cookie, origin: ORIGIN } })
      return { status: res.status, retry: res.headers.get('retry-after'), json: await res.json().catch(() => null) }
    }
    // Twenty themes in a row, each checked and then installed: 40 sends. Checks alone here, so nothing is installed.
    const answers = []
    // (each check re-encodes the font since 0.9.18, so the forty take some seconds: the window's start is when they began)
    const began = Date.now()
    for (let i = 0; i < 40; i++) answers.push((await sendThere(pack(), true)).status)
    check('twenty themes, each checked and installed (40 sends), fit in the limit', 40, answers.filter((s) => s === 200).length)
    check('…and they don’t use the upload limit others share (avatars, emoji)', 0, Number(await redis.get(`limit:upload:${A.id}`) ?? 0))
    const over = await sendThere(pack(), true)
    // The message names the wait the Retry-After gives, in minutes rounded up: ten here, nine on a machine (CI's) where
    // the forty sends took more than a minute
    const minutes = Math.ceil(Number(over.retry) / 60)
    check('the 41st in ten minutes waits: 429, with a message and no checks', [429, `That was a lot at once. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`, undefined],
      [over.status, over.json?.message, over.json?.checks])
    check('…its Retry-After is the time left in the window, at most ten minutes', true, Number(over.retry) > 590 - (Date.now() - began) / 1000 && Number(over.retry) <= 600)
    await redis.expire(limitKey, 125)
    const later = await sendThere(pack(), true)
    check('later in the window, Retry-After says what is left, and the message when', [429, true, 'That was a lot at once. Try again in 3 minutes.'], [later.status, Number(later.retry) <= 125 && Number(later.retry) > 115, later.json?.message])
    await redis.expire(limitKey, 20)
    const nearly = await sendThere(pack(), true)
    check('…and under a minute, a moment', [429, 'That was a lot at once. Wait a moment and try again.'], [nearly.status, nearly.json?.message])
    }
  } finally {
    await redis.del(limitKey, `limit:upload:${A.id}`).catch(() => {})
    redis.disconnect()
    api.kill('SIGTERM')
    await new Promise((r) => { api.once('exit', r); setTimeout(r, 5000) })
  }
} finally {
  for (const id of installed) await query(`delete from instance_themes where id = $1`, [id]).catch(() => {})
  for (const [i, id] of before.entries()) await query(`update instance_themes set position = $2 where id = $1`, [id, i]).catch(() => {})
  for (const u of users) await setRank(u.id, 'user').catch(() => {})
  for (const u of users) await deleteAccount(u)
  await finish()
}
