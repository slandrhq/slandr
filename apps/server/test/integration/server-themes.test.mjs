// 0.9.18, part ten: a server's own theme. A server wears one of the
// instance's themes (Light, Dark, Midnight, or an Admin's install) or a
// package uploaded for it alone; its members see it inside the server and
// can keep their own (Use servers' themes, Use my theme here). Who may set
// it (Manage server), uploads checked and refused at a server's limits, the
// Admins' switch and removal, the lock, storage, and the setting per person.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, connect, sleep, joinByInvite, deflatedZeros, zipByHand, watchHealth, BASE, ORIGIN, REPO } from './helpers.mjs'

const P = 'it-srvtheme'
await cleanupLeftovers(P)
const users = []
const installs = []
const MANAGE_SERVER = 1n << 12n
const font = new Uint8Array(readFileSync(path.join(REPO, 'apps/client/public/fonts/newsreader-latin.woff2')))
const arcade = JSON.parse(readFileSync(path.join(REPO, 'apps/server/test/integration/fixtures/themes/arcade.slandr-theme.json'), 'utf8'))
// A theme of the server's own: Arcade's values under another name, with a font of its own
const pitNeon = { ...arcade, name: `Pit Neon ${Date.now()}`, author: 'Theo', slandrTheme: 5, fonts: [{ family: 'Pit Display', file: 'fonts/pit.woff2', weight: 400 }], tokens: { ...arcade.tokens, 'font-display': "'Pit Display', monospace" } }
const pack = (t, files = { 'fonts/pit.woff2': font }) => zipSync({ 'theme.json': strToU8(JSON.stringify(t)), ...files })
const sendTo = async (url, user, bytes, name = 'pit-neon.zip') => {
  const form = new FormData()
  form.append('file', new Blob([bytes]), name)
  const res = await fetch(`${BASE}${url}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
/** Wait for a job to stop working. */
async function settled(cookie, url, key, ms = 30_000) {
  const until = Date.now() + ms
  for (;;) {
    const job = (await http(cookie, 'GET', url)).json[key]
    if (!job || job.status !== 'working' || Date.now() > until) return job
    await sleep(300)
  }
}
const lines = (r) => (r.json?.checks ?? []).filter((c) => !c.ok).map((c) => c.text).join(' | ')

try {
  const A = await signUp(P, 'a', 'Ada Admin')
  const O = await signUp(P, 'o', 'Theo Master')
  const M = await signUp(P, 'm', 'Mira Manager', { host: false })
  const U = await signUp(P, 'u', 'Kofi Member', { host: false })
  const X = await signUp(P, 'x', 'Xan Outsider', { host: false })
  users.push(A, O, M, U, X)
  await setRank(A.id, 'admin')
  const S = (await http(O.cookie, 'POST', '/api/servers', { name: 'Pixel Pit' })).json.server.id
  await joinByInvite(O, S, M, U)
  const managers = (await http(O.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Managers', permissions: MANAGE_SERVER.toString() })).json.role
  await http(O.cookie, 'PUT', `/api/servers/${S}/roles/${managers.id}/members/${M.id}`)
  const settings = (who = M) => http(who.cookie, 'GET', `/api/servers/${S}/theme`)
  const wear = (body, who = M) => http(who.cookie, 'PUT', `/api/servers/${S}/theme`, body)
  const mine = async (who = U) => (await http(who.cookie, 'GET', '/api/users/me/server-themes')).json
  const upload = (bytes, { who = M, replace, name } = {}) => sendTo(`/api/servers/${S}/themes${replace ? `?replace=${replace}` : ''}`, who, bytes, name)

  // ------------------------------------------------------------ the instance's themes, one installed, one from before the checks
  const put = await sendTo('/api/instance/themes', A, new Uint8Array(readFileSync(path.join(REPO, 'apps/server/test/integration/fixtures/themes/arcade.zip'))), 'arcade.zip')
  check('an Admin installs Arcade', 201, put.status)
  const arcadeId = put.json.theme.id
  installs.push(arcadeId)
  // An install from before 0.9.13's contrast checks, which fails them now (pale ink on Light's paper)
  const [glow] = await query(`insert into instance_themes (name, theme, bytes, position) values ($1, $2, 400, 999) returning id`, [`Glowstick ${Date.now()}`, JSON.stringify({ slandrTheme: 2, name: 'Glowstick', base: 'light', tokens: { ink: '190 190 190' } })])
  installs.push(glow.id)

  // ------------------------------------------------------------ who may
  check('the Theme page takes Manage server: a member without it is refused', 403, (await settings(U)).status)
  check('…someone outside the server isn’t told it exists', 404, (await settings(X)).status)
  const first = await settings()
  check('…a manager sees it: each member’s own to start, uploads on, 1 MB, three of its own', [200, null, null, true, 1048576, 3, 3], [first.status, first.json.wears, first.json.worn, first.json.uploadsAllowed, first.json.maxBytes, first.json.maxUploads, first.json.members])
  check('…with the instance’s installs, the one failing a contrast check saying why', [true, 0, true], [first.json.instance.some((t) => t.ref === `instance:${arcadeId}`), first.json.instance.find((t) => t.ref === `instance:${arcadeId}`)?.fails.length, first.json.instance.find((t) => t.ref === `instance:${glow.id}`)?.fails.length > 0])
  // bit: server MANAGE_SERVER refused
  check('setting it takes Manage server too', [403, 404], [(await wear({ wears: 'dark' }, U)).status, (await wear({ wears: 'dark' }, X)).status])

  // ------------------------------------------------------------ wearing a theme, and members told
  const sock = await connect(U)
  const heard = []
  sock.on('server:theme', (e) => heard.push(e))
  const dark = await wear({ wears: 'dark' })
  // bit: server MANAGE_SERVER granted
  check('a manager puts Dark on it', [200, 'dark', 'Dark', 'built-in'], [dark.status, dark.json.wears, dark.json.worn?.name, dark.json.worn?.kind])
  await sleep(300)
  check('…its members are told, with no details', [1, S], [heard.length, heard[0]?.serverId])
  const seen = await mine()
  check('…and each member is given what it wears', ['dark', null, null], [seen.servers[S]?.wears?.ref, seen.servers[S]?.wears?.file, seen.servers[S]?.own])
  const onArcade = await wear({ wears: `instance:${arcadeId}`, partner: 'light' })
  check('Arcade, with Light for members on a light theme', [200, `instance:${arcadeId}`, 'light'], [onArcade.status, onArcade.json.wears, onArcade.json.partner])
  const given = (await mine()).servers[S]
  check('…members are given Arcade’s file, its fonts’ package, and the partner', [arcadeId, 'midnight', 'light', 0], [given.wears?.file?.package, given.wears?.base, given.partner?.ref, given.wears?.fails.length])
  check('a partner is of the other kind', 400, (await wear({ wears: `instance:${arcadeId}`, partner: 'midnight' })).status)
  const failing = await wear({ wears: `instance:${glow.id}` })
  check('a theme that fails a contrast check can’t be chosen', [400, true], [failing.status, /can’t be chosen: it fails/.test(failing.json?.message ?? '')])
  check('…nor one that isn’t there, nor something that isn’t a theme', [400, 400, 400], [(await wear({ wears: 'instance:00000000-0000-4000-8000-000000000000' })).status, (await wear({ wears: 'neon' })).status, (await wear({ wears: 'dark', extra: 1 })).status])
  check('…and a server’s upload is only its own: another server’s isn’t found', 400, (await wear({ wears: 'server:00000000-0000-4000-8000-000000000000' })).status)
  check('it’s in the server’s audit trail', true, (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'server.theme'`, [S]))[0].n >= 2)

  // ------------------------------------------------------------ keeping your own
  check('Use servers’ themes is on to start, on the account', true, (await http(U.cookie, 'GET', '/api/auth/get-session')).json?.user?.useServerThemes)
  const sock2 = await connect(U)
  const told = []
  sock2.on('server-themes:mine', () => told.push(1))
  const own = await http(U.cookie, 'PUT', `/api/servers/${S}/own-theme`, { on: true })
  check('Use my theme here: kept on their account, with when', [200, true], [own.status, !!own.json?.own])
  await sleep(300)
  check('…their other devices are told', true, told.length >= 1)
  check('…and asked again, it says so', own.json.own, (await mine()).servers[S]?.own)
  check('…it’s theirs alone: the manager’s look at the server doesn’t change', null, (await mine(M)).servers[S]?.own)
  check('…only for a server they’re in', 404, (await http(X.cookie, 'PUT', `/api/servers/${S}/own-theme`, { on: true })).status)
  check('…off again', null, (await http(U.cookie, 'PUT', `/api/servers/${S}/own-theme`, { on: false })).json?.own)
  check('Use servers’ themes off: saved, and on the account', [200, false, false], await http(U.cookie, 'POST', '/api/auth/update-user', { useServerThemes: false }).then(async (r) => [r.status, (await http(U.cookie, 'GET', '/api/auth/get-session')).json?.user?.useServerThemes, (await mine()).useServerThemes]))
  await sleep(300)
  check('…their other devices told', true, told.length >= 3)
  check('…it isn’t in anyone’s public profile', false, 'useServerThemes' in ((await http(M.cookie, 'GET', `/api/users/${U.id}`)).json?.user ?? {}))
  check('…and a value that isn’t a switch is refused', 400, (await http(U.cookie, 'POST', '/api/auth/update-user', { useServerThemes: 'yes' })).status)
  await http(U.cookie, 'POST', '/api/auth/update-user', { useServerThemes: true })

  // ------------------------------------------------------------ uploads: checked, and refused at a server's limits
  const looked = await sendTo(`/api/servers/${S}/themes?check=1`, M, pack(pitNeon))
  check('a package is checked without being kept', [200, true, 0], [looked.status, looked.json?.ok, (await query(`select count(*)::int n from server_themes where server_id = $1`, [S]))[0].n])
  const newer = await upload(pack({ ...pitNeon, slandrTheme: 7 }))
  check('refused: a newer format, naming who can update Slandr', [400, true], [newer.status, /format 7, newer than this version of Slandr reads \(format 6 at the most\)\. .+’s Admins can update Slandr; until then, ask whoever made it for a format 6 package\./.test(lines(newer))])
  const big = new Uint8Array(700 * 1024); big.set([0x77, 0x4f, 0x46, 0x32])
  const bigFont = await upload(pack(pitNeon, { 'fonts/pit.woff2': big }))
  check('refused: a font too large, by its size', [400, true], [bigFont.status, /Its font “Pit Display” \(fonts\/pit\.woff2\) is 700 KB\. A font in a theme is at most 600 KB/.test(lines(bigFont))])
  const pale = await upload(pack({ ...pitNeon, tokens: { ...pitNeon.tokens, ink: '90 70 120' } }))
  check('refused: contrast, in the checks’ own words', [400, true], [pale.status, /Text is hard to read on the page \(contrast [\d.]+; 4\.5 is the least\)/.test(lines(pale))])
  // 0.10.0, format 6: a theme's own shade of a reader's accent is the theme's own color. The attack: moderators upload a
  // theme that leaves the accent to each member and shades every accent to the page's color, which would be wearable
  // with only a warning if a shade were measured as a reader's pick. Refused instead, as its own accent there would be.
  const ACCENT_NAMES = ['plum', 'violet', 'iris', 'ocean', 'pine', 'moss', 'ochre', 'amber', 'slate']
  const shady = (name, more = {}) => ({ slandrTheme: 6, name, base: 'dark', tokens: { paper: '22 24 30', ink: '236 238 242' }, accents: Object.fromEntries(ACCENT_NAMES.map((a) => [a, { accent: '22 24 30' }])), ...more })
  const asJson = (t) => strToU8(JSON.stringify(t))
  const keptBefore = (await query(`select count(*)::int n from server_themes where server_id = $1`, [S]))[0].n
  const hostile = [
    await upload(asJson(shady('Shady Open')), { name: 'shady.json' }),
    await upload(asJson(shady('Shady Ink', { tokens: { paper: '22 24 30', ink: '236 238 242', 'accent-ink': '209 188 255' } })), { name: 'shady.json' }),
    await upload(asJson(shady('Shady Fixed', { base: 'midnight', tokens: { paper: '22 24 30', ink: '236 238 242', accent: '255 140 185', 'accent-dark': '255 160 200', 'accent-soft': '54 29 48', 'accent-ink': '255 170 210', 'on-accent': '20 6 10', wordmark: '243 242 247' } })), { name: 'shady.json' }),
  ]
  check('refused: a theme shading every accent to its page, open, setting accent-ink only, or fixing all six (shades under Use my accent)', [[400, true], [400, true], [400, true]],
    hostile.map((r) => [r.status, /The keyboard’s focus ring is hard to see on the page \(the accent on paper: contrast 1\.00; 3 is the least\)\. That is the theme’s own shade of plum \(accents\.plum\), which readers who pick plum see\./.test(lines(r))]))
  const hostileMany = await Promise.all([1, 2, 3].map((n) => upload(asJson(shady(`Shady ${n}`)), { name: `shady-${n}.json` })))
  check('…three at once, the cap: all refused, nothing kept', [[400, 400, 400], keptBefore], [hostileMany.map((r) => r.status), (await query(`select count(*)::int n from server_themes where server_id = $1`, [S]))[0].n])
  // One already in the instance's list (as if installed before the check counted shades): it fails, so no server can wear it
  const [shadyRow] = await query(`insert into instance_themes (name, theme, bytes, position) values ('Shady Old', $1, 400, 997) returning id`, [JSON.stringify(shady('Shady Old'))])
  installs.push(shadyRow.id)
  const woreShady = await wear({ wears: `instance:${shadyRow.id}` })
  check('…and one in the instance’s list already can’t be worn by a server', [400, true], [woreShady.status, /can’t be chosen: it fails/.test(woreShady.json?.message ?? '')])
  // A shade that passes the ring but is short as a link over a wash warns, as the theme's own colors do
  const washedShade = { slandrTheme: 6, name: 'Washed', base: 'dark', tokens: { ink: '250 250 250', 'ink-soft': '250 250 250', muted: '250 250 250' }, backdrop: { layers: [{ type: 'radial', color: '255 255 255', strength: 30, at: [50, 50], size: 90 }], header: 0 }, accents: { violet: { accent: '190 168 240' } } }
  const warnedShade = await sendTo(`/api/servers/${S}/themes?check=1`, M, asJson(washedShade), 'washed.json')
  check('a shade short only over the backdrop warns, as the theme’s own color, naming its accent', [200, true, true], [warnedShade.status, warnedShade.json?.ok,
    (warnedShade.json?.checks ?? []).some((c) => c.warning && /^Text may be hard to read over this theme’s backdrop: its shade of violet falls to contrast \d\.\d\d/.test(c.text))])
  const four = await upload(pack({ ...pitNeon, fonts: ['a', 'b', 'c', 'd'].map((n) => ({ family: `F ${n}`, file: `fonts/${n}.woff2`, weight: 400 })) }, { 'fonts/a.woff2': font, 'fonts/b.woff2': font, 'fonts/c.woff2': font, 'fonts/d.woff2': font }))
  check('refused: more than three fonts', [400, true], [four.status, /It carries 4 fonts; a server’s theme carries 3 at the most\./.test(lines(four))])
  const huge = await upload(new Uint8Array(1024 * 1024 + 10))
  check('refused: over 1 MB', [400, true], [huge.status, /larger than a server’s theme can be \(1 MB\)/.test(lines(huge))])
  const reaching = await upload(strToU8(JSON.stringify({ ...pitNeon, fonts: undefined, tokens: { ...pitNeon.tokens, paper: 'url(https://example.com/x.png)' } })), { name: 'theme.json' })
  check('refused: anything pointing outside the instance', [400, true], [reaching.status, /outside this instance/.test(lines(reaching))])
  // A package of many tiny "fonts" that each unpack to 600 KB is refused before any is unpacked (the second reader's zip bomb)
  const zeros = new Uint8Array(600 * 1024)
  const many = { 'theme.json': strToU8(JSON.stringify({ ...pitNeon, fonts: undefined, tokens: { ...pitNeon.tokens, 'font-display': undefined } })) }
  for (let i = 0; i < 400; i++) many[`fonts/f${i}.woff2`] = [zeros, { level: 9 }]
  // Made before the clock starts: compressing 240 MB is this side's work, and slow on a busy runner
  const zipped = zipSync(many)
  const t0 = Date.now()
  const bomb = await upload(zipped)
  check('refused: a package holding hundreds of fonts, before unpacking them, and quickly', [400, true, true], [bomb.status, /carries 400 fonts; a server’s theme carries 3 at the most/.test(lines(bomb)), Date.now() - t0 < 3000])
  check('…and an Admin’s install the same way, at six', [400, true], await sendTo('/api/instance/themes', A, zipSync(many), 'many.zip').then((r) => [r.status, /carries 400 fonts; a theme carries 6 at the most/.test(lines(r))]))
  // A font that says it unpacks to 1 KB and would unpack to 5 MB is unpacked to 1 KB at the most (and isn't a font then)
  const liar = zipSync({ 'theme.json': strToU8(JSON.stringify(pitNeon)), 'fonts/pit.woff2': [new Uint8Array(5 * 1024 * 1024), { level: 9 }] })
  const lie = (bytes, name, size) => {
    const out = new Uint8Array(bytes), view = new DataView(out.buffer), enc = new TextEncoder().encode(name)
    for (let i = 0; i < out.length - 46; i++) {
      const sig = view.getUint32(i, true)
      const at = sig === 0x04034b50 ? [26, 30, 22] : sig === 0x02014b50 ? [28, 46, 24] : null
      if (!at) continue
      const len = view.getUint16(i + at[0], true)
      if (len === enc.length && enc.every((b, j) => out[i + at[1] + j] === b)) view.setUint32(i + at[2], size, true)
    }
    return out
  }
  const lied = await upload(lie(liar, 'fonts/pit.woff2', 1024))
  // (0.10.0 F6, S70: it's stopped the moment it passes the size it states, and the package is refused as damaged,
  // where fflate unpacked it all and kept the first 1 KB, which wasn't a font)
  check('refused: a font whose stated size is a lie is stopped there, and the package’s fonts are damaged', [400, true], [lied.status, /The package’s fonts can’t be opened\. It may be damaged\./.test(lines(lied))])
  const named = await upload(pack({ ...pitNeon, fonts: [{ family: 'Public Sans', file: 'fonts/pit.woff2', weight: 400 }], tokens: { ...pitNeon.tokens, 'font-display': "'Public Sans', sans-serif" } }))
  check('refused: a font named like one of Slandr’s own faces', [400, true], [named.status, /named “Public Sans”, one of Slandr’s own faces/.test(lines(named))])
  check('refused: a font named as a kind of font', true, /a name the browser keeps for a kind of font/.test(lines(await upload(pack({ ...pitNeon, fonts: [{ family: 'monospace', file: 'fonts/pit.woff2', weight: 400 }] })))))
  // Every font is decoded and encoded again before it's kept: one with a WOFF2 header over garbage, or cut short, doesn't survive
  const garbage = new Uint8Array(font.length); garbage.set(font.subarray(0, 48)); garbage.fill(7, 48)
  const junk = await upload(pack(pitNeon, { 'fonts/pit.woff2': garbage }))
  check('refused: a WOFF2 header over garbage isn’t a usable font', [400, true], [junk.status, /Its font “Pit Display” \(fonts\/pit\.woff2\) isn’t a usable WOFF2 font/.test(lines(junk))])
  const cut = await upload(pack(pitNeon, { 'fonts/pit.woff2': font.subarray(0, Math.floor(font.length / 2)) }))
  check('refused: a font cut short', [400, true], [cut.status, /isn’t a usable WOFF2 font/.test(lines(cut))])
  const claims = new Uint8Array(font); new DataView(claims.buffer).setUint32(16, 512 * 1024 * 1024)
  check('refused: a font whose header says it decodes to 512 MB, before it’s decoded', true, /isn’t a usable WOFF2 font/.test(lines(await upload(pack(pitNeon, { 'fonts/pit.woff2': claims })))))
  // One account's fonts are checked one upload at a time: a second at once is told to come back, with Retry-After
  const both = await Promise.all([1, 2].map(async () => {
    const form = new FormData()
    form.append('file', new Blob([pack(pitNeon)]), 'pit-neon.zip')
    const res = await fetch(`${BASE}/api/servers/${S}/themes?check=1`, { method: 'POST', body: form, headers: { cookie: M.cookie, origin: ORIGIN } })
    return [res.status, res.headers.get('retry-after'), (await res.json().catch(() => null))?.message ?? null]
  }))
  check('two uploads at once from one account: one is checked, the other answered busy (503, Retry-After 60)', [[200, null, null], [503, '60', 'Slandr is busy checking fonts; try again in a minute.']], [both.find((b) => b[0] === 200)?.slice(0, 1).concat([null, null]) ?? null, both.find((b) => b[0] === 503) ?? null])
  check('…nothing is kept from a refused package', 0, (await query(`select count(*)::int n from server_themes where server_id = $1`, [S]))[0].n)
  check('uploading takes Manage server', 403, (await upload(pack(pitNeon), { who: U })).status)

  const up = await upload(pack(pitNeon))
  check('a package that passes is kept for this server', [201, true, 1], [up.status, !!up.json?.uploaded, up.json?.uploads?.length])
  const pitId = up.json.uploaded
  const fontRes = await fetch(`${BASE}/api/themes/${pitId}/fonts/pit.woff2`)
  const served = new Uint8Array(await fontRes.arrayBuffer())
  check('…its font, decoded and encoded again, is served like an install’s', [200, 'font/woff2', 'wOF2', true], [fontRes.status, fontRes.headers.get('content-type'), String.fromCharCode(...served.subarray(0, 4)), Math.abs(served.length - font.length) < font.length * 0.1])
  check('…and the checks say the fonts were re-encoded', true, up.json.checks.some((c) => /font inside the package, \d+ KB, decoded and encoded again/.test(c.text)))
  check('…it’s listed with its file, size and who uploaded it', ['pit-neon.zip', 'Mira Manager', 1, 5], [up.json.uploads[0].fileName, up.json.uploads[0].uploadedBy?.name, up.json.uploads[0].fonts, up.json.uploads[0].format])
  check('…never offered elsewhere: not in the instance’s list, nor wearable as an install', [false, 404], [(await http(U.cookie, 'GET', '/api/themes')).json.themes.some((t) => t.id === pitId), (await http(U.cookie, 'PUT', '/api/users/me/instance-theme', { id: pitId })).status])
  const wornOwn = await wear({ wears: `server:${pitId}` })
  check('the server wears it', [200, 'server', pitId], [wornOwn.status, wornOwn.json.worn?.kind, (await mine()).servers[S]?.wears?.file?.package])
  const storage = await query(`select coalesce(sum(bytes), 0)::int b from server_themes where server_id = $1`, [S])
  check('it counts in Storage, under Themes', true, storage[0].b > font.length)
  const usage = await http(A.cookie, 'GET', '/api/instance/storage')
  if (usage.status === 200) check('…which Instance admin → Storage reads', true, (usage.json.rows.find((r) => r.key === 'themes')?.bytes ?? 0) >= storage[0].b)

  // Text over a strong backdrop (0.10.0, K8 T1): a warning only. The second upload is Pit Neon under a pale wash its
  // inks and links fall short on: kept (201), worn, and the server's members get it
  const washed = { ...pitNeon, name: 'Second', backdrop: { layers: [{ type: 'linear', color: '230 230 255', strength: 70 }], paper: 60, sidebar: 100, panel: 100 } }
  const two = await upload(pack(washed))
  const washWarnings = (two.json?.checks ?? []).filter((c) => c.warning).map((c) => c.text)
  check('a server theme whose backdrop text falls short over is kept, warned, and refused nothing', [201, true, true, 0],
    [two.status, washWarnings.some((w) => /^Text may be hard to read over this theme’s backdrop: (ink|ink-soft|muted) text falls to contrast \d\.\d\d where its layers are strongest \(4\.5 is the least\)\. Lower their strength, or move the text colors further from them\.$/.test(w)),
      washWarnings.some((w) => /^With (every built-in accent|the [a-z, ]+ accents?), links are hard to read over this theme’s backdrop \(\w+: contrast \d\.\d\d; 4\.5 is the least\)\./.test(w)), (two.json?.checks ?? []).filter((c) => !c.ok).length])
  const woreWash = await wear({ wears: `server:${two.json?.uploaded}` })
  check('…the server wears it, and its members are given it', [200, 'server', two.json?.uploaded], [woreWash.status, woreWash.json.worn?.kind, (await mine()).servers[S]?.wears?.file?.package])
  check('…and back to the first', 200, (await wear({ wears: `server:${pitId}` })).status)
  // Three at most; a replacement keeps what wore it
  const third = await upload(pack({ ...pitNeon, name: 'Third' }))
  check('a server keeps three of its own', [201, 201, 409], [two.status, third.status, (await upload(pack({ ...pitNeon, name: 'Fourth' }))).status])
  check('…and a check counts against it as an upload does', 409, (await sendTo(`/api/servers/${S}/themes?check=1`, M, pack({ ...pitNeon, name: 'Fifth' }))).status)
  const replaced = await upload(pack({ ...pitNeon, name: 'Pit Neon 2' }), { replace: pitId })
  const newId = replaced.json?.uploaded
  check('Replace…: the new one is worn where the old one was, and the old one’s font goes', [201, `server:${newId}`, 404, 3], [replaced.status, replaced.json?.wears, (await fetch(`${BASE}/api/themes/${pitId}/fonts/pit.woff2`)).status, replaced.json?.uploads?.length])
  const removedOwn = await http(M.cookie, 'DELETE', `/api/servers/${S}/themes/${third.json.uploaded}`)
  check('removing one it doesn’t wear leaves what it wears', [200, `server:${newId}`], [removedOwn.status, removedOwn.json?.wears])

  // ------------------------------------------------------------ the Admins: the switch, the list, removal with a reason
  const list = await http(A.cookie, 'GET', '/api/instance/themes')
  const row = list.json.serverThemes.find((t) => t.id === newId)
  check('Instance admin → Themes lists servers’ uploads, with the server and whether it’s worn', [true, 'Pixel Pit', true, 3], [list.json.serverUploads, row?.server.name, row?.worn, row?.members])
  check('…and says which servers wear an install', true, list.json.themes.find((t) => t.id === arcadeId)?.servers !== undefined)
  check('the switch takes managing the instance', 403, (await http(O.cookie, 'PUT', '/api/instance/themes/server-uploads', { on: false })).status)
  check('Servers may upload their own: off', [200, false], await http(A.cookie, 'PUT', '/api/instance/themes/server-uploads', { on: false }).then((r) => [r.status, r.json?.serverUploads]))
  const offUp = await upload(pack({ ...pitNeon, name: 'Late' }))
  check('…no new upload, saying the Admins turned it off', [403, true], [offUp.status, /turned off themes uploaded by servers/.test(offUp.json?.message ?? '')])
  check('…nor a replacement', 403, (await upload(pack(pitNeon), { replace: newId })).status)
  check('…the one it wears stays worn', [false, `server:${newId}`], await settings().then((r) => [r.json.uploadsAllowed, r.json.wears]))
  await http(A.cookie, 'PUT', '/api/instance/themes/server-uploads', { on: true })
  heard.length = 0
  const removal = await http(A.cookie, 'DELETE', `/api/instance/server-themes/${newId}`, { reason: 'The flashing pink is too much for some people here.' })
  check('an Admin removes a server’s theme, with a reason', 204, removal.status)
  const after = (await settings()).json
  check('…it goes back to each member’s own, its moderators see why', [null, true, 'The flashing pink is too much for some people here.'], [after.wears, after.removed?.name?.startsWith('Pit Neon 2'), after.removed?.reason])
  await sleep(300)
  check('…members are told at once', true, heard.some((e) => e.serverId === S))
  check('…its font is deleted', 404, (await fetch(`${BASE}/api/themes/${newId}/fonts/pit.woff2`)).status)
  check('…and it’s audited on the instance and in the server', [1, 1], [(await query(`select count(*)::int n from audit_log where action = 'instance.server-theme.remove' and details->>'server' = 'Pixel Pit' and actor_id = $1`, [A.id]))[0].n, (await query(`select count(*)::int n from audit_log where action = 'server.theme.removed' and server_id = $1`, [S]))[0].n])
  check('…removing it takes managing the instance', 403, (await http(O.cookie, 'DELETE', `/api/instance/server-themes/${two.json.uploaded}`, {})).status)
  check('picking another clears the note', [200, null], await wear({ wears: 'midnight' }).then((r) => [r.status, r.json.removed]))

  // ------------------------------------------------------------ an install turned off or removed takes servers off it
  await wear({ wears: `instance:${arcadeId}` })
  heard.length = 0
  await http(A.cookie, 'PATCH', `/api/instance/themes/${arcadeId}`, { enabled: false })
  await sleep(300)
  check('an install turned off: servers wearing it go back to each member’s own, and are told', [null, true], [(await settings()).json.wears, heard.some((e) => e.serverId === S)])
  await http(A.cookie, 'PATCH', `/api/instance/themes/${arcadeId}`, { enabled: true })

  // ------------------------------------------------------------ the lock
  const locked = await http(A.cookie, 'PUT', '/api/instance/locks', { serverId: S, key: 'theme', value: {}, reason: 'House look' })
  check('an Admin can lock a server’s theme', 200, locked.status)
  const refusedLock = await wear({ wears: 'light' }, O)
  check('…then not even its Master can change it, nor upload or remove one', [409, true, 409, 409], [refusedLock.status, /locked/i.test(refusedLock.json?.message ?? ''), (await upload(pack(pitNeon), { who: O })).status, (await http(O.cookie, 'DELETE', `/api/servers/${S}/themes/${two.json.uploaded}`)).status])
  check('…unlocked, it can', [200, 200], [(await http(A.cookie, 'DELETE', `/api/instance/locks/theme?serverId=${S}`)).status, (await wear({ wears: 'light' }, O)).status])

  // ------------------------------------------------------------ every one of Candr's packs can be a server's own, the three-font ones too
  const room = (await http(O.cookie, 'POST', '/api/servers', { name: 'Terminal Room' })).json.server.id
  const packs = []
  for (const name of ['greenbar', 'manpage', 'phosphor']) {
    const r = await sendTo(`/api/servers/${room}/themes`, O, new Uint8Array(readFileSync(path.join(REPO, `apps/server/test/integration/fixtures/themes/${name}.zip`))), `${name}.zip`)
    packs.push([r.status, r.json?.uploads?.find((u) => u.id === r.json.uploaded)?.fonts ?? lines(r)])
  }
  check('Greenbar, Manpage and Phosphor (three fonts each) upload as a server’s own, fonts re-encoded', [[201, 3], [201, 3], [201, 3]], packs)
  await http(O.cookie, 'DELETE', `/api/servers/${room}`)

  // ------------------------------------------------------------ public fields: nothing of a theme in a server's members' view
  const listed = (await http(U.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === S)
  check('a server as its members list it carries no theme fields', [false, false], ['theme' in listed, 'themePartner' in listed])

  // ------------------------------------------------------------ an archive carries its own themes, checked again on import
  check('it wears one of its own again', 200, (await wear({ wears: `server:${two.json.uploaded}`, partner: 'light' }, O)).status)
  const exportUrl = `/api/servers/${S}/export`
  await http(O.cookie, 'POST', exportUrl, { includeFiles: false })
  await settled(O.cookie, exportUrl, 'export')
  const zipBytes = new Uint8Array(await (await fetch(`${BASE}${exportUrl}/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer())
  const zip = unzipSync(zipBytes)
  const manifest = JSON.parse(strFromU8(zip['archive.json']))
  const inner = zip[`themes/${two.json.uploaded}.zip`] ? unzipSync(zip[`themes/${two.json.uploaded}.zip`]) : {}
  check('an export holds its own theme as a package, and what it wears', [`own:${two.json.uploaded}`, 'light', 1, true, true], [manifest.server.theme?.wears, manifest.server.theme?.partner, manifest.themes?.length, !!inner['theme.json'], !!inner['fonts/pit.woff2']])
  check('…the package names no package of this instance', undefined, JSON.parse(strFromU8(inner['theme.json'])).package)
  const form = new FormData()
  form.append('file', new Blob([zipBytes], { type: 'application/zip' }), 'archive.zip')
  const imported = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: A.cookie, origin: ORIGIN } })).json()
  // (importing is an Admin's, or whoever an Admin allows)
  await http(A.cookie, 'POST', `/api/server-imports/${imported.import.id}/start`, { confirm: true })
  const job = await settled(A.cookie, '/api/server-imports', 'import', 60_000)
  const [copy] = job?.serverId ? await query(`select s.theme, s.theme_partner, t.id, t.name from servers s join server_themes t on t.server_id = s.id where s.id = $1`, [job.serverId]) : []
  check('…imported, the theme is checked and kept again, and worn', [true, true, 'light'], [!!copy, copy?.theme === `server:${copy?.id}`, copy?.theme_partner])
  if (copy) check('…its font served from the new copy', 200, (await fetch(`${BASE}/api/themes/${copy.id}/fonts/pit.woff2`)).status)
  if (job?.serverId) await http(A.cookie, 'DELETE', `/api/servers/${job.serverId}`)

  // ------------------------------------------------------------ 0.10.0 F6 (S70): an archive whose own theme inflates to a gigabyte
  // (its theme.json says 16 KB): imported without it, as any theme that fails the checks, and the server answers throughout
  const bombed = zipSync({ ...zip, [`themes/${two.json.uploaded}.zip`]: new Uint8Array(zipByHand([{ name: 'theme.json', method: 8, size: 16 * 1024, data: await deflatedZeros(1000) }])) })
  const bombForm = new FormData()
  bombForm.append('file', new Blob([bombed], { type: 'application/zip' }), 'archive.zip')
  const bombImport = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: bombForm, headers: { cookie: A.cookie, origin: ORIGIN } })).json()
  const health = watchHealth()
  await http(A.cookie, 'POST', `/api/server-imports/${bombImport.import?.id}/start`, { confirm: true })
  const bombJob = await settled(A.cookie, '/api/server-imports', 'import', 60_000)
  const longest = await health.stop()
  check('…an archive whose theme inflates to a gigabyte imports without it, saying so', ['ready', true, 0],
    [bombJob?.status, (bombJob?.report?.skipped ?? []).some((s) => s.what === 'A theme of its own'), bombJob?.serverId ? (await query(`select count(*)::int n from server_themes where server_id = $1`, [bombJob.serverId]))[0].n : -1])
  check('…and /health answered within half a second all the while (fflate held it about 2 s)', true, longest < 500 || longest)
  if (bombJob?.serverId) await http(A.cookie, 'DELETE', `/api/servers/${bombJob.serverId}`)

  // ------------------------------------------------------------ a server going takes its uploads' fonts with it
  const keep = two.json.uploaded
  check('…its font is there until then', 200, (await fetch(`${BASE}/api/themes/${keep}/fonts/pit.woff2`)).status)
  sock.close(); sock2.close()
  await http(O.cookie, 'DELETE', `/api/servers/${S}`)
  check('a deleted server’s themes and fonts go with it', [0, 404], [(await query(`select count(*)::int n from server_themes where server_id = $1`, [S]))[0].n, (await fetch(`${BASE}/api/themes/${keep}/fonts/pit.woff2`)).status])
} finally {
  for (const id of installs) {
    const A = users[0]
    if (A) await http(A.cookie, 'DELETE', `/api/instance/themes/${id}`).catch(() => {})
    await query(`delete from instance_themes where id = $1`, [id]).catch(() => {})
  }
  await query(`update instance_settings set server_theme_uploads = true where id = 1`).catch(() => {})
  for (const u of users) {
    const servers = (await http(u.cookie, 'GET', '/api/servers')).json?.servers ?? []
    for (const s of servers) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
// After the finally, not in it: an error in the suite (a fixture that isn't there, say) crashes it, where
// finish() there exited 0 over it, reading "0 passed, 0 failed" (CI, 0.9.18)
await finish()
