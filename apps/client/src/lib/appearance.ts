import i18n from 'i18next'
import { reportThemeToShell } from './desktop'
import { devicePref, onDevice, onDevicePrefs, setDevicePref, type AppearanceFields } from './devicePrefs'
import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { AnimatedAvatars, AnimatedImages, Accents, CallPeoplePlaces, DEFAULT_APPEARANCE, DarkThemes, Motions, THEME_PROPERTIES, THEME_TEXTURES, ThemeFileSchema, fixesAccent, themeAccentProperties, themeCodeProperties, themeProperties, isDarkTheme, type Accent, type AnimatedAvatarsSetting, type AnimatedImagesSetting, type CallPeoplePlace, type DarkTheme, type Density, type MotionSetting, type Theme, type ThemeBase, type ThemeFile } from '@slandr/shared'
import { ACCENT_COLORS, markSvg } from './brand'
import { accentShade } from './accentShade'
import { aliasThemeFonts, fontFaces } from './themeFonts'

export interface Appearance {
  theme: Theme
  // What System uses on a dark device (0.7.7)
  darkTheme: DarkTheme
  accent: Accent
  density: Density
  // Animated images (0.7.7); null: from the device's reduced-motion setting
  animatedImages: AnimatedImagesSetting | null
  // Animated avatars: like other images, or only while their person talks
  animatedAvatars: AnimatedAvatarsSetting
  // Your own theme file (0.8.0), shown when theme is 'custom'
  custom: ThemeFile | null
  // Your accent over a theme's (0.9.8)
  accentOverTheme: boolean
  // In a call, the others beside a share (or the speaker) or under it (0.9.13); 'auto' is wherever leaves the picture bigger
  callPeoplePlace: CallPeoplePlace
  // How much moves (0.9.13); null: from the device's reduced-motion setting, until a choice is made
  motion: MotionSetting | null
}

const KEY = 'slandr:appearance'
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
const lessMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
let current: Appearance = { ...DEFAULT_APPEARANCE, animatedImages: null, animatedAvatars: 'same', custom: null, accentOverTheme: false, callPeoplePlace: 'auto', motion: null }
// A theme file being tried in Appearance (0.9.8): on the page only, never remembered or sent.
let trial: ThemeFile | null = null
/**
 * A server's own theme on screen (0.9.18, part ten; lib/serverThemes.ts): inside a server that wears one, the page
 * wears it over your own, with its own accent (asks 1); null everywhere else. Never remembered as your look: the next
 * load starts from yours (inside a server, public/appearance.js puts the server's on from its own copy).
 */
export interface PlaceTheme { key: string; base: ThemeBase; file: ThemeFile | null }
let place: PlaceTheme | null = bootPlace()
/**
 * Loaded inside a server that wears a theme: its look as lib/serverThemes.ts last kept it, so the app's first drawing
 * (once the session is known, before what each server wears is asked again) keeps what public/appearance.js put on.
 */
function bootPlace(): PlaceTheme | null {
  try {
    const path = window.location.pathname
    const at = /\/settings(\/|$)/.test(path) ? null : path.match(/^\/channels\/([0-9a-f-]{36})(\/|$)/) ?? path.match(/^\/servers\/([0-9a-f-]{36})\/(search|media|events|welcome)$/)
    // For the kind of theme this account is drawn in now (its own, as the first script resolved it)
    const both = at ? JSON.parse(localStorage.getItem('slandr:places') ?? '{}')?.[at[1]] : null
    const kept = both?.[document.documentElement.dataset.ownKind === 'dark' ? 'dark' : 'light']
    if (!kept?.key || !['light', 'dark', 'midnight'].includes(kept.base)) return null
    const file = kept.file ? ThemeFileSchema.safeParse(kept.file) : null
    if (file && !file.success) return null
    return { key: kept.key, base: kept.base, file: file?.data ?? null }
  } catch {
    return null
  }
}
const listeners = new Set<() => void>()

/** What "System" means on this device right now. */
export const deviceTheme = () => (media?.matches ? 'dark' : 'light')

/** Your saved appearance, from the session (nulls mean the defaults). */
export function appearanceOf(user: { theme?: string | null; darkTheme?: string | null; accent?: string | null; density?: string | null; animatedImages?: string | null; animatedAvatars?: string | null; customTheme?: string | null; accentOverTheme?: boolean | null; callPeoplePlace?: string | null; motion?: string | null } | null): Appearance {
  const custom = parseTheme(user?.customTheme)
  return {
    // 'custom' without a file (the file was removed elsewhere) means System.
    theme: user?.theme === 'custom' && !custom ? 'system' : (user?.theme as Theme) ?? DEFAULT_APPEARANCE.theme,
    custom,
    accentOverTheme: user?.accentOverTheme === true,
    callPeoplePlace: CallPeoplePlaces.includes(user?.callPeoplePlace as CallPeoplePlace) ? (user!.callPeoplePlace as CallPeoplePlace) : 'auto',
    motion: Motions.includes(user?.motion as MotionSetting) ? (user!.motion as MotionSetting) : null,
    darkTheme: DarkThemes.includes(user?.darkTheme as DarkTheme) ? (user!.darkTheme as DarkTheme) : DEFAULT_APPEARANCE.darkTheme,
    animatedImages: AnimatedImages.includes(user?.animatedImages as AnimatedImagesSetting) ? (user!.animatedImages as AnimatedImagesSetting) : null,
    animatedAvatars: AnimatedAvatars.includes(user?.animatedAvatars as AnimatedAvatarsSetting) ? (user!.animatedAvatars as AnimatedAvatarsSetting) : 'same',
    // An accent no longer offered (Rose, before the brand kit) is the default.
    accent: Accents.includes(user?.accent as Accent) ? (user!.accent as Accent) : DEFAULT_APPEARANCE.accent,
    density: (user?.density as Density) ?? DEFAULT_APPEARANCE.density,
  }
}

