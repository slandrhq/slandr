import type yauzl from 'yauzl'
import { recodeFonts } from './fontRecode.js'
import { SERVER_THEME_FONTS, SERVER_THEME_MAX_BYTES, THEME_FILE_MAX_BYTES, THEME_FONT_MAX_BYTES, THEME_FORMAT, THEME_PACKAGE_MAX_BYTES, ThemeFileSchema, newerThemeFormat, themeContrast, type ThemeFile, type Translate, inEnglish, issueWords, tk } from '@slandr/shared'
import { listFor } from './i18n.js'
import { holdsNul } from './longLists.js'
import { readEntry, zipDirectory } from './zipEntries.js'

/**
 * Theme packages (0.9.2). A package is a zip of `theme.json` (a format 2
 * theme file) and the WOFF2 fonts it names under `fonts/`; a theme with no
 * fonts of its own can be the JSON alone. An Admin installs one for the
 * whole instance. It is a file a stranger made: it's values and font files
 * and nothing else, and everything is checked before any of it is kept.
 */
/** One line of what was checked. `ok: false` refuses the package. `warning: true` (0.9.13) is on a line that only warns: it is `ok`, the package installs, and the Admin is told. */
export interface ThemeCheck { ok: boolean; text: string; warning?: true }
/** Which lines checkThemeUpload looks for again (0.9.20: by what they are, not their words, which are the uploader's) */
const FONTS_LINE = new WeakSet<ThemeCheck>()
const NO_CODE_LINE = new WeakSet<ThemeCheck>()
const CONTRAST_LINE = new WeakSet<ThemeCheck>()
/** Whether a theme was refused by a contrast check (the page says what to change), whatever language its words are in */
export const failsContrast = (read: Pick<ReadPackage, 'checks'>) => read.checks.some((c) => !c.ok && CONTRAST_LINE.has(c))
export interface ReadPackage {
  /** The theme, when every check that must pass did */
  theme: ThemeFile | null
  fonts: Map<string, Buffer>
  checks: ThemeCheck[]
  bytes: number
}

const yes = (text: string): ThemeCheck => ({ ok: true, text })
const no = (text: string): ThemeCheck => ({ ok: false, text })

/**
 * Who a package is for (0.9.18, part ten): the instance (an Admin's install, the default) or one server, whose uploads
 * are smaller (asks 5: every member downloads its fonts) and whose moderators can't update Slandr, so a newer format
 * names who can (`admins`, "Kestrel Workshop's Admins").
 */
export interface UploadFor {
  /** A server's upload (smaller, and its Admins named when a newer format needs them): the instance's name */
  server?: { instance: string }
  /** The words of whoever uploads it (0.9.20; English without), and their language for lists */
  t?: Translate
  language?: string | null
}
const kb = (bytes: number) => Math.round(bytes / 1024)
/** The refusal for a package over its limit (an upload cut off at the limit says the same) */
export const tooLarge = ({ server, t = inEnglish }: UploadFor = {}): ThemeCheck => no(server
  ? t("It's larger than a server’s theme can be ({{size}} MB).", { size: SERVER_THEME_MAX_BYTES / 1024 / 1024 })
  : t("It's larger than a theme package can be ({{size}} MB).", { size: THEME_PACKAGE_MAX_BYTES / 1024 / 1024 }))

/**
 * Read an uploaded theme: a package (zip) or a theme file (JSON). Never throws; the checks say what's wrong. A package
 * is read from its directory first; then only theme.json and the fonts it names are unpacked, each stopped the moment
 * it passes the size its directory gives (0.10.0 F6, S70: lib/zipEntries.ts), so the work is at most theme.json's
 * 16 KB and each font's 600 KB, whatever the package says.
 */
export async function readThemeUpload(data: Buffer, opts: UploadFor = {}): Promise<ReadPackage> {
  const held: { zip?: yauzl.ZipFile } = {}
  try { return await readUpload(data, opts, held) } finally { held.zip?.close() }
}

