// The share picker's Devices row (0.10.2, shareDevices.js): what a page offers is capped, made plain and kept to
// strings before the app's own dialog shows it, and the dialog gets tokens that map back to the offered ids only.
// Plain Node, no Electron.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_DEVICES, MAX_LABEL, deviceFor, isDeviceToken, sanitizeDevices, tokensFor } from '../src/shareDevices.js'

const dev = (n, label = `Camera ${n}`, extra = {}) => ({ deviceId: `id-${n}`, label, groupId: `g-${n}`, ...extra })

test('a page’s list as the client sends it: kept, capture-looking first, the call’s camera marked, no USB ids or group ids', () => {
  const list = [
    dev(0, 'fake_device_0', { camera: true }),
    dev(1, 'Integrated Webcam (0c45:6a10)'),
    dev(2, 'Game Capture HD60 S+ (0fd9:006f)'),
    dev(3, 'Cam Link 4K (0fd9:0066)'),
  ]
  assert.deepEqual(sanitizeDevices(list), [
    { deviceId: 'id-2', label: 'Game Capture HD60 S+' },
    { deviceId: 'id-3', label: 'Cam Link 4K' },
    { deviceId: 'id-0', label: 'fake_device_0', camera: true },
    { deviceId: 'id-1', label: 'Integrated Webcam' },
  ])
  assert.deepEqual(sanitizeDevices([]), [])
})

test('a flood: 1000 entries give 16, read no further than needed', () => {
  const many = Array.from({ length: 1000 }, (_, i) => dev(i))
  const t0 = performance.now()
  const out = sanitizeDevices(many)
  const ms = performance.now() - t0
  assert.equal(out.length, MAX_DEVICES)
  assert.deepEqual(out.map((d) => d.deviceId), Array.from({ length: 16 }, (_, i) => `id-${i}`))
  // A capture-looking one far down a long list isn't looked for past the first 64 kept
  const late = [...Array.from({ length: 100 }, (_, i) => dev(i)), dev(500, 'Elgato HD60 X')]
  assert.equal(sanitizeDevices(late).some((d) => d.deviceId === 'id-500'), false)
  // 1000 entries with 10 kB labels each, and a 10 MB label: as quick as a short list
  const heavy = Array.from({ length: 1000 }, (_, i) => dev(i, 'x'.repeat(10_000)))
  const t1 = performance.now()
  const cut = sanitizeDevices([dev(9999, 'y'.repeat(10_000_000)), ...heavy])
  const heavyMs = performance.now() - t1
  assert.equal(cut.length, 16)
  assert.ok(cut.every((d) => d.label.length === MAX_LABEL))
  console.log(`  (1000 entries: ${ms.toFixed(2)} ms; 1001 with 10 kB to 10 MB labels: ${heavyMs.toFixed(2)} ms)`)
  assert.ok(heavyMs < 200, `${heavyMs} ms`)
})

test('only strings: anything else in the list, or an entry with a missing, empty, long or repeated id or label, is dropped', () => {
  const odd = [
    null, undefined, 0, 1, 'id-x', true, [], [dev(1)], () => 1,
    { deviceId: 5, label: 'a number id' }, { deviceId: 'n', label: 5 }, { deviceId: 'o', label: { toString: () => 'x' } },
    { deviceId: '', label: 'empty id' }, { deviceId: 'e', label: '' }, { deviceId: 'w', label: ' \n\t  ' },
    { deviceId: 'z'.repeat(257), label: 'a long id' }, { label: 'no id' }, { deviceId: 'no label' },
    { deviceId: 'ok', label: 'Kept' }, { deviceId: 'ok', label: 'The same id again' },
    { deviceId: 'cam', label: 'A camera', camera: 'true' }, { deviceId: 'cam2', label: 'Another', camera: 1 },
    { deviceId: 'extra', label: 'Extra fields', groupId: 'g', kind: 'videoinput', html: '<b>x</b>', __proto__: { camera: true } },
  ]
  assert.deepEqual(sanitizeDevices(odd), [
    { deviceId: 'ok', label: 'Kept' }, { deviceId: 'cam', label: 'A camera' }, { deviceId: 'cam2', label: 'Another' },
    { deviceId: 'extra', label: 'Extra fields' },
  ])
  for (const notList of [null, undefined, 'device', 7, { 0: dev(0), length: 1 }, new Map()]) assert.deepEqual(sanitizeDevices(notList), [])
})