const APPEARANCE_FIELDS = ['theme', 'darkTheme', 'accent', 'density', 'animatedImages', 'animatedAvatars', 'customTheme', 'accentOverTheme', 'callPeoplePlace', 'motion'] as const

/**
 * The appearance to show: in the desktop app the one kept on this computer
 * (the account's the first time, so nothing changes on day one), else the
 * account's.
 */
export function effectiveAppearance(user: Parameters<typeof appearanceOf>[0]): Appearance {
  if (!onDevice) return appearanceOf(user)
  const stored = devicePref('appearance')
  if (stored) return deviceAppearance(stored)
  if (user) {
    const seed: AppearanceFields = {}
    for (const k of APPEARANCE_FIELDS) (seed as Record<string, unknown>)[k] = user[k] ?? null
    // The account wearing one of this instance's themes: it's kept for this instance, not for the computer.
    if (parseTheme(seed.customTheme)?.package) Object.assign(seed, { instanceThemes: { [here()]: seed.customTheme }, customTheme: null, theme: 'system' })
    void setDevicePref('appearance', seed)
    return deviceAppearance(seed)
  }
  return appearanceOf(user)
}

// The instance this page is (in the app each instance's pages run under its own origin).
const here = () => window.location.origin

/**
 * The computer's look as this instance's page draws it. A theme an Admin
 * installed is its instance's: it's drawn on that instance's pages and
 * nowhere else, so it can't be carried to another instance. The rest
 * (the built-in theme, the accent, a theme file of your own) is the
 * computer's and is the same everywhere.
 */
function deviceAppearance(stored: AppearanceFields): Appearance {
  const mine = stored.instanceThemes?.[here()]
  if (mine && parseTheme(mine)) return appearanceOf({ ...stored, theme: 'custom', customTheme: mine })
  // A copy kept by an app from before this, when an instance's theme went on the whole computer:
  // not drawn until the instance it came from claims it (settleInstanceTheme).
  return appearanceOf(parseTheme(stored.customTheme)?.package ? { ...stored, customTheme: null } : stored)
}

/**
 * The desktop app: a change kept on this computer and shown at once; the
 * account isn't touched. Picking a theme (a built-in one, or a file of your
 * own) takes this instance's theme off here.
 */
export async function saveAppearanceOnDevice(change: AppearanceFields) {
  const next = { ...(devicePref('appearance') ?? {}), ...change }
  if ('theme' in change && next.instanceThemes?.[here()]) next.instanceThemes = without(next.instanceThemes, here())
  applyAppearance(deviceAppearance(next))
  await setDevicePref('appearance', next)
}
const without = (themes: Record<string, string>, origin: string) => Object.fromEntries(Object.entries(themes).filter(([o]) => o !== origin))

/** The desktop app: wear one of this instance's themes, on this instance's pages only. */
export async function wearInstanceThemeOnDevice(theme: ThemeFile) {
  const stored = devicePref('appearance') ?? {}
  const next = { ...stored, instanceThemes: { ...(stored.instanceThemes ?? {}), [here()]: JSON.stringify(theme) } }
  applyAppearance(deviceAppearance(next))
  await setDevicePref('appearance', next)
}

/** The desktop app: take this instance's theme off, leaving the computer's own look. */
export async function takeOffInstanceThemeOnDevice() {
  const stored = devicePref('appearance') ?? {}
  if (!stored.instanceThemes?.[here()]) return
  const next = { ...stored, instanceThemes: without(stored.instanceThemes, here()) }
  applyAppearance(deviceAppearance(next))
  await setDevicePref('appearance', next)
}

/** A theme this instance stopped offering, to say so once: its name, or null. */
export const useThemeGone = create<{ name: string | null }>(() => ({ name: null }))

/**
 * The desktop app, once signed in: the theme kept for this instance is
 * checked against what the instance offers now. Removed or turned off, the
 * computer's own look comes back and the page says so; changed, the new
 * values are taken. And a copy from an app before this one, kept for the
 * whole computer, moves to the instance that offers it.
 */
