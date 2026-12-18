// 0.8.0: the Theming Interface. A theme file is values for the design
// tokens on a built-in theme, kept on the account (PUT/DELETE
// /api/users/me/theme) and checked against the documented set: nothing but
// colors as "R G B" and font-family lists gets through.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http } from './helpers.mjs'

const P = 'it-themes'
await cleanupLeftovers(P)
const users = []
const good = { slandrTheme: 1, name: 'Forest', base: 'dark', author: 'Ava', tokens: { paper: '20 28 22', sidebar: '16 22 18', accent: '90 160 120', 'font-sans': "'Atkinson Hyperlegible', system-ui, sans-serif" } }

try {
  const A = await signUp(P, 'a', 'Ava Themer')
  users.push(A)
  const me = async () => (await http(A.cookie, 'GET', '/api/auth/me')).json.user

  check('no theme file to start with, on System', [undefined, undefined], [(await me()).customTheme ?? undefined, (await me()).theme ?? undefined])
  const put = await http(A.cookie, 'PUT', '/api/users/me/theme', good)
  check('a theme file is accepted and put on', [200, 'Forest'], [put.status, put.json?.theme?.name])
  const after = await me()
  const stored = JSON.parse(after.customTheme)
  check('…kept on the account as the theme in use', ['custom', 'Forest', 'Ava', good.tokens], [after.theme, stored.name, stored.author, stored.tokens])

  // ------------------------------------------------------------ what's refused
  const refused = async (file, why) => check(why, 400, (await http(A.cookie, 'PUT', '/api/users/me/theme', file)).status)
  await refused({ ...good, tokens: { ...good.tokens, 'font-size': '18px' } }, 'a token outside the documented set')
  await refused({ ...good, tokens: { paper: '#141c16' } }, 'a color that isn\'t "R G B"')
  await refused({ ...good, tokens: { paper: '20 28 300' } }, 'a channel over 255')
  await refused({ ...good, tokens: { 'font-sans': "url('https://evil.example/f.woff')" } }, 'a font with a URL')
  await refused({ ...good, tokens: { 'font-sans': 'Inter; background: red' } }, 'a font smuggling a rule')
  await refused({ ...good, tokens: {} }, 'no tokens at all')
  await refused({ ...good, base: 'solarized' }, 'an unknown base')
  await refused({ ...good, slandrTheme: 7 }, 'a format from the future')
  await refused({ ...good, css: '.x{}' }, 'anything beyond the shape')
  await refused({ ...good, name: 'x'.repeat(65) }, 'a long name')
  await refused({ ...good, tokens: { ...good.tokens, 'font-display': 'A'.repeat(9000) } }, 'a file too big')
  check('…and the theme in use is still the good one', 'Forest', JSON.parse((await me()).customTheme).name)

  // ------------------------------------------------------------ switching and removing
  check('picking Dark keeps the file for later', 200, (await http(A.cookie, 'POST', '/api/auth/update-user', { theme: 'dark' })).status)
  check('…', ['dark', 'Forest'], [(await me()).theme, JSON.parse((await me()).customTheme).name])
  check('back to Custom', 200, (await http(A.cookie, 'POST', '/api/auth/update-user', { theme: 'custom' })).status)

  // ------------------------------------------------------------ format 2 (0.9.2): corners, a backdrop, a glow, display type
  const two = { slandrTheme: 2, name: 'Arcade', base: 'midnight', tokens: { accent: '182 255 60', 'on-accent': '7 11 26' },
    corners: { control: 3, card: 4, pill: 3, avatar: 12 },
    backdrop: { layers: [{ type: 'grid', color: '80 200 255', strength: 14, size: 20 }, { type: 'radial', color: '182 255 60', strength: 20, at: [50, 0], size: 60 }], sidebar: 80 },
    glow: { color: '182 255 60', strength: 60 }, display: { case: 'upper', tracking: 10, weight: 700, size: 95 } }
  const put2 = await http(A.cookie, 'PUT', '/api/users/me/theme', two)
  check('a format 2 theme is accepted, its defaults filled in', [200, 3, 85, 60], [put2.status, put2.json?.theme?.corners?.control, put2.json?.theme?.backdrop?.panel, put2.json?.theme?.backdrop?.layers[1]?.size])
  check('format 2 can be corners alone, with no tokens', 200, (await http(A.cookie, 'PUT', '/api/users/me/theme', { slandrTheme: 2, name: 'Square', base: 'light', corners: { control: 0, pill: 0 } })).status)
  await refused({ ...two, slandrTheme: 1 }, 'format 2 fields in a file that says format 1')
  await refused({ ...two, corners: { control: 400 } }, 'a corner larger than the format allows')
  await refused({ ...two, corners: { control: '3px; background: url(x)' } }, 'a corner that isn\'t a number')
  await refused({ ...two, backdrop: { layers: [{ type: 'image', url: 'https://evil.example/x.png' }] } }, 'a backdrop layer that is an image')
  await refused({ ...two, backdrop: { layers: [{ type: 'linear', color: 'red; } body { display: none', strength: 50 }] } }, 'a backdrop color smuggling a rule')
  await refused({ ...two, backdrop: { layers: Array(4).fill({ type: 'grid', color: '1 2 3', strength: 5 }) } }, 'more than three backdrop layers')
  await refused({ ...two, backdrop: { ...two.backdrop, sidebar: 10 } }, 'a channel list too see-through to read')
  await refused({ ...two, glow: { color: '1 2 3', strength: 500 } }, 'a glow stronger than the format allows')
  await refused({ ...two, display: { case: 'expression(alert(1))' } }, 'a display case outside the list')
  check('headings can be set as small as half their size, and a light can sit past the window\'s edge (0.9.8)', 200, (await http(A.cookie, 'PUT', '/api/users/me/theme', { ...two, display: { size: 50 }, backdrop: { layers: [{ type: 'radial', color: '255 120 150', strength: 34, at: [51, 110], size: 60 }] } })).status)
  await refused({ ...two, display: { size: 40 } }, 'headings smaller than half their size')
  await refused({ ...two, backdrop: { layers: [{ type: 'radial', color: '1 2 3', strength: 5, at: [50, 200] }] } }, 'a light too far past the edge')
  // 0.9.8: a layer can move (a name and a loop's length, never keyframes), and the channel's header can cover the backdrop.
  const moving = { ...two, backdrop: { header: 100, layers: [{ type: 'radial', color: '255 120 150', strength: 50, at: [51, 104], size: 36, motion: { type: 'breathe' } }, { type: 'grid', color: '80 200 255', strength: 7, size: 32, motion: { type: 'scroll', speed: 40 } }] } }
  const put3 = await http(A.cookie, 'PUT', '/api/users/me/theme', moving)
  check('a backdrop that moves is accepted, a loop a minute long unless it says', [200, 'breathe', 60, 'scroll', 40, 100], [put3.status, put3.json?.theme?.backdrop?.layers[0]?.motion?.type, put3.json?.theme?.backdrop?.layers[0]?.motion?.speed, put3.json?.theme?.backdrop?.layers[1]?.motion?.type, put3.json?.theme?.backdrop?.layers[1]?.motion?.speed, put3.json?.theme?.backdrop?.header])
  check('a still backdrop says nothing about motion, and its header stays see-through', [undefined, 0], [put2.json?.theme?.backdrop?.layers[0]?.motion, put2.json?.theme?.backdrop?.header])
  const layer = (motion, type = 'radial') => ({ ...two, backdrop: { layers: [{ type, color: '1 2 3', strength: 5, motion }] } })
  await refused(layer({ type: 'scroll' }), 'a wash that scrolls (only a grid does)')
  await refused(layer({ type: 'drift', speed: 5 }), 'a loop quicker than 20 seconds')
  await refused(layer({ type: 'spin' }), 'a motion outside the list')
  await refused(layer({ type: 'drift', keyframes: '@keyframes x { to { opacity: 0 } }' }), 'keyframes of its own')
  await refused(layer('drift 1s infinite'), 'a motion that is a string of CSS')
  await refused({ ...two, backdrop: { ...two.backdrop, header: 150 } }, 'a header more than solid')
  const turned = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...two, backdrop: { layers: [{ type: 'grid', color: '60 220 255', strength: 7, size: 64, angle: 45, motion: { type: 'scroll', speed: 57 } }] } })
  check('a grid can be turned, and is upright unless it says', [200, 45, 0], [turned.status, turned.json?.theme?.backdrop?.layers[0]?.angle, put2.json?.theme?.backdrop?.layers[0]?.angle])
  await refused({ ...two, backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 5, angle: 120 }] } }, 'a grid turned past a quarter turn')
  await refused({ ...two, backdrop: { layers: [{ type: 'grid', color: '1 2 3', strength: 5, angle: 'rotate(45deg)' }] } }, 'an angle that is a string of CSS')
  await refused({ ...two, css: 'body{}' }, 'a field the format doesn\'t have')
  await refused({ ...two, fonts: [{ family: 'Pixel', file: '../../etc/passwd' }] }, 'a font file outside fonts/')
  await refused({ ...two, fonts: [{ family: 'Pixel', file: 'fonts/pixel.woff2", url("https://evil.example' }] }, 'a font file with an address in it')
  const later = await http(A.cookie, 'PUT', '/api/users/me/theme', { slandrTheme: 7, name: 'Later', base: 'dark', tokens: { paper: '1 1 1' } })
  check('a format this version doesn\'t know is refused, and told it is newer', [400, true], [later.status, /format 7, newer than this version of Slandr reads \(format 6 at the most\)/.test(later.json?.message ?? '')])
  // Format 3 (0.9.10): the number for what 0.9.8 added. A file that says 2 and uses it (above) still loads.
  const three = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...two, slandrTheme: 3, backdrop: { layers: [{ type: 'radial', color: '182 255 60', strength: 20, at: [50, -8], size: 60, motion: { type: 'breathe', speed: 30 } }], header: 100 } })
  check('a format 3 theme is accepted and kept as 3', [200, 3, 'breathe'], [three.status, three.json?.theme?.slandrTheme, three.json?.theme?.backdrop?.layers[0]?.motion?.type])
  // Format 4 (0.9.13): the number for what 0.9.13 added, the on-danger token. A file that sets it says 4.
  const ember = { slandrTheme: 4, name: 'Ember', base: 'dark', tokens: { danger: '240 104 96', 'on-danger': '20 6 10' } }
  const four = await http(A.cookie, 'PUT', '/api/users/me/theme', ember)
  check('a format 4 theme is accepted and kept as 4, with its on-danger', [200, 4, '20 6 10'], [four.status, four.json?.theme?.slandrTheme, four.json?.theme?.tokens?.['on-danger']])
  check('…and is what the account holds', [4, '20 6 10'], [JSON.parse((await me()).customTheme).slandrTheme, JSON.parse((await me()).customTheme).tokens['on-danger']])
  for (const older of [1, 2, 3]) {
    const res = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...ember, slandrTheme: older })
    check(`on-danger in a file that says ${older} is refused, and told which number it needs`, [400, 'The on-danger token needs "slandrTheme": 4'], [res.status, res.json?.message])
  }
  check('…and the theme in use is still the format 4 one', 'Ember', JSON.parse((await me()).customTheme).name)
  // Format 4 also carries depth (0.9.13): a midnight theme drawing its depth as a plain shadow
  const plain = { slandrTheme: 4, name: 'Plain night', base: 'midnight', tokens: { paper: '26 12 38', sidebar: '20 9 31' }, depth: 'shadow' }
  const plainPut = await http(A.cookie, 'PUT', '/api/users/me/theme', plain)
  check('a midnight theme with a depth is accepted as format 4, and the account holds it', [200, 'shadow', 4, 'shadow'], [plainPut.status, plainPut.json?.theme?.depth, JSON.parse((await me()).customTheme).slandrTheme, JSON.parse((await me()).customTheme).depth])
  const depth3 = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...plain, slandrTheme: 3 })
  check('…one that says 3 is refused, and told which number it needs', [400, 'Depth needs "slandrTheme": 4'], [depth3.status, depth3.json?.message])
  const depthDark = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...plain, base: 'dark' })
  check('…and one on a dark base is refused: it always draws a plain shadow', [400, 'Depth is for a midnight base: a light or dark one always draws a plain shadow'], [depthDark.status, depthDark.json?.message])
  await http(A.cookie, 'PUT', '/api/users/me/theme', ember)
  check('a file may say 4 and set nothing of format 4', [200, 4], await http(A.cookie, 'PUT', '/api/users/me/theme', { ...good, slandrTheme: 4 }).then((r) => [r.status, r.json?.theme?.slandrTheme]))
  check('everything a format 3 file could say, a format 4 file says too', 200, (await http(A.cookie, 'PUT', '/api/users/me/theme', { ...moving, slandrTheme: 4, tokens: { ...two.tokens, 'on-danger': '20 6 10' } })).status)
  // Format 5 (0.9.15): a texture of Slandr's own tiles, a lines layer, a layer for the chat window only, a grid's weight
  const ruled = { slandrTheme: 5, name: 'Ruled', base: 'light', tokens: { paper: '253 252 247', ink: '28 34 52' },
    backdrop: { layers: [{ type: 'lines', color: '120 170 230', strength: 18, size: 26, margin: { color: '224 90 90', strength: 18, at: 56 }, where: 'chat' }, { type: 'grid', color: '1 2 3', strength: 5, size: 80, weight: 1.5 }] },
    texture: { columns: [{ tile: 'tooth', strength: 35, soften: 0.8 }], home: [{ tile: 'tooth', blend: 'soft-light', strength: 60 }] } }
  const five = await http(A.cookie, 'PUT', '/api/users/me/theme', ruled)
  check('a format 5 theme is accepted and kept as 5: its texture, lines, chat-only layer and grid weight', [200, 5, 'tooth', 'soft-light', 'lines', 'chat', 1.5],
    [five.status, five.json?.theme?.slandrTheme, five.json?.theme?.texture?.columns?.[0]?.tile, five.json?.theme?.texture?.columns?.[0]?.blend, five.json?.theme?.backdrop?.layers[0]?.type, five.json?.theme?.backdrop?.layers[0]?.where, five.json?.theme?.backdrop?.layers[1]?.weight])
  check('…and is what the account holds', [5, 'tooth'], [JSON.parse((await me()).customTheme).slandrTheme, JSON.parse((await me()).customTheme).texture.columns[0].tile])
  const tex4 = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...ruled, slandrTheme: 4, backdrop: undefined })
  check('a texture in a file that says 4 is refused, and told which number it needs', [400, 'Texture needs "slandrTheme": 5'], [tex4.status, tex4.json?.message])
  const lines4 = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...ruled, slandrTheme: 4, texture: undefined })
  check('…and so is a lines layer', [400, 'A lines layer needs "slandrTheme": 5'], [lines4.status, lines4.json?.message])
  // A lines layer's feed holes (0.9.15): kept with the layer, named in a file that says 4, never an image or a color of their own
  const fed = { ...ruled, backdrop: { layers: [{ type: 'lines', color: '170 212 170', strength: 25, size: 88, weight: 44, feed: { width: 22, hole: 4, spacing: 24, perforation: 'dashed' } }] } }
  const feed = await http(A.cookie, 'PUT', '/api/users/me/theme', fed)
  check('feed holes are accepted and kept with their layer', [200, 5, { width: 22, hole: 4, spacing: 24, perforation: 'dashed' }], [feed.status, feed.json?.theme?.slandrTheme, feed.json?.theme?.backdrop?.layers[0]?.feed])
  const feed4 = await http(A.cookie, 'PUT', '/api/users/me/theme', { ...fed, slandrTheme: 4, texture: undefined })
  check('…and in a file that says 4 they are named', [400, 'A lines layer with feed holes needs "slandrTheme": 5'], [feed4.status, feed4.json?.message])
  await refused({ ...fed, backdrop: { layers: [{ ...fed.backdrop.layers[0], feed: { width: 22, image: 'https://evil.example/holes.png' } }] } }, 'feed holes from an image')
  await refused({ ...fed, backdrop: { layers: [{ ...fed.backdrop.layers[0], feed: { width: 40 } }] } }, 'a feed strip wider than the room before the avatars')
  // Format 5's code colors (0.9.15): six tokens, and a weight, italics or an underline each
  const coded = await http(A.cookie, 'PUT', '/api/users/me/theme', { slandrTheme: 5, name: 'Listing', base: 'light', tokens: { 'code-keyword': '30 36 32', 'code-string': '12 92 68' }, code: { keyword: { weight: 700 }, function: { underline: true }, comment: { italic: true } } })
  check('code colors and their type are accepted and kept as 5', [200, 5, '30 36 32', 700, true], [coded.status, coded.json?.theme?.slandrTheme, coded.json?.theme?.tokens?.['code-keyword'], coded.json?.theme?.code?.keyword?.weight, coded.json?.theme?.code?.function?.underline])
  const code4 = await http(A.cookie, 'PUT', '/api/users/me/theme', { slandrTheme: 4, name: 'Listing', base: 'light', tokens: { 'code-string': '12 92 68' } })
  check('a code color in a file that says 4 is refused, and told which number it needs', [400, 'The code-string token needs "slandrTheme": 5'], [code4.status, code4.json?.message])
  await refused({ slandrTheme: 5, name: 'Listing', base: 'light', code: { keyword: { color: '1 2 3' } } }, 'a color inside code\'s type')
  await refused({ ...ruled, texture: { chat: [{ tile: 'https://evil.example/noise.png', strength: 20 }] } }, 'a texture that names an image of its own')
  await refused({ ...ruled, texture: { home: [{ tile: 'grain', strength: 20, soften: 1 }] } }, 'a softened texture on Home')
  check('removing it', 204, (await http(A.cookie, 'DELETE', '/api/users/me/theme')).status)
  check('…leaves System and no file', ['system', null], [(await me()).theme, (await me()).customTheme ?? null])
  await http(A.cookie, 'POST', '/api/auth/update-user', { theme: 'midnight' })
  await http(A.cookie, 'PUT', '/api/users/me/theme', good)
  await http(A.cookie, 'POST', '/api/auth/update-user', { theme: 'midnight' })
  await http(A.cookie, 'DELETE', '/api/users/me/theme')
  check('removing while another theme is on leaves that theme', 'midnight', (await me()).theme)
  check('removing nothing is fine', 204, (await http(A.cookie, 'DELETE', '/api/users/me/theme')).status)
} finally {
  for (const u of users) await deleteAccount(u)
  await finish()
}
