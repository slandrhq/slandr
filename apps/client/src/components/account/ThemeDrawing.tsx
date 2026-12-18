import { useEffect } from 'react'
import { backdropCss, fixesAccent, type Accent, type ThemeFile } from '@slandr/shared'
import { ACCENT_COLORS } from '../../lib/brand'
import { aliasFamilies, fontAliases, fontFaces } from '../../lib/themeFonts'

// A theme drawn small (0.7.7, Appearance's cards; 0.9.13, Home's Themes card too): the app's side, two lines of
// talk and a button, in the theme's own colors. These are the one place with literal colors: a drawing of Dark
// must be dark whatever the page wears. A theme file's backdrop is drawn behind the drawing at rest (0.9.13), with the
// chat and the channel list as solid over it as the file asks, the way the app draws them.
// `display` (0.9.18, part ten; asks 16): "Aa" at the drawing's top right in the theme's heading face, its weight and case
export type Look = { bg: string; side: string; line: string; ink: string; accent: string; backdrop?: { image: string; page: string; side: string }; display?: { family: string; weight: number; upper: boolean } }
// The "Aa" a drawing shows its heading face with: a sample of letters, not a word
const SAMPLE = { upper: 'AA', lower: 'Aa' } // i18n-english: a type sample
/** The app's own heading face, for Light, Dark and Midnight */
const OWN_DISPLAY = { family: "'Newsreader', Georgia, serif", weight: 600, upper: false } // i18n-english: font names
const LOOKS: Record<'light' | 'dark' | 'midnight', Omit<Look, 'accent'>> = {
  light: { bg: '#f6f3ec', side: '#f0ece2', line: '#e0d9ca', ink: '#23211d' },
  dark: { bg: '#1f1f1f', side: '#181818', line: '#303030', ink: '#d4d4d4' },
  midnight: { bg: '#07070A', side: '#0D0D11', line: '#23232C', ink: '#F3F2F7' },
}
type Base = keyof typeof LOOKS
const baseOf = (base: string): Base => (base in LOOKS ? (base as Base) : 'light')

/** A built-in theme's look, with the accent's shade for it. */
export const builtInLook = (id: Base, accent: Accent): Look => ({ ...LOOKS[id], accent: ACCENT_COLORS[accent][id], display: OWN_DISPLAY })