export async function settleInstanceTheme(offeredHere: () => Promise<{ id: string; theme: ThemeFile }[]>) {
  if (!onDevice) return
  const before = devicePref('appearance')
  if (!before?.instanceThemes?.[here()] && !parseTheme(before?.customTheme)?.package) return
  let offered: { id: string; theme: ThemeFile }[]
  try { offered = await offeredHere() } catch { return } // not signed in, or no answer: nothing is decided
  const stored = devicePref('appearance') ?? {}
  const next: AppearanceFields = { ...stored, instanceThemes: { ...(stored.instanceThemes ?? {}) } }
  const themes = next.instanceThemes!
  let gone: string | null = null
  const old = parseTheme(stored.customTheme)
  if (old?.package && offered.some((t) => t.id === old.package)) {
    themes[here()] ??= stored.customTheme!
    next.customTheme = null
    if (next.theme === 'custom') next.theme = 'system'
  }
  const mine = parseTheme(themes[here()])
  if (mine) {
    const now = offered.find((t) => t.id === mine.package)
    if (!now) { delete themes[here()]; gone = mine.name }
    else if (canDrawTheme(now.theme)) themes[here()] = JSON.stringify(now.theme)
  }
  if (JSON.stringify(next) === JSON.stringify({ ...stored, instanceThemes: stored.instanceThemes ?? {} })) return
  applyAppearance(deviceAppearance(next))
  await setDevicePref('appearance', next)
  if (gone) useThemeGone.setState({ name: gone })
}

// The app: the computer's look from the start, before any sign-in, and when another instance's page changes it.
if (onDevice) { const stored = devicePref('appearance'); if (stored) queueMicrotask(() => applyAppearance(deviceAppearance(stored))) }
if (onDevice) onDevicePrefs((section) => { if (section === 'appearance') { const stored = devicePref('appearance'); if (stored) applyAppearance(deviceAppearance(stored)) } })

/** A theme's properties, and its code in one color where its base's code colors don't read on it (0.9.15) */
// "Use my accent" counts only with a theme that sets all six accent tokens (0.9.18, 5d), the only themes it is offered
// for: left on from an earlier theme, it stripped the accent a later theme sets in part, which the install check had
// measured as that theme's own. A theme's own shade of your accent (format 6, 0.10.0) goes on wherever your accent shows on
// it, so the stored props carry it to the next first paint; <html data-accent> stays the accent you chose.
const pageProperties = (theme: ThemeFile, appearance: Appearance) => {
  const readerAccent = appearance.accentOverTheme && fixesAccent(theme)
  return { ...themeProperties(aliasThemeFonts(theme), { readerAccent }), ...themeAccentProperties(theme, appearance.accent, { readerAccent }), ...themeCodeProperties(theme) }
}
/**
 * A server's theme as the page wears it (0.9.18, part ten): its own accent, whatever yours is (asks 1); where it leaves
 * the accent to you, its shade of yours if it names one (0.10.0)
 */
export const placeProperties = (theme: ThemeFile, accent: Accent = current.accent) => ({ ...themeProperties(aliasThemeFonts(theme)), ...themeAccentProperties(theme, accent), ...themeCodeProperties(theme) })
/** Whether the theme on draws your accent itself in a shade of its own (format 6), lighter or darker: Appearance's line under the accents says so */
export const shadesYourAccent = (theme: ThemeFile | null, appearance: Pick<Appearance, 'accent' | 'accentOverTheme'>) => accentShade(theme, appearance.accent, appearance.accentOverTheme)

/**
 * Going into a server that wears a theme, or out of one (0.9.18, part ten; board 18.72): the page takes the other
 * theme with a short cross-fade, 180 ms (index.css, the root's view transition), where Motion is Full or Calm, and at
 * once where it's Off, the tab is hidden, or the browser can't fade a page.
 */
// The look asked for last, set at once (a cross-fade puts it on a frame later): a quick X, Y, X, or in and straight out,
// is compared with what was asked, never with what's on screen yet, and each fade puts on the latest
let target: PlaceTheme | null = place
export function setPlaceTheme(next: PlaceTheme | null) {
  if ((target?.key ?? null) === (next?.key ?? null)) return
  target = next
  const apply = () => { if ((place?.key ?? null) !== (target?.key ?? null)) { place = target; applyAppearance(current) } }
  const doc = document as Document & { startViewTransition?: (update: () => void) => unknown }
  if (typeof doc.startViewTransition === 'function' && motionOf() !== 'off' && document.visibilityState === 'visible' && document.body) {
    try { doc.startViewTransition(apply); return } catch { /* a browser that refuses it: at once */ }
  }
  apply()
}
/** Whether a server's theme is on screen now (Appearance's accent line says so) */
export const placeOnScreen = () => place !== null

