// Badges (0.9.19, part nine): the icon set every badge picks from, the built-in four, and the colours a badge wears.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  Accents, BADGE_ICONS, BADGE_ICON_GROUPS, BADGE_ICON_IDS, BADGE_RING_PATH, BUILTIN_BADGES, BUILTIN_BADGE_KINDS, THEME_ACCENT_TOKENS, THEME_BASE_TOKENS,
  BadgeNameSchema, GiveBadgeSchema, MakeBadgeSchema, UpdateBadgeSchema, badgeIcon, badgeNameKey, builtinBadgeLook, builtinBadgeNamed, builtinBadgeWords,
} from '../dist/index.js'

/**
 * Every point a path reaches, its curves and arcs sampled finely: enough to say whether it stays in the box. Handles the
 * whole path grammar (M L H V C S Q T A Z, absolute and relative, repeated arguments, numbers run together as "1.5.5").
 */
function pathPoints(d) {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g)
  const points = []
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, qx = 0, qy = 0
  const num = () => Number(tokens[i++])
  const add = (px, py) => points.push([px, py])
  const cubic = (x0, y0, x1, y1, x2, y2, x3, y3) => {
    for (let t = 0; t <= 1; t += 1 / 32) {
      const u = 1 - t
      add(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3)
    }
  }
  const quad = (x0, y0, x1, y1, x2, y2) => {
    for (let t = 0; t <= 1; t += 1 / 32) { const u = 1 - t; add(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2) }
  }
  // An arc from its end points to its centre (SVG 1.1, F.6.5), then sampled
  const arc = (x1, y1, rx, ry, phi, large, sweep, x2, y2) => {
    rx = Math.abs(rx); ry = Math.abs(ry)
    if (!rx || !ry) return add(x2, y2)
    const r = (phi * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r)
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2
    const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda) }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)))
    const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx
    const ccx = cos * cxp - sin * cyp + (x1 + x2) / 2, ccy = sin * cxp + cos * cyp + (y1 + y2) / 2
    const angle = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
    const t1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    let dt = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if (!sweep && dt > 0) dt -= 2 * Math.PI
    if (sweep && dt < 0) dt += 2 * Math.PI
    for (let k = 0; k <= 64; k++) {
      const t = t1 + (dt * k) / 64
      add(ccx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, ccy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos)
    }
  }
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++]
    const rel = cmd === cmd.toLowerCase()
    const ox = rel ? x : 0, oy = rel ? y : 0
    switch (cmd.toUpperCase()) {
      case 'M': x = ox + num(); y = oy + num(); sx = x; sy = y; add(x, y); cmd = rel ? 'l' : 'L'; break
      case 'L': x = ox + num(); y = oy + num(); add(x, y); break
      case 'H': x = (rel ? x : 0) + num(); add(x, y); break
      case 'V': y = (rel ? y : 0) + num(); add(x, y); break
      case 'C': { const a = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()]; cubic(x, y, ...a); cx = a[2]; cy = a[3]; x = a[4]; y = a[5]; break }
      case 'S': { const a = [ox + num(), oy + num(), ox + num(), oy + num()]; cubic(x, y, 2 * x - cx, 2 * y - cy, ...a); cx = a[0]; cy = a[1]; x = a[2]; y = a[3]; break }
      case 'Q': { const a = [ox + num(), oy + num(), ox + num(), oy + num()]; quad(x, y, ...a); qx = a[0]; qy = a[1]; x = a[2]; y = a[3]; break }
      case 'T': { const nx = 2 * x - qx, ny = 2 * y - qy, ex = ox + num(), ey = oy + num(); quad(x, y, nx, ny, ex, ey); qx = nx; qy = ny; x = ex; y = ey; break }
      case 'A': { const rx = num(), ry = num(), phi = num(), large = num(), sweep = num(), ex = ox + num(), ey = oy + num(); arc(x, y, rx, ry, phi, large, sweep, ex, ey); x = ex; y = ey; break }
      case 'Z': x = sx; y = sy; add(x, y); break
      default: throw new Error(`unknown path command ${cmd} in ${d}`)
    }
    if (!'CcSs'.includes(cmd)) { cx = x; cy = y }
    if (!'QqTt'.includes(cmd)) { qx = x; qy = y }
  }
  return points
}