/** A theme file's look: its own tokens over its base theme's. */
// `mine`: "Use my accent" is on (0.9.18, 5d), so a theme that sets the whole accent is drawn in yours, as it will be worn
export function fileLook(file: ThemeFile, accent: Accent, mine = false): Look {
  const base = LOOKS[baseOf(file.base)]
  const rgb = (name: keyof ThemeFile['tokens'], fallback: string) => (file.tokens[name] ? `rgb(${file.tokens[name]})` : fallback)
  // Over a backdrop the page and the channel list are washes of their colour, as solid as the file says (a token the file leaves out is its base's, washed the same)
  const triple = (hex: string | undefined) => (hex ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ') : undefined)
  const wash = (name: 'paper' | 'sidebar', solid: number, fallback: string | undefined) => { const c = file.tokens[name] ?? triple(fallback); return c ? `rgb(${c} / ${solid / 100})` : 'transparent' }
  const b = file.backdrop
  // A reader's accent, in the theme's own shade of it where it names one (format 6): the color the card will be worn in
  const shade = file.accents?.[accent]?.accent
  const readers = shade ? `rgb(${shade})` : ACCENT_COLORS[accent][baseOf(file.base)]
  return { bg: rgb('paper', base.bg), side: rgb('sidebar', base.side), line: rgb('line', base.line), ink: rgb('ink', base.ink), accent: mine && fixesAccent(file) ? readers : rgb('accent', readers),
    backdrop: b ? { image: backdropCss(b), page: wash('paper', b.paper, base.bg), side: wash('sidebar', b.sidebar, base.side) } : undefined,
    display: { family: aliasFamilies(file.tokens['font-display'], fontAliases(file)) ?? OWN_DISPLAY.family, weight: file.display?.weight ?? OWN_DISPLAY.weight, upper: file.display?.case === 'upper' } }
}

/**
 * The fonts of themes drawn on cards (0.9.18, part ten): a package's fonts are declared on the page only while it's
 * worn, so a card's "Aa" would fall back to another face. Declared here once each, from the checked values; the
 * browser fetches a face only when something shows it.
 */
const declared = new Set<string>()
export function useCardFonts(files: (ThemeFile | null | undefined)[]) {
  const key = files.map((f) => (f?.package && f.fonts?.length ? f.package : '')).join(' ')
  useEffect(() => {
    let css = ''
    for (const f of files) {
      if (!f?.package || !f.fonts?.length || declared.has(f.package)) continue
      declared.add(f.package)
      // Under the package's own names (lib/themeFonts.ts): a card's font never stands in for the app's or another theme's
      css += fontFaces(f) + '\n'
    }
    if (!css) return
    const el = document.getElementById('theme-card-fonts') ?? document.head.appendChild(Object.assign(document.createElement('style'), { id: 'theme-card-fonts' }))
    el.textContent += css
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the packages
  }, [key])
}

/**
 * The drawing, `h` tall (84 on Appearance's cards, 48 on Home's). The page's
 * own border around it, so Dark on a dark page still has an edge. With no
 * look: System, half light and half dark.
 */
export function ThemeDrawing({ look, h = 84, className = '' }: { look: Look | null; h?: number; className?: string }) {
  const k = h / 84
  const px = (n: number) => Math.round(n * k * 10) / 10
  if (!look) return (
    <span aria-hidden="true" className={`swatch flex overflow-hidden rounded-10 border border-edge ${className}`} style={{ height: h }}>
      <span className="flex flex-1 items-center justify-center" style={{ background: LOOKS.light.bg, color: '#605a4e' }}>
        <svg width={px(22)} height={px(22)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      </span>
      <span className="flex flex-1 items-center justify-center" style={{ background: LOOKS.midnight.bg, color: '#A9A7B5' }}>
        <svg width={px(22)} height={px(22)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>
      </span>
    </span>
  )
  return (
    <span aria-hidden="true" className={`swatch relative flex overflow-hidden rounded-10 border border-edge ${className}`} style={{ height: h, backgroundColor: look.bg, backgroundImage: look.backdrop?.image }}>
      {look.display && h >= 48 && (
        <span className="pointer-events-none absolute leading-none" style={{ top: px(7), right: px(9), color: look.ink, fontFamily: look.display.family, fontWeight: look.display.weight, fontSize: px(17), opacity: 0.85 }}>{look.display.upper ? SAMPLE.upper : SAMPLE.lower}</span>
      )}
      <span className="shrink-0 border-r" style={{ width: px(34), background: look.backdrop?.side ?? look.side, borderColor: look.line, padding: `${px(8)}px ${px(5)}px` }}>
        <span className="block rounded-3" style={{ height: px(9), marginBottom: px(5), background: look.accent }} />
        <span className="block rounded-sm opacity-50" style={{ height: px(4), width: px(18), marginBottom: px(4), background: look.ink }} />
        <span className="block rounded-sm opacity-50" style={{ height: px(4), width: px(22), background: look.ink }} />
      </span>
      <span className="flex flex-1 flex-col justify-end" style={{ gap: px(6), padding: `${px(10)}px ${px(8)}px`, background: look.backdrop?.page }}>
        <span className="flex items-center" style={{ gap: px(5) }}><span className="rounded-full bg-[#e9a48f]" style={{ width: px(12), height: px(12) }} /><span className="rounded-sm opacity-80" style={{ height: px(5), width: '60%', background: look.ink }} /></span>
        <span className="flex items-center" style={{ gap: px(5) }}><span className="rounded-full bg-[#b9a5f2]" style={{ width: px(12), height: px(12) }} /><span className="rounded-sm opacity-80" style={{ height: px(5), width: '45%', background: look.ink }} /></span>
        <span className="flex justify-end rounded border" style={{ height: px(12), padding: px(2), borderColor: look.line }}><span className="rounded-sm" style={{ width: px(14), background: look.accent }} /></span>
      </span>
    </span>
  )
}