// Japanese (0.9.20): a theme's fonts have no Japanese, so with the page in Japanese the system's Japanese faces go after
// them, before the generic family (index.css does the same for Slandr's own), and a monospace theme still draws Japanese
// in a Japanese face rather than whatever the system falls back to
const JAPANESE_SANS = `'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Yu Gothic', Meiryo, 'Noto Sans CJK JP', 'Noto Sans JP'` // i18n-english: font names
const JAPANESE_SERIF = `'Hiragino Mincho ProN', 'Yu Mincho', 'Noto Serif CJK JP'` // i18n-english: font names
const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|math|emoji|fangsong)$/i
function withJapanese(name: string, value: string) {
  if ((name !== '--font-sans' && name !== '--font-display') || typeof document === 'undefined' || document.documentElement.lang !== 'ja') return value
  const families = value.split(',').map((f) => f.trim()).filter(Boolean)
  const generic = families.findIndex((f) => GENERIC.test(f))
  const japanese = name === '--font-display' ? JAPANESE_SERIF : JAPANESE_SANS
  return generic < 0 ? [...families, japanese].join(', ') : [...families.slice(0, generic), japanese, ...families.slice(generic)].join(', ')
}
// …and when the page's language moves into or out of Japanese, a theme's fonts are put on again
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  let wasJapanese = document.documentElement.lang === 'ja'
  new MutationObserver(() => {
    const japanese = document.documentElement.lang === 'ja'
    if (japanese === wasJapanese) return
    wasJapanese = japanese
    applyAppearance(current)
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
}

/**
 * Put an appearance on the page (<html data-theme data-accent data-density>)
 * and remember it for the next load, before sign-in is known (index.html).
 */
export function applyAppearance(appearance: Appearance) {
  // Choosing a theme ends a trial; an accent or a density doesn't, so a file can be tried with each.
  if (trial && (appearance.theme !== current.theme || JSON.stringify(appearance.custom) !== JSON.stringify(current.custom))) trial = null
  current = appearance
  const root = document.documentElement
  const kept = appearance.theme === 'custom' ? appearance.custom : null
  // A server's theme (0.9.18, part ten) over your own while you're inside it; a trial over both
  const placed = !trial && place ? place : null
  const custom = trial ?? (placed ? placed.file : kept)
  root.dataset.theme = custom ? custom.base : placed ? placed.base : appearance.theme === 'system' ? (deviceTheme() === 'dark' ? appearance.darkTheme : 'light') : appearance.theme === 'custom' ? 'light' : appearance.theme
  // Light or dark, whichever theme it is (0.9.21): the Plugin API's designated attribute, so a plugin's own styles needn't
  // know Slandr's theme names (public/appearance.js sets it too, before anything draws)
  root.dataset.scheme = isDarkTheme(root.dataset.theme) ? 'dark' : 'light'
  // A theme's values go on as inline properties over the base theme's:
  // its tokens, and (format 2) its corners, backdrop, glow and display type.
  const props = custom ? (placed ? placeProperties(custom, appearance.accent) : pageProperties(custom, appearance)) : {}
  for (const name of THEME_PROPERTIES) {
    if (props[name]) root.style.setProperty(name, withJapanese(name, props[name]))
    else root.style.removeProperty(name)
  }
  setThemeFonts(custom)
  setTileNudge(custom && aliasThemeFonts(custom))
  root.toggleAttribute('data-backdrop', '--backdrop' in props)
  setBackdropStage('--backdrop-1' in props)
  root.toggleAttribute('data-margin', '--backdrop-margin' in props)
  root.toggleAttribute('data-margin-gutter', '--margin-gutter-color' in props)
  // Feed holes down the chat window's sides (format 5): index.css draws them and gives up their room
  root.toggleAttribute('data-feed', '--feed-width' in props)
  // Texture (format 5): the open grounds' tiles are properties like the rest (index.css draws them); the columns' are baked
  root.toggleAttribute('data-texture', '--texture-chat-a' in props || '--texture-home-a' in props)
  root.toggleAttribute('data-texture-chat', '--texture-chat-a' in props)
  root.toggleAttribute('data-texture-home', '--texture-home-a' in props)
  setColumnTexture(custom)
  root.toggleAttribute('data-glow', '--theme-glow' in props)
  // A midnight theme that draws its depth as a plain shadow (format 4's `depth`): index.css, Depth
  root.toggleAttribute('data-depth-shadow', '--depth-shadow' in props)
  root.toggleAttribute('data-display', Object.keys(props).some((k) => k.startsWith('--display-')))
  root.dataset.accent = appearance.accent
  root.dataset.density = appearance.density
  root.dataset.animated = animatedImages(appearance)
  root.dataset.motion = motionOf(appearance)
  setFavicon(appearance.accent, root.dataset.theme as Theme)
  setThemeColor()
  setDepth()
  setGlowSides(custom)
  reportThemeToShell()
  listeners.forEach((l) => l())
  try {
    // With the properties as they were applied, for the script that runs before the page draws
    // (a trial's are left out: the next load starts from what was kept).
    // A server's theme is left out too: it's that server's (lib/serverThemes.ts keeps those apart)
    localStorage.setItem(KEY, JSON.stringify({ ...appearance, props: trial || placed ? (kept ? pageProperties(kept, appearance) : {}) : props }))
  } catch {
    // Private windows can refuse storage; the page still looks right now.
  }
}

/**
 * Depth below (0.9.13): the shadow a list wears where the page stands over it (--sunk, index.css) is drawn a step
 * deeper where the list's ground and the page's are so alike that it would not be seen. Decided from the colours
 * worn, never from a theme's name (a theme cannot set a shadow): what shows at the list's edge is its ground under
 * half of the shadow, and against the page's own colour an edge under 1.1:1 is not seen (Vice's measured 1.03 was
 * not; Midnight's 1.11 was). Measured under --sunk-ref, the strength that line was found with, not the --sunk drawn,
 * so a strength tuned in index.css does not change which themes take the step. A backdrop is left out: it moves,
 * and it is not one colour.
 */
const DEEP_UNDER = 1.1
function setDepth() {
  const root = document.documentElement
  root.removeAttribute('data-depth')
  const style = getComputedStyle(root)
  const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number)
  const paper = rgb(style.getPropertyValue('--paper')), list = rgb(style.getPropertyValue('--sidebar'))
  // "rgb(0 0 0 / .36)", or the accent's on Midnight
  const shade = rgb(style.getPropertyValue('--sunk-ref'))
  if (paper.length < 3 || list.length < 3 || shade.length < 4) return
  const a = shade[3] / 2
  const edge = list.slice(0, 3).map((v, i) => v * (1 - a) + shade[i] * a)
  const lum = ([r, g, b]: number[]) => { const f = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
  const [hi, lo] = [lum(edge), lum(paper)].sort((x, y) => y - x)
  if ((hi + 0.05) / (lo + 0.05) < DEEP_UNDER) root.dataset.depth = 'deep'
}

/**
 * Where depth is a glow (a midnight base that keeps it, index.css, Depth below), the light comes from the brighter
 * side of each seam (0.9.14, decided 2026-10-14): it lies on the darker surface's edge, coming from the
 * seam, and where the two are too alike to tell which is brighter nothing glows and the 1 px line is drawn instead.
 * Three seams: the bar and the page under it (data-glow-bar: down or up; a bar no brighter than its page is lit from
 * below, never given a line), a list and the page beside it (data-glow-list: into-list, into-page or none), and on a
 * phone a page's own bar and the page (data-glow-phone, as the bar).
 * Decided from the colours worn, never from a theme's name. Each ground is its colour at its solidity over what
 * shows through it: the page's colour with a backdrop's layers over it, each layer its colour at its strength
 * (bottom layer first; an average of a grid's lines and a light's middle, which is enough to say which side is
 * brighter), the same picture whether it moves or not. The page is the chat's ground, which wears nothing of its
 * own over the backdrop. Two grounds are too alike under 1.02 to 1: a channel list a step above Midnight's page
 * measures 1.04, and the 1.1 depth is measured with (setDepth) is for whether an edge is seen at all, a different
 * question. A plain shadow (Light, Dark, a midnight theme with a shadow) marks none of this: it is cast by what is
 * raised, whatever its colour.
 */
const GLOW_UNDER = 1.02
function setGlowSides(theme: ThemeFile | null) {
  const root = document.documentElement
  const sides = { glowBar: '', glowList: '', glowPhone: '', glowAside: '' }
  if (root.dataset.theme === 'midnight' && !root.hasAttribute('data-depth-shadow')) {
    const style = getComputedStyle(root)
    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number).slice(0, 3)
    const solid = (name: string, none: number) => { const v = parseFloat(style.getPropertyValue(name)); return Number.isFinite(v) ? v : none }
    const over = (top: number[], a: number, under: number[]) => under.map((v, i) => top[i] * a + v * (1 - a))
    const paper = rgb(style.getPropertyValue('--paper')), list = rgb(style.getPropertyValue('--sidebar'))
    if (paper.length === 3 && list.length === 3) {
      const page = (theme?.backdrop?.layers ?? []).reduceRight((under, l) => over(rgb(l.color), l.strength / 100, under), paper)
      const lum = ([r, g, b]: number[]) => { const f = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
      // Which way the light goes across a seam: from the first side, from the second, or neither
      const way = (one: number[], two: number[], fromOne: string, fromTwo: string) => {
        const [a, b] = [lum(one) + 0.05, lum(two) + 0.05]
        return Math.max(a, b) / Math.min(a, b) < GLOW_UNDER ? 'none' : a > b ? fromOne : fromTwo
      }
      // A bar is lit from the page below unless it is the brighter side itself: where the two are alike (Midnight's bar
      // is its page's own colour) the light still comes up from the page, with no line (decided 2026-10-14: the grey
      // line in Midnight's header goes, and the accent light is cast upward as Grid's is)
      const barWay = (bar: number[]) => (way(bar, page, 'down', 'up') === 'down' ? 'down' : 'up')
      // The app's bar and a page's sticky bar wear the page's colour over the page; a channel's own bar (the phone's)
      // the page's colour as solid as a theme's backdrop says, and nothing without one
      sides.glowBar = barWay(over(paper, solid('--paper-solid', 1), page))
      sides.glowList = way(over(list, solid('--sidebar-solid', 1), page), page, 'into-page', 'into-list')
      sides.glowPhone = barWay(over(paper, solid('--header-solid', 0), page))
      // The column at the right (members, a thread, pins) and the chat beside it: its edge is lit like a list's, at the
      // same strength, from whichever side is brighter (2026-10-14: its glow felt weaker than the
      // others while it wore the far lift's thinner glow under a black shadow)
      const aside = rgb(style.getPropertyValue('--aside'))
      if (aside.length === 3) sides.glowAside = way(over(aside, solid('--aside-solid', 1), page), page, 'into-page', 'into-aside')
    }
  }
  for (const [key, value] of Object.entries(sides)) {
    if (value) root.dataset[key] = value
    else delete root.dataset[key]
  }
}

/**
 * The browser's and the installed app's bar (a phone's status bar): the
 * page's own background, so it follows the theme. Replaces index.html's
 * guesses from the device's theme.
 */
function setThemeColor() {
  const color = `rgb(${getComputedStyle(document.documentElement).getPropertyValue('--paper').trim().split(/\s+/).join(', ')})`
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  metas.forEach((m, i) => { if (i > 0) m.remove() })
  const meta = metas[0] ?? document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'theme-color' }))
  meta.removeAttribute('media')
  meta.content = color
}