async function readUpload(data: Buffer, { server, t = inEnglish, language }: UploadFor, held: { zip?: yauzl.ZipFile }): Promise<ReadPackage> {
  const out: ReadPackage = { theme: null, fonts: new Map(), checks: [], bytes: data.length }
  const most = server ? SERVER_THEME_MAX_BYTES : THEME_PACKAGE_MAX_BYTES
  if (data.length > most) return { ...out, checks: [tooLarge({ server, t })] }
  let json: string
  const files = new Map<string, Buffer>()
  // A font too large isn't unpacked; its size is kept to say so by name
  const oversize = new Map<string, number>()
  const fontCap = server ? SERVER_THEME_FONTS : THEME_FONTS_MOST
  const zipped = data.length > 4 && data[0] === 0x50 && data[1] === 0x4b
  // The fonts in the package, by name, each with the size its directory says it unpacks to (which is as far as
  // lib/zipEntries.ts will unpack it: the stream is stopped the moment it passes that, and the package refused)
  const declared = new Map<string, yauzl.Entry>()
  if (zipped) {
    // Two passes (0.9.18, part ten, the second reader): theme.json alone first, with what else the package holds read
    // from its directory and nothing unpacked; then only the fonts theme.json names. A package of hundreds of tiny
    // "fonts" that each unpack to 600 KB is refused before any of them is unpacked.
    const damaged = { ...out, checks: [no(t('The package can’t be opened. It may be damaged.'))] }
    let total = 0, fontEntries = 0
    let themeEntry: yauzl.Entry | undefined
    try {
      const { zip, entries } = await zipDirectory(data)
      held.zip = zip
      for (const e of entries) {
        total += e.uncompressedSize
        if (FONT_FILE.test(e.fileName)) { fontEntries++; declared.set(e.fileName, e) }
        if (e.fileName === 'theme.json' && e.uncompressedSize <= THEME_FILE_MAX_BYTES) themeEntry = e
      }
    } catch {
      return damaged
    }
    if (fontEntries > fontCap) return { ...out, checks: [no(tooManyFonts(t, fontEntries, fontCap, !!server))] }
    if (total > 2 * most) return { ...out, checks: [no(t('It unpacks to {{size}} MB, more than a theme package can hold ({{most}} MB unpacked).', { size: Math.round(total / 1024 / 1024), most: (2 * most) / 1024 / 1024 }))] }
    if (!themeEntry) return { ...out, checks: [no(t('There’s no theme.json in the package (or it’s larger than a theme file can be).'))] }
    let read
    try { read = await readEntry(held.zip!, themeEntry, THEME_FILE_MAX_BYTES) } catch { return damaged }
    if (read === 'too-large') return damaged
    json = read.toString('utf8')
  } else {
    if (data.length > THEME_FILE_MAX_BYTES) return { ...out, checks: [no(t('It’s too big to be a theme file, and it isn’t a package.'))] }
    json = data.toString('utf8')
  }
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return { ...out, checks: [no(t('It isn’t a theme: the file isn’t JSON.'))] } }
  // A NUL in its text, which the database can't keep
  if (holdsNul(raw)) return { ...out, checks: [no(t('It isn’t a theme this version understands: {{why}}.', { why: t('wrong shape') }))] }
  if ((raw as { package?: unknown })?.package !== undefined) return { ...out, checks: [no(t('It names a package of its own, which only an instance sets.'))] }
  const newer = newerThemeFormat(raw)
  if (newer) {
    return { ...out, checks: [no(server
      ? t('It’s format {{format}}, newer than this version of Slandr reads (format {{most}} at the most). {{instance}}’s Admins can update Slandr; until then, ask whoever made it for a format {{most}} package.', { format: newer, most: THEME_FORMAT, instance: server.instance })
      : t('It’s format {{format}}, newer than this version of Slandr reads (format {{most}} at the most). Update Slandr, then install it.', { format: newer, most: THEME_FORMAT }))] }
  }
  const parsed = ThemeFileSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.join('.')
    // The commonest reason a theme is refused: it reaches for something outside the instance.
    const reaching = /url|http|\/\//i.test(JSON.stringify((raw as Record<string, unknown>)?.tokens ?? '') + JSON.stringify((raw as Record<string, unknown>)?.fonts ?? '') + JSON.stringify((raw as Record<string, unknown>)?.accents ?? ''))
    const why = issue ? issueWords(issue, t) : t('wrong shape')
    // (each a whole sentence: what it does, why, and where in the file when that's known)
    return { ...out, checks: [no(reaching
      ? (where ? t('It points at something outside this instance, which a theme can’t do: {{why}} ({{where}}).', { why, where }) : t('It points at something outside this instance, which a theme can’t do: {{why}}.', { why }))
      : (where ? t('It isn’t a theme this version understands: {{why}} ({{where}}).', { why, where }) : t('It isn’t a theme this version understands: {{why}}.', { why })))] }
  }
  const theme = parsed.data
  const checks: ThemeCheck[] = [yes(t('Format {{format}}, which this version of Slandr understands', { format: theme.slandrTheme }))]
  const set = Object.keys(theme.tokens).length
  checks.push(yes(set ? t('{{count}} values for the documented tokens, on {{base}}', { count: set, base: theme.base, defaultValue_one: '{{count}} value for the documented tokens, on {{base}}' }) : t('The built-in {{base}} colors', { base: theme.base })))
  // Contrast (0.9.13: five checks, where it was text on the page alone), each measured on the file's colors over its
  // base's own: @slandr/shared's themeContrast says which and why. The theme's own colors falling short refuse it;
  // a reader's accent falling short on them is a warning, which installs.
  // (lists as the reader's language writes them: English exactly as it always was, lib/i18n.ts' listFor)
  for (const line of themeContrast(theme, t, listFor(language))) {
    const check: ThemeCheck = line.warning ? { ok: true, text: line.text, warning: true } : line.ok ? yes(line.text) : no(line.text)
    CONTRAST_LINE.add(check)
    checks.push(check)
  }
  // What else it sets, each with its sentence-start form (0.9.20: never a translation's first letter changed)
  const EXTRAS: [boolean, string, string][] = [
    [!!theme.corners, tk('corner shapes'), tk('Corner shapes')], [!!theme.backdrop, tk('a backdrop'), tk('A backdrop')], [!!theme.glow, tk('a glow'), tk('A glow')],
    [!!theme.display, tk('display type'), tk('Display type')], [!!theme.texture, tk('a texture from Slandr’s own tiles'), tk('A texture from Slandr’s own tiles')],
    [!!theme.code, tk('code’s weight, italics and underline'), tk('Code’s weight, italics and underline')],
    [!!theme.accents, tk('shades of readers’ accents'), tk('Shades of readers’ accents')],
  ]
  const extras = EXTRAS.filter(([on]) => on).map(([, word, first], i) => t(i === 0 ? first : word))
  // (English joins them with commas, as it always did)
  if (extras.length) checks.push(yes(t('{{things}}: values only', { things: extras.join(', ') })))
  let fontBytes = 0
  const named = theme.fonts ?? []
  if (named.length > fontCap) checks.push(no(tooManyFonts(t, named.length, fontCap, !!server)))
  // A family named like one of Slandr's own faces, or a generic family, would stand in for it wherever the page uses it
  for (const name of new Set(named.map((f) => f.family))) {
    if (!RESERVED_FAMILIES.has(name.trim().toLowerCase())) continue
    checks.push(no(GENERIC_FAMILIES.includes(name.trim().toLowerCase())
      ? t('Its font is named “{{name}}”, a name the browser keeps for a kind of font: give it a name of its own.', { name })
      : t('Its font is named “{{name}}”, one of Slandr’s own faces: give it a name of its own.', { name })))
  }
  // The second pass: the fonts theme.json names and nothing else, each at most the size a font can be, and only as many as a theme may carry
  if (zipped && named.length && named.length <= fontCap) {
    const wanted = new Map<string, yauzl.Entry>()
    for (const f of named) {
      const entry = declared.get(f.file)
      if (entry === undefined) continue
      if (entry.uncompressedSize > THEME_FONT_MAX_BYTES) oversize.set(f.file, entry.uncompressedSize)
      else wanted.set(f.file, entry)
    }
    // One after another, and all or none of them: one that can't be read is said once, as it always was
    const fonts = new Map<string, Buffer>()
    try {
      for (const [name, entry] of wanted) {
        const bytes = await readEntry(held.zip!, entry, THEME_FONT_MAX_BYTES)
        if (bytes === 'too-large') throw new Error('too large')
        fonts.set(name, bytes)
      }
      for (const [name, bytes] of fonts) files.set(name, bytes)
    } catch {
      checks.push(no(t('The package’s fonts can’t be opened. It may be damaged.')))
    }
  }
  for (const font of named.length <= fontCap ? named : []) {
    const file = files.get(font.file)
    const big = oversize.get(font.file)
    if (big !== undefined) { checks.push(no(t('Its font “{{name}}” ({{file}}) is {{size}} KB. A font in a theme is at most {{most}} KB: a subset of the letters it needs, or another font, fits.', { name: font.family, file: font.file, size: kb(big), most: kb(THEME_FONT_MAX_BYTES) }))); continue }
    if (!file) { checks.push(no(zipped ? t('Its font “{{name}}” isn’t in the package ({{file}}).', { name: font.family, file: font.file }) : t('Its font “{{name}}” isn’t in the package ({{file}}): a theme with fonts has to be a package.', { name: font.family, file: font.file }))); continue }
    // WOFF2 and nothing else: the browser checks a font before using it, and this is the format it checks hardest.
    if (!(file[0] === 0x77 && file[1] === 0x4f && file[2] === 0x46 && file[3] === 0x32)) { checks.push(no(t('{{file}} isn’t a WOFF2 font.', { file: font.file }))); continue }
    out.fonts.set(font.file, file)
    fontBytes += file.length
  }
  if (theme.fonts?.length && out.fonts.size === theme.fonts.length) {
    const line = yes(t('{{count}} fonts inside the package, {{size}} KB', { count: out.fonts.size, size: Math.round(fontBytes / 1024), defaultValue_one: '{{count}} font inside the package, {{size}} KB' }))
    FONTS_LINE.add(line)
    checks.push(line)
  }
  const noCode = yes(t('No code, and nothing loaded from elsewhere'))
  NO_CODE_LINE.add(noCode)
  checks.push(noCode)
  return { theme: checks.every((c) => c.ok) ? theme : null, fonts: out.fonts, checks, bytes: data.length }
}

