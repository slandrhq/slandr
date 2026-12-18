/**
 * Names that pass for another (0.9.20, after the owner's title's second read): a server's owner titled as an instance
 * rank ("Admin"), a server's badge named as a built-in one ("Staff"). What a name looks like is read, not what it
 * spells:
 *  - characters nobody sees (format characters, default-ignorable ones: zero-width, bidi controls, the soft hyphen,
 *    variation selectors, the Hangul fillers) are refused where a name is written (INVISIBLE_CHARACTER), and dropped
 *    here, so "Ad͏min" and "Adminㅤ" read "Admin";
 *  - compatibility forms are folded (full-width, styled letters) and marks are dropped (NFKD, then NFKC), so an accent
 *    or a combining mark can't split a word: "Àdmin", "Crèator";
 *  - Cyrillic and Greek letters that look like Latin ones are read as those ("Аdmin" with a Cyrillic А);
 *  - digits and symbols standing for letters are read both as the letters (0 o, 1 i, 3 e, 4 a, 5 s, 7 t, @ a, $ s, ! i,
 *    | i) and as nothing ("Adm1n", "H0st", "Admin2", "Admin!");
 *  - an English plural reads as its word ("Admins", "Hosts").
 * A name is compared whole (spaces and punctuation gone: "A d m i n"), and, for the words that may not appear even as
 * one word of a longer name, word by word, a word split at its capitals and between letters and digits ("Server Admin",
 * "SuperAdmin", "InstanceAdmin", "Admin2"). A real longer word that holds one is a word of its own and passes:
 * "Administrator", "Hostess", "Userbase".
 */

/** A character nobody sees: refused in a name, a title or a badge's words */
export const INVISIBLE_CHARACTER = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u
const INVISIBLES = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu
/** An emoji's own presentation selector (U+FE0E, U+FE0F right after a pictograph): part of how the emoji looks, not hidden */
const EMOJI_SELECTOR = /(\p{Extended_Pictographic})[︎️]/gu
/** Whether text holds a character nobody sees (an emoji's presentation selector is not one) */
export const hasInvisible = (text: string) => INVISIBLE_CHARACTER.test(text.replace(EMOJI_SELECTOR, '$1'))

// Cyrillic and Greek letters that look like Latin ones, each case as it looks
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  А: 'A', В: 'B', Е: 'E', Ё: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', Ѕ: 'S', І: 'I', Ї: 'I', Ј: 'J', Ԁ: 'D', Ԛ: 'Q', Ԝ: 'W',
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', х: 'x', у: 'y', ѕ: 's', і: 'i', ї: 'i', ј: 'j', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', һ: 'h', ь: 'b', п: 'n', г: 'r',
  // Greek
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', η: 'n', μ: 'u', ω: 'w', γ: 'y',
}
const STAND_INS: Record<string, string> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i', '|': 'i' }

/** A name as it looks: nothing invisible, compatibility forms folded, no marks, lookalike letters as Latin (case kept) */
export function plainLook(text: string) {
  const bare = text.replace(INVISIBLES, '').normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC')
  return Array.from(bare, (c) => CONFUSABLES[c] ?? c).join('')
}

/** What a stretch of a name reads as, lowercase letters only: its stand-ins as letters, and without them */
function readings(stretch: string): string[] {
  const low = stretch.toLowerCase()
  const swapped = Array.from(low, (c) => STAND_INS[c] ?? c).join('').replace(/[^\p{L}]/gu, '')
  const dropped = low.replace(/[^\p{L}]/gu, '')
  return swapped === dropped ? [swapped] : [swapped, dropped]
}

/** A name's key: how it reads, whole */
export const lookKey = (name: string) => readings(plainLook(name))[0]

/**
 * Which of `whole` (or `words`) a name passes for, or null: read whole for all of them, and word by word for `words`.
 * `plurals`: an English plural ("Admins") reads as its word.
 */
export function readsAs(name: string, whole: readonly string[], words: readonly string[] = [], { plurals = true } = {}): string | null {
  const look = plainLook(name)
  const forms = (target: string) => { const key = lookKey(target); return key ? (plurals ? [key, `${key}s`, `${key}es`] : [key]) : [] }
  const reads = (stretch: string, target: string) => { const f = forms(target); return readings(stretch).some((r) => f.includes(r)) }
  const all = [...whole, ...words]
  const hit = all.find((target) => reads(look, target))
  if (hit || !words.length) return hit ?? null
  // Word by word: each word of the name, and each word split at its capitals and between letters and digits
  const parts = look.split(/[^\p{L}\p{N}@$!|]+/u).filter(Boolean)
  const pieces = parts.flatMap((p) => [p, ...p.split(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u)])
  return words.find((target) => pieces.some((p) => reads(p, target))) ?? null
}