/**
 * A server icon's letters are lowered to look centered in their tile
 * (ServerTile), and how far belongs to the font: 0.13em suits Newsreader,
 * set by eye, and left every theme's own display font too low. A theme
 * that names a display font has that font measured instead, once it's
 * loaded: where the middle of a capital sits in a line of the tile's kind.
 * `--tile-nudge` carries it; without one the tile keeps Newsreader's.
 */
const NUDGE_KEY = 'slandr:tile-nudge'
let nudged = ''
function setTileNudge(theme: ThemeFile | null) {
  const root = document.documentElement
  const family = theme?.tokens['font-display']
  if (!family) { nudged = ''; return root.style.removeProperty('--tile-nudge') }
  const weight = theme.display?.weight ?? 600
  // The letters of the usual tile (40 px) as they are drawn: 22 px, times the theme's display size.
  const size = Math.round(22 * (theme.display?.size ?? 100)) / 100
  const key = `${weight} ${size}px ${family}`
  if (key === nudged) return
  nudged = key
  // Until it's measured: what it measured last time here, or no nudge, nearer the mark for most fonts than Newsreader's.
  let known: string | null = null
  try { const kept = JSON.parse(localStorage.getItem(NUDGE_KEY) ?? 'null'); if (kept?.key === key && typeof kept.nudge === 'string') known = kept.nudge } catch { /* no storage: it's measured again */ }
  root.style.setProperty('--tile-nudge', known ?? '0em')
  void document.fonts.load(`${weight} ${size}px ${family}`).catch(() => []).then(() => {
    if (nudged !== key || !document.body) return
    const nudge = capitalNudge(family, weight, size)
    if (nudge === null) return
    root.style.setProperty('--tile-nudge', nudge)
    try { localStorage.setItem(NUDGE_KEY, JSON.stringify({ key, nudge })) } catch { /* as above */ }
  })
}
/** How far down a capital has to move to sit in the middle of a line as tall as its font size, in em. */
function capitalNudge(family: string, weight: number, size: number): string | null {
  // The baseline, from the page itself and at the size the letters are drawn, since a browser puts it on a
  // whole pixel (at 22 px that moves it by up to a twentieth of an em): an empty inline box sits on it.
  const line = document.createElement('div')
  Object.assign(line.style, { position: 'absolute', left: '-9999px', top: '0', visibility: 'hidden', whiteSpace: 'nowrap', fontFamily: family, fontWeight: String(weight), fontSize: `${size}px`, lineHeight: '1' })
  const mark = document.createElement('i')
  Object.assign(mark.style, { display: 'inline-block', width: '0', height: '0', verticalAlign: 'baseline' })
  line.append('H', mark)
  document.body.append(line)
  const baseline = (mark.getBoundingClientRect().top - line.getBoundingClientRect().top) / size
  line.remove()
  // A capital's ink, drawn and looked at (what a browser reports of a glyph's box differs between engines):
  // its top above the baseline and its foot, which a pixel face may keep clear of it.
  const paper = Object.assign(document.createElement('canvas'), { width: 160, height: 260 })
  const pen = paper.getContext('2d', { willReadFrequently: true })
  if (!pen) return null
  pen.font = `${weight} 100px ${family}`
  pen.fillText('H', 20, 180)
  const dots = pen.getImageData(0, 0, paper.width, paper.height).data
  let top = -1, foot = -1
  for (let y = 0; y < paper.height; y++) for (let x = 0; x < paper.width; x++) if (dots[(y * paper.width + x) * 4 + 3] > 127) { if (top < 0) top = y; foot = y; break }
  if (top < 0 || !(baseline > 0)) return null
  const middle = (180 - (top + foot + 1) / 2) / 100
  // The line's middle is half an em down; the capital's is `middle` above the baseline.
  return `${Math.max(-0.3, Math.min(0.3, Math.round((0.5 - (baseline - middle)) * 100) / 100))}em`
}