/**
 * readThemeUpload, then every font it kept decoded and encoded again (lib/fontRecode.ts): what's stored and served is
 * the re-encoded font, and one that doesn't survive refuses the package. Every upload goes through here: an Admin's
 * install, a server's theme, a theme in an imported server archive.
 */
export async function checkThemeUpload(data: Buffer, opts: UploadFor & { account?: string } = {}): Promise<ReadPackage> {
  const read = await readThemeUpload(data, opts)
  if (!read.theme || !read.fonts.size) return read
  const names = [...read.fonts.keys()]
  // FontsBusy (lib/fontRecode.ts) goes up to the route, which answers 503 with Retry-After
  const recoded = await recodeFonts(names.map((n) => read.fonts.get(n)!), { account: opts.account })
  const fonts = new Map<string, Buffer>()
  const failed: string[] = []
  names.forEach((n, i) => { const r = recoded[i]; if (r.ok) fonts.set(n, r.bytes); else failed.push(n) })
  if (!failed.length) {
    // Said beside the fonts line: what's kept is the re-encoded font
    const t = opts.t ?? inEnglish
    const fontsLine = read.checks.find((c) => FONTS_LINE.has(c))
    // (the fonts line said again as a whole sentence, re-encoded: never words added to a translated one)
    const checks = read.checks.map((c) => (c === fontsLine ? { ...c, text: t('{{count}} fonts inside the package, {{size}} KB, decoded and encoded again', { count: read.fonts.size, size: Math.round([...read.fonts.values()].reduce((n, b) => n + b.length, 0) / 1024), defaultValue_one: '{{count}} font inside the package, {{size}} KB, decoded and encoded again' }) } : c))
    return { ...read, fonts, checks }
  }
  const t = opts.t ?? inEnglish
  const family = (file: string) => read.theme!.fonts?.find((f) => f.file === file)?.family ?? file
  const noCode = yes(t('No code, and nothing loaded from elsewhere'))
  NO_CODE_LINE.add(noCode)
  const checks = [...read.checks.filter((c) => !FONTS_LINE.has(c) && !NO_CODE_LINE.has(c)),
    ...failed.map((f) => no(t('Its font “{{name}}” ({{file}}) isn’t a usable WOFF2 font: it didn’t come through being decoded and encoded again.', { name: family(f), file: f }))),
    noCode]
  return { ...read, theme: null, fonts: new Map(), checks }
}

/** A font's path in a package */
const FONT_FILE = /^fonts\/[a-z0-9][a-z0-9._-]{0,60}\.woff2$/
/** The most fonts an Admin's install carries (the theme format's own limit) */
const THEME_FONTS_MOST = 6
/** Families a theme's font may not take: the browser's generic ones, and Slandr's own faces (the client's fonts.css) */
const GENERIC_FAMILIES = ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', 'inherit', 'initial', 'unset', 'revert', 'default']
const RESERVED_FAMILIES = new Set([...GENERIC_FAMILIES, 'newsreader', 'public sans'])
function tooManyFonts(t: Translate, n: number, most: number, server: boolean) {
  return server
    ? t('It carries {{count}} fonts; a server’s theme carries {{most}} at the most.', { count: n, most })
    : t('It carries {{count}} fonts; a theme carries {{most}} at the most.', { count: n, most })
}

/** Where an installed theme's font is served from. */
export const fontUrl = (themeId: string, file: string) => `/api/themes/${themeId}/${file}`
export const fontKey = (themeId: string, file: string) => `themes/${themeId}/${file.slice('fonts/'.length)}`