test('the set: 48 icons, each id and name once, in the picker\'s groups', () => {
  assert.equal(BADGE_ICONS.length, 48)
  assert.equal(new Set(BADGE_ICONS.map((i) => i.id)).size, 48, 'ids')
  assert.equal(new Set(BADGE_ICONS.map((i) => i.name.toLowerCase())).size, 48, 'names')
  assert.deepEqual(BADGE_ICON_IDS, BADGE_ICONS.map((i) => i.id))
  for (const icon of BADGE_ICONS) {
    assert.match(icon.id, /^[a-z]+$/, icon.id)
    assert.ok(BADGE_ICON_GROUPS.includes(icon.group), `${icon.id}: ${icon.group}`)
  }
  // Grouped as listed: a group's icons sit together, the groups in their order
  const order = [...new Set(BADGE_ICONS.map((i) => i.group))]
  assert.deepEqual(order, [...BADGE_ICON_GROUPS])
  // The sixteen added on 2026-10-25
  for (const id of ['armband', 'sword', 'joystick', 'ghost', 'pencil', 'hands', 'gift', 'chat', 'puzzle', 'compass', 'globe', 'paw', 'leaf', 'moon', 'sparkles', 'mic']) assert.ok(badgeIcon(id), id)
})

test('every path stays inside the 24-unit box with its 2 px stroke', () => {
  for (const { id, d } of [...BADGE_ICONS, { id: 'ring', d: BADGE_RING_PATH }]) {
    const pts = pathPoints(d)
    assert.ok(pts.length > 1, `${id} draws something`)
    for (const [x, y] of pts) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `${id}: a point that isn't a number`)
      assert.ok(x >= 1 - 1e-6 && x <= 23 + 1e-6 && y >= 1 - 1e-6 && y <= 23 + 1e-6, `${id} reaches ${x.toFixed(2)}, ${y.toFixed(2)}`)
    }
  }
})

test('the built-in four come from the set, in their colours', () => {
  assert.deepEqual(Object.keys(BUILTIN_BADGES), [...BUILTIN_BADGE_KINDS])
  for (const kind of BUILTIN_BADGE_KINDS) {
    const b = BUILTIN_BADGES[kind]
    if (b.icon === null) assert.equal(kind, 'years', 'only Years here is the ring with its number')
    else assert.ok(badgeIcon(b.icon), `${kind} points at ${b.icon}`)
    assert.ok(Accents.includes(b.colour), kind)
  }
  assert.deepEqual(BUILTIN_BADGE_KINDS.map((k) => [BUILTIN_BADGES[k].icon, BUILTIN_BADGES[k].colour, BUILTIN_BADGES[k].automatic]),
    [['seedling', 'ochre', false], ['bug', 'pine', false], ['lanyard', 'iris', true], [null, 'ocean', true]])
  assert.equal(builtinBadgeNamed('  sTaFf '), 'staff')
  assert.equal(builtinBadgeNamed('Bug Hunter'), 'bug_hunter')
  assert.equal(builtinBadgeNamed('Helper'), null)
  // Lookalikes read as the built-in's name: punctuation, spaces, full-width letters, styled letters
  for (const name of ['Staff.', 'S t a f f', 'ＳＴＡＦＦ', '𝐒𝐭𝐚𝐟𝐟', 'staff!!', '-Founder-', 'Bug-hunter', 'years_here', 'Years  Here']) assert.ok(builtinBadgeNamed(name), name)
  for (const name of ['Staffer', 'Founders club', 'Bugs']) assert.equal(builtinBadgeNamed(name), null, name)
  assert.equal(badgeNameKey('S\u200bt\u202eaff'), 'staff')
  // Read as it looks (0.9.20, the owner's title's second read): nothing invisible, no accents, Cyrillic and Greek
  // lookalikes, digits for letters, a plural or a number after it
  for (const name of ['Staff\u3164', 'St\u034Faff', '\u0405taff', '\u0421taff'.replace('\u0421', 'S'), 'St4ff', '5taff', 'St\u00E0ff', 'Staffs', 'Staff2', 'F0under', 'B\u00FCg hunter']) assert.ok(builtinBadgeNamed(name), JSON.stringify(name))
  for (const name of ['SuperStaff', 'Staff picks', 'Founders club', 'Staffer']) assert.equal(builtinBadgeNamed(name), null, name)
  // and an invisible character is refused in a badge's name and words, a Hangul filler or a combining grapheme joiner too
  for (const name of ['Staff\u3164', '\u3164', 'Hel\u034Fper', 'Hel\u00ADper']) assert.equal(BadgeNameSchema.safeParse(name).success, false, JSON.stringify(name))
  assert.equal(BadgeNameSchema.safeParse('Helper \u2B50\uFE0F').success, true)
  // A built-in's look: its icon and colour together
  assert.deepEqual([builtinBadgeLook('lanyard', 'iris'), builtinBadgeLook('seedling', 'ochre'), builtinBadgeLook('bug', 'pine'), builtinBadgeLook('lanyard', 'plum'), builtinBadgeLook('star', 'iris'), builtinBadgeLook(null, 'ocean')],
    ['staff', 'founder', 'bug_hunter', null, null, null])
  assert.equal(builtinBadgeWords('founder', 'slandr.app'), 'Here before slandr.app opened: one of its first testers.')
  assert.equal(builtinBadgeWords('years', 'slandr.app', 1), 'On slandr.app for a year.')
  assert.equal(builtinBadgeWords('years', 'slandr.app', 3), 'On slandr.app for 3 years.')
})