/**
 * A backdrop that moves (0.9.8) is drawn on sheets behind the app, one a
 * layer (index.css's .theme-backdrop); a still one stays the page's own
 * background, as it always was. Until this runs, the page shows the
 * backdrop at rest, which is the same picture.
 */
function setBackdropStage(moves: boolean) {
  document.documentElement.toggleAttribute('data-backdrop-moves', moves)
  const stage = document.getElementById('theme-backdrop')
  if (!moves) return stage?.remove()
  if (stage || !document.body) return
  const el = Object.assign(document.createElement('div'), { id: 'theme-backdrop', className: 'theme-backdrop' })
  el.setAttribute('aria-hidden', 'true')
  el.append(document.createElement('i'), document.createElement('i'), document.createElement('i'))
  document.body.prepend(el)
}

/**
 * The columns' texture (format 5). A column's tiles go in its own background,
 * over its colour (index.css, .texture-column), where a layer has no opacity
 * of its own: so each tile is baked here at its strength (its every pixel that
 * much opaque, which is what the strength of a sheet over the page is) and,
 * where the theme softens it, blurred first, around its edges too so it still
 * repeats without a seam. Made once a tile, strength and blur, from the tile
 * this copy of the app ships; until a tile is ready (or if it can't load) the
 * column is plain. A tile that couldn't be made is tried again on the next
 * look and when the device is back online (the installed app doesn't keep the
 * tiles offline), and a baked tile no look wears any more is let go.
 */
