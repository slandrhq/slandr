// The share picker's Devices row (0.10.2): the list a page offers as it asks for a share (preload.cjs share.devices,
// bridge.js 'share:devices'), made safe to show in the app's own dialog. A page can send anything, so this is the line:
// a few entries at most, strings only, labels of one plain line, and the dialog gets tokens (device:0, device:1, …),
// never the ids, which main maps back for the page that offered them. Plain JavaScript, no Electron, so its tests run
// in plain Node.

/** At most this many devices are shown; more are dropped. */
export const MAX_DEVICES = 16
/** A label is cut to this many characters. */
export const MAX_LABEL = 120
/** An id or group id longer than this isn't a browser's (Chromium's are 64 hex characters): the entry is dropped. */
export const MAX_ID = 256

// Control characters (a line break, a tab, a bell), and the braille blank (a symbol that draws as a space): a space,
// so a label is drawn as one plain line
const CONTROL = /[\p{Cc}\u2800]/gu
// Characters that draw nothing or reorder the text around them: format characters (bidi marks, overrides and isolates,
// the Arabic letter mark, zero-width spaces, the byte-order mark, soft hyphens, tag characters) and the other
// default-ignorable ones (the Hangul fillers). Left out. Kept: the zero-width joiner and non-joiner and the variation
// selectors, which shape a name rather than hide or reorder it (an emoji sequence, Persian's separated letters, a
// Devanagari half form, an ideograph's variant); a label of only those is still dropped below (nothing in it is seen)
// eslint-disable-next-line no-misleading-character-class -- the joiners and selectors listed alone, as the set taken out
const UNSEEN = /[[\p{Cf}\p{Default_Ignorable_Code_Point}]--[\u200C\u200D\u180B-\u180D\u180F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]]/gv
// Something that can be seen: a letter, a number, a symbol or punctuation. A label of none (only spaces, combining marks
// or the characters above) would be a tile with no name, and is dropped as an empty one is
const SEEN = /[\p{L}\p{N}\p{S}\p{P}]/u
// Chromium's USB id after a device's name, "(0fd9:006f)": left out of what's shown, as the call names the share
const USB_ID = /\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/gi
// What a capture device tends to be called (the client's lib/capture.ts has the same list)
const CAPTURE = /\b(capture|cam ?link|hdmi|elgato|avermedia|live gamer|hd60|4k60|gc5\d\d|magewell|blackmagic|decklink|ultrastudio|ripsaw|xcapture|genki|shadowcast|grabber|easycap|usb ?3(\.0)? ?video)\b/i

/**
 * A label as one line: control characters a space, unseen ones out, whitespace collapsed, '' when nothing in it is seen, Chromium's USB id left out (unless that's all there
 * is), cut to MAX_LABEL characters (whole code points).
 */
function cleanLabel(label) {
  // Cut long before the regular expressions, so a label of megabytes costs no more than a short one
  const line = label.slice(0, MAX_LABEL * 4).replace(CONTROL, ' ').replace(UNSEEN, '').replace(/\s+/g, ' ').trim()
  if (!SEEN.test(line)) return ''
  const named = line.replace(USB_ID, '').trim() || line
  return [...named].slice(0, MAX_LABEL).join('').trim()
}

/**
 * A device list as a page sent it, made safe: `{ deviceId, label, camera? }` for each entry whose id and label are
 * non-empty strings (an id no longer than MAX_ID, not seen before in the list), the label cleaned (cleanLabel),
 * `camera: true` kept only as the boolean true, capture-looking labels first (otherwise in the order sent), at most
 * MAX_DEVICES. Anything else (not an array, not an object, other fields) is dropped.
 * @param {unknown} list
 * @returns {{ deviceId: string, label: string, camera?: true }[]}
 */
export function sanitizeDevices(list) {
  if (!Array.isArray(list)) return []
  const kept = []
  const seen = new Set()
  // Read no further than needed for a full list (a flood of entries costs the same as a full one)
  for (let i = 0; i < list.length && kept.length < MAX_DEVICES * 4; i++) {
    const d = list[i]
    if (!d || typeof d !== 'object') continue
    // Its own fields only (a list built in the page could inherit them)
    const [deviceId, label, camera] = ['deviceId', 'label', 'camera'].map((k) => (Object.hasOwn(d, k) ? d[k] : undefined))
    if (typeof deviceId !== 'string' || typeof label !== 'string' || !deviceId || deviceId.length > MAX_ID || seen.has(deviceId)) continue
    const clean = cleanLabel(label)
    if (!clean) continue
    seen.add(deviceId)
    kept.push({ deviceId, label: clean, ...(camera === true ? { camera: true } : {}) })
  }
  const capture = kept.filter((d) => CAPTURE.test(d.label))
  return [...capture, ...kept.filter((d) => !CAPTURE.test(d.label))].slice(0, MAX_DEVICES)
}

/**
 * What the picker page is given for a sanitized list: a token per device in its order, the label, and whether it's the
 * call's camera. No ids.
 * @param {ReturnType<typeof sanitizeDevices>} devices
 */
export const tokensFor = (devices) => devices.map((d, i) => ({ id: `device:${i}`, name: d.label, kind: 'device', camera: d.camera === true }))

/** Is this a device token's shape (whether or not it was offered)? */
export const isDeviceToken = (id) => typeof id === 'string' && /^device:(0|[1-9]\d?)$/.test(id)

/**
 * The device a token stands for in the list it was made from, or null for a token that list didn't offer.
 * @param {ReturnType<typeof sanitizeDevices>} devices
 * @param {unknown} token
 * @returns {{ deviceId: string, label: string } | null}
 */
export function deviceFor(devices, token) {
  if (!isDeviceToken(token) || !Array.isArray(devices)) return null
  const d = devices[Number(token.slice(7))]
  return d ? { deviceId: d.deviceId, label: d.label } : null
}
