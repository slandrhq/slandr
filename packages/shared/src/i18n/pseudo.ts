/**
 * The pseudo-language's words (0.9.20, `en-XA`): English, each letter swapped for an accented look-alike so it stays
 * readable, marked ⟦at both ends⟧ so where a phrase starts and stops shows (a sentence built from pieces shows as
 * several), and made longer with · as French and Spanish are (about twice under 10 characters, half again under 20,
 * a third above). What a translation must keep is kept exactly: placeholders ({{name}}, {{count, number}}), tags
 * (<1>…</1>, <strong>), nesting ($t(…)) and addresses. scripts/i18n/pseudo.mjs makes the en-XA catalogs with it, and
 * the app's own date and number formatters pass their words through `accent` in that language.
 */

const ACCENTS: Record<string, string> = {
  a: 'å', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'î', j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ',
  n: 'ñ', o: 'ö', p: 'þ', q: 'ǫ', r: 'ŕ', s: 'š', t: 'ţ', u: 'û', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Å', B: 'Ɓ', C: 'Ç', D: 'Ð', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Î', J: 'Ĵ', K: 'Ķ', L: 'Ļ', M: 'Ṁ',
  N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Ǫ', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Û', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
}

/** The parts a translation keeps as they are: placeholders, tags, nesting, addresses */
const KEEP = /(\{\{[^{}]*\}\}|<\/?[A-Za-z0-9]+(?:\s[^<>]*)?\/?>|\$t\([^()]*\)|https?:\/\/[^\s<>"')]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g

/** Every ASCII letter as an accented one, leaving what must be kept */
export function accent(text: string): string {
  return text
    .split(KEEP)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/[A-Za-z]/g, (c) => ACCENTS[c] ?? c)))
    .join('')
}

/** How much longer the pseudo-language makes a phrase: as French and Spanish grow, more for a short label */
export function padding(text: string): number {
  const length = text.replace(KEEP, '').length
  const grow = length < 10 ? 1 : length < 20 ? 0.5 : 0.35
  return Math.max(1, Math.round(length * grow))
}

export const PSEUDO_OPEN = '⟦'
export const PSEUDO_CLOSE = '⟧'

/** A phrase in the pseudo-language: ⟦Çåñçéļ·····⟧ */
export function pseudo(text: string): string {
  if (!text) return text
  return `${PSEUDO_OPEN}${accent(text)}${'·'.repeat(padding(text))}${PSEUDO_CLOSE}`
}

/** The placeholders, tags and nesting in a phrase, sorted: a translation must have exactly these */
export function keptParts(text: string): string[] {
  return (text.match(new RegExp(KEEP.source, 'g')) ?? []).filter((p) => !/^https?:|@/.test(p)).sort()
}