const baked = new Map<string, Promise<string | null>>()
let columnsWanted = ''
let columnsTheme: ThemeFile | null = null
const COLUMN_PROPERTIES = ['--texture-columns', '--texture-columns-size', '--texture-columns-blend']
const bakeKey = (l: TextureLayer) => `${l.tile} ${l.strength} ${l.soften ?? 0}`
function setColumnTexture(theme: ThemeFile | null) {
  const root = document.documentElement
  const layers = theme?.texture?.columns ?? []
  const key = JSON.stringify(layers)
  if (key === columnsWanted) return
  columnsWanted = key
  columnsTheme = theme
  // Nothing of the last theme's stays on while this one's tiles are made, or if they can't be
  root.removeAttribute('data-texture-columns')
  for (const name of COLUMN_PROPERTIES) root.style.removeProperty(name)
  letGo(new Set(layers.map(bakeKey)))
  if (!layers.length) return
  void Promise.all(layers.map(bakeTile)).then((urls) => {
    if (columnsWanted !== key) return
    // One missing: the next look, or coming back online, tries again
    if (urls.some((url) => !url)) columnsWanted = ''
    const ready = layers.map((l, i) => ({ l, url: urls[i] })).filter((x) => x.url)
    if (!ready.length) return
    root.style.setProperty('--texture-columns', ready.map((x) => `url("${x.url}")`).join(', '))
    root.style.setProperty('--texture-columns-size', ready.map((x) => `${THEME_TEXTURES[x.l.tile].size}px`).join(', '))
    root.style.setProperty('--texture-columns-blend', ready.map((x) => x.l.blend).join(', '))
    root.setAttribute('data-texture-columns', '')
  })
}
/** The baked tiles no look wants now: out of the cache, and their pictures freed once made (nothing draws them any more). */
function letGo(keep: Set<string>) {
  for (const [key, made] of baked) {
    if (keep.has(key)) continue
    baked.delete(key)
    void made.then((url) => url && URL.revokeObjectURL(url))
  }
}
window.addEventListener('online', () => { if (!columnsWanted && columnsTheme) setColumnTexture(columnsTheme) })
type TextureLayer = NonNullable<NonNullable<ThemeFile['texture']>['columns']>[number]
function bakeTile(l: TextureLayer): Promise<string | null> {
  const key = bakeKey(l)
  let made = baked.get(key)
  if (!made) {
    made = (async () => {
      const img = new Image()
      img.src = `/textures/${l.tile}.png`
      await img.decode()
      const n = THEME_TEXTURES[l.tile].size
      const paper = Object.assign(document.createElement('canvas'), { width: n, height: n })
      const pen = paper.getContext('2d', { willReadFrequently: true })
      if (!pen) return null
      pen.drawImage(img, 0, 0, n, n)
      const dots = pen.getImageData(0, 0, n, n)
      const grey = new Float32Array(n * n)
      for (let i = 0; i < n * n; i++) grey[i] = dots.data[i * 4]
      const soft = l.soften ? blurAround(grey, n, l.soften) : grey
      const alpha = Math.round((255 * l.strength) / 100)
      for (let i = 0; i < n * n; i++) {
        const v = Math.round(soft[i])
        dots.data[i * 4] = dots.data[i * 4 + 1] = dots.data[i * 4 + 2] = v
        dots.data[i * 4 + 3] = alpha
      }
      pen.putImageData(dots, 0, 0)
      const blob = await new Promise<Blob | null>((done) => paper.toBlob(done, 'image/png'))
      return blob ? URL.createObjectURL(blob) : null
    })().catch(() => null)
    const mine = made
    // A tile that couldn't be made isn't kept: the next ask makes it again
    void mine.then((url) => { if (!url && baked.get(key) === mine) baked.delete(key) })
    baked.set(key, made)
  }
  return made
}
/** A Gaussian blur of `px` (as CSS's blur() means it, the standard deviation) across a square tile, wrapping at its edges. */
function blurAround(grey: Float32Array, n: number, px: number): Float32Array {
  const reach = Math.ceil(px * 3)
  const weights = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * px * px)))
  const total = weights.reduce((a, b) => a + b, 0)
  const pass = (from: Float32Array, across: boolean) => {
    const to = new Float32Array(n * n)
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let sum = 0
      for (let k = -reach; k <= reach; k++) {
        const xx = across ? (x + k + n) % n : x, yy = across ? y : (y + k + n) % n
        sum += from[yy * n + xx] * weights[k + reach]
      }
      to[y * n + x] = sum / total
    }
    return to
  }
  return pass(pass(grey, true), false)
}