test('labels: one plain line, cut to 120 characters, markup left as the text it is', () => {
  const [a, b, c, d, e] = sanitizeDevices([
    dev(0, '  Cam\n\nLink\t4K   (0fd9:0066)  '),
    dev(1, '<img src=x onerror="alert(1)">Capture'),
    dev(2, `HD60 ${'é'.repeat(500)}`),
    // Bidi overrides and controls would draw the name in another order, or hide part of it
    dev(3, 'Webcam ‮gnp.exe‬ \u0000\u0007‏'),
    dev(4, `${'😀'.repeat(119)}A😀😀`),
  ])
  assert.equal(a.label, 'Cam Link 4K')
  assert.deepEqual(sanitizeDevices([dev(5, '(0fd9:0066)'), dev(6, 'USB Video (534d:2109) (534D:2109)')]).map((d) => d.label), ['(0fd9:0066)', 'USB Video'], 'a name that is only a USB id keeps it')
  assert.equal(b.label, '<img src=x onerror="alert(1)">Capture', 'kept as text: the picker draws it with textContent')
  assert.equal(c.label.length, MAX_LABEL)
  assert.equal(d.label, 'Webcam gnp.exe')
  assert.equal([...e.label].length, 120, 'cut by whole characters')
  assert.ok(!/[\ud800-\udbff]$/.test(e.label), 'no half of a pair left at the end')
})

test('labels that draw nothing or reorder: those characters left out, and a label with nothing seen dropped (fix round 1, B-N3)', () => {
  const kept = sanitizeDevices([
    dev(0, 'Cam\u061C Link'), // the Arabic letter mark, a bidi control like the others
    dev(1, 'Cam\u200B Link\u2060 4K\uFEFF'), // zero-width space, word joiner, byte-order mark
    dev(2, 'HD60 \u{E0041}\u{E0042}S+'), // tag characters
    dev(3, '\u200B\u200B\u200B'), // only zero-width spaces
    dev(4, '\uFEFF\u2060'),
    dev(5, '\u00AD'), // a soft hyphen alone
    dev(6, '\u3164'), // the Hangul filler, drawn as a blank
    dev(7, '\u0353\u030D\u0353'), // combining marks with nothing to sit on
    dev(8, ' \u2028 \t '),
    dev(9, '\u{1F3AE}'), // an emoji alone is seen
  ])
  assert.deepEqual(kept.map((d) => [d.deviceId, d.label]), [['id-0', 'Cam Link'], ['id-1', 'Cam Link 4K'], ['id-2', 'HD60 S+'], ['id-9', '\u{1F3AE}']])
})

test('joiners and variation selectors stay in a name, as the system draws it; the braille blank is blank (fix round 2, R22-N1)', () => {
  const names = [
    '\u{1F468}\u200D\u{1F4BB} Cam', // an emoji joined with a zero-width joiner: one picture, not two
    '\u2764\uFE0F Cam', // an emoji's presentation selector
    '#\uFE0F\u20E3 Cam', // a keycap
    '\u062F\u0648\u0631\u0628\u06CC\u0646 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', // Persian: the zero-width non-joiner keeps two letters apart
    '\u0915\u094D\u200D\u0937 Cam', // Devanagari's half form, made with a zero-width joiner
    '\u845B\u{E0100}\u57CE', // an ideographic variation selector
    '\u1820\u180B\u1821', // Mongolian's free variation selector
  ]
  const kept = sanitizeDevices(names.map((label, n) => dev(n, label)))
  assert.deepEqual(kept.map((d) => d.label), names, 'kept whole')
  const blank = sanitizeDevices([dev(0, '\u200D\u200C\uFE0F'), dev(1, '\u2800\u2800'), dev(2, 'Cam\u2800Link')])
  assert.deepEqual(blank.map((d) => [d.deviceId, d.label]), [['id-2', 'Cam Link']], 'a label of only joiners and selectors, or of braille blanks, is still dropped; a braille blank is a space')
})

test('tokens: device:<n> in the list’s order, the name and the camera mark; no ids', () => {
  const devices = sanitizeDevices([dev(0, 'fake_device_0', { camera: true }), dev(1, 'Elgato HD60 X')])
  const tokens = tokensFor(devices)
  assert.deepEqual(tokens, [
    { id: 'device:0', name: 'Elgato HD60 X', kind: 'device', camera: false },
    { id: 'device:1', name: 'fake_device_0', kind: 'device', camera: true },
  ])
  assert.ok(!JSON.stringify(tokens).includes('id-'), 'the picker never sees an id')
})

test('a token maps back to the device offered, and a token not offered to nothing', () => {
  const devices = sanitizeDevices([dev(0), dev(1, 'Cam Link 4K')])
  assert.deepEqual(deviceFor(devices, 'device:0'), { deviceId: 'id-1', label: 'Cam Link 4K' })
  assert.deepEqual(deviceFor(devices, 'device:1'), { deviceId: 'id-0', label: 'Camera 0' })
  for (const t of ['device:2', 'device:15', 'device:99', 'device:-1', 'device:00', 'device:01', 'device:1.0', 'device:1 ', ' device:1', 'device:', 'device:100', 'screen:0:0', 'window:1:0', 'id-0', '', null, undefined, 1, {}, ['device:0'], 'device:constructor', 'device:__proto__']) {
    assert.equal(deviceFor(devices, t), null, String(t))
  }
  assert.equal(deviceFor([], 'device:0'), null, 'nothing offered: no device')
  assert.equal(deviceFor(null, 'device:0'), null)
  assert.ok(isDeviceToken('device:0') && isDeviceToken('device:15') && !isDeviceToken('device:00') && !isDeviceToken('screen:0:0'))
})