test('the forms: names, icons, colours and how many at once', () => {
  assert.equal(BadgeNameSchema.parse('  Helper '), 'Helper')
  assert.equal(BadgeNameSchema.safeParse('x'.repeat(33)).success, false)
  assert.equal(BadgeNameSchema.safeParse('two\nlines').success, false)
  // Format characters: zero-width, bidi controls and isolates, the byte-order mark
  for (const c of ['\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\u202a', '\u202e', '\u2066', '\u2069', '\ufeff']) {
    assert.equal(BadgeNameSchema.safeParse(`St${c}aff`).success, false, `U+${c.codePointAt(0).toString(16)}`)
    assert.equal(MakeBadgeSchema.safeParse({ name: 'Ok', description: `a${c}b`, icon: 'star', colour: 'plum' }).success, false)
  }
  assert.equal(MakeBadgeSchema.safeParse({ name: 'Mentor', icon: 'bulb', colour: 'pine' }).success, true)
  assert.equal(MakeBadgeSchema.safeParse({ name: 'Mentor', icon: 'nope', colour: 'pine' }).success, false)
  assert.equal(MakeBadgeSchema.safeParse({ name: 'Mentor', icon: 'bulb', colour: 'red' }).success, false)
  assert.equal(MakeBadgeSchema.safeParse({ name: 'Mentor', description: 'y'.repeat(101), icon: 'bulb', colour: 'pine' }).success, false)
  assert.equal(UpdateBadgeSchema.safeParse({}).success, false)
  assert.equal(UpdateBadgeSchema.safeParse({ description: null }).success, true)
  assert.equal(GiveBadgeSchema.safeParse({ userIds: [] }).success, false)
  assert.equal(GiveBadgeSchema.safeParse({ userIds: Array.from({ length: 501 }, (_, i) => `u${i}`) }).success, false)
})

// ------------------------------------------------------------------ colours
const css = readFileSync(new URL('../../../apps/client/src/index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** The custom properties of every rule whose selector list is exactly this, merged in order. */
const props = (selector) => {
  const out = {}
  for (const [sel, body] of css.split('}').map((r) => r.split('{'))) {
    if (body === undefined || sel.trim().split(/\s*,\s*/).join(', ') !== selector) continue
    for (const m of body.matchAll(/--([a-z-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  }
  return out
}
const BASES = { light: ":root, [data-theme='light']", dark: "[data-theme='dark']", midnight: "[data-theme='midnight']" }
const rgb = (s) => s.split(/\s+/).map(Number)
const lum = (c) => {
  const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }

test('each base\'s --badge-<accent> is that base\'s own --accent for it', () => {
  for (const [base, selector] of Object.entries(BASES)) {
    const p = props(selector)
    for (const accent of Accents) assert.equal(p[`badge-${accent}`], THEME_ACCENT_TOKENS[base][accent].accent, `${base} ${accent}`)
  }
})

test('an icon on its disc reads at 4.5 : 1 or better, every accent on Light, Dark and Midnight', () => {
  const seen = []
  for (const [base, selector] of Object.entries(BASES)) {
    const alpha = Number(props(selector)['badge-disc'])
    assert.equal(alpha, base === 'light' ? 0.15 : 0.12, `${base}'s disc`)
    const card = rgb(THEME_BASE_TOKENS[base].surface)
    for (const accent of Accents) {
      const icon = rgb(THEME_ACCENT_TOKENS[base][accent].accent)
      const disc = icon.map((v, i) => v * alpha + card[i] * (1 - alpha))
      const r = ratio(icon, disc)
      seen.push(`${base} ${accent} ${r.toFixed(2)}`)
      assert.ok(r >= 4.5, `${base} ${accent}: ${r.toFixed(2)} : 1`)
    }
  }
  assert.equal(seen.length, 27)
})