/**
 * The fonts of a theme that came from a package an Admin installed
 * (0.9.2): served by this instance, declared here from the checked values.
 */
function setThemeFonts(theme: ThemeFile | null) {
  // Under names of their own (lib/themeFonts.ts), so a font can stand in for nothing but its theme's
  const css = fontFaces(theme)
  let el = document.getElementById('theme-fonts')
  if (!css) return el?.remove()
  if (!el) el = document.head.appendChild(Object.assign(document.createElement('style'), { id: 'theme-fonts' }))
  if (el.textContent !== css) el.textContent = css
}

/** The tab's icon: the mark in your accent, in the shade for the theme. */
function setFavicon(accent: Accent, theme: Theme) {
  const colors = ACCENT_COLORS[accent] ?? ACCENT_COLORS[DEFAULT_APPEARANCE.accent]
  const href = `data:image/svg+xml,${encodeURIComponent(markSvg(theme === 'midnight' ? colors.midnight : theme === 'dark' ? colors.dark : colors.light))}`
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    document.head.appendChild(link)
  }
  link.type = 'image/svg+xml'
  link.href = href
}

/** How animated images play for you (0.7.7): your setting, else Always (When pointed at if your device asks for less motion). */
export const animatedImages = (a: Appearance = current): AnimatedImagesSetting => a.animatedImages ?? (lessMotion?.matches ? 'hover' : 'always')

/**
 * How much moves for you (0.9.13): your Motion choice, else what your device asks for (Off with its
 * reduced-motion setting on, Full without). The page wears it as <html data-motion>, which the
 * stylesheet and lib/media.ts's useMotion read.
 */
export const motionOf = (a: Appearance = current): MotionSetting => a.motion ?? (lessMotion?.matches ? 'off' : 'full')
// Before anyone is signed in the page's first script has set it (public/appearance.js); a copy of that
// script from before 0.9.13 has not.
if (typeof document !== 'undefined' && !document.documentElement.dataset.motion) document.documentElement.dataset.motion = motionOf()

// "System" follows the device live, and so do the defaults for animation and for motion.
media?.addEventListener('change', () => { if (current.theme === 'system') applyAppearance(current) })
lessMotion?.addEventListener('change', () => {
  if (current.motion === null) document.documentElement.dataset.motion = motionOf()
  if (current.animatedImages === null) applyAppearance(current)
})

/** A stored theme file, if it still parses (the format may have moved on). */
function parseTheme(json: string | null | undefined): ThemeFile | null {
  if (!json) return null
  try {
    const parsed = ThemeFileSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Charcoal or black (Dark or Midnight). */
export const isDark = () => isDarkTheme(document.documentElement.dataset.theme)

/**
 * The theme on screen right now ('light' | 'dark' | 'midnight'), re-rendering when it
 * changes. For colors computed in code (role colors on charcoal).
 */
export function useResolvedTheme() {
  return useSyncExternalStore(
    (onChange) => { listeners.add(onChange); return () => { listeners.delete(onChange) } },
    () => document.documentElement.dataset.theme ?? 'light',
  )
}

/**
 * Whether this copy of the client can draw a theme the instance offers. An
 * instance can be ahead of the page (a tab left open across an update) or
 * of the desktop app, which carries its own copy of the client; a theme
 * using something newer than this copy knows can't be drawn here, and
 * putting it on would fall back to System without a word.
 */
export const canDrawTheme = (theme: unknown) => ThemeFileSchema.safeParse(theme).success
/** What to tell someone who picked a theme this copy can't draw. */
export const tooNewTheme = (name: string) => onDevice
  ? i18n.t('{{theme}} needs a newer version of the app than this one. Update the app, then pick it again.', { theme: name })
  : i18n.t('{{theme}} needs a newer version of Slandr than this page has loaded. Reload the page, then pick it again.', { theme: name })

/**
 * Try a theme file on this page without keeping it: it's drawn like a theme
 * in use, and nothing is saved, remembered or sent. Null puts back what
 * was on. Appearance ends a trial when it's left.
 */
export function tryTheme(theme: ThemeFile | null) {
  if (trial === theme) return
  trial = theme
  applyAppearance(current)
}

/** The theme file being tried, if any, re-rendering when it changes. */
export function useThemeTrial() {
  return useSyncExternalStore(
    (onChange) => { listeners.add(onChange); return () => { listeners.delete(onChange) } },
    () => trial,
  )
}

/** Your current appearance choice, re-rendering when it changes. */
export function useAppearance() {
  return useSyncExternalStore(
    (onChange) => { listeners.add(onChange); return () => { listeners.delete(onChange) } },
    () => current,
  )
}
