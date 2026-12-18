import { onDevice } from '../../lib/devicePrefs'
import { useThemePick } from '../../lib/themePick'
import { ThemeDrawing, builtInLook, fileLook, useCardFonts, type Look } from '../../components/account/ThemeDrawing'
import { ServerThemesSection } from '../../components/account/ServerThemesSection'
import { OnThisComputer } from '../../components/account/OnThisComputer'
import { Link } from 'react-router-dom'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { known } from '../../lib/known'

import { Accents, isDarkTheme, type Accent, type AnimatedAvatarsSetting, type AnimatedImagesSetting, type CallPeoplePlace, type DarkTheme, type Density, type MotionSetting, type Theme, type ThemeBase, type ThemeFile, fixesAccent, layerMotion, tk } from '@slandr/shared'
import { authClient } from '../../lib/auth-client'
import { animatedImages, deviceTheme, useAppearance, useResolvedTheme, saveAppearanceOnDevice, shadesYourAccent, tryTheme, useThemeTrial } from '../../lib/appearance'
import { ThemeFileSection } from '../../components/account/ThemeFile'
import { useAuthStore } from '../../stores/authStore'
import { ACCENT_COLORS } from '../../lib/brand'
import { myAvatar } from '../../lib/avatar'
import { rankName } from '../../lib/instanceAccess'
import { useInstanceStore } from '../../stores/instanceStore'
import { ProfileBand } from '../../components/chat/ProfileBand'
import { Switch } from '../../components/ui/Switch'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'
import { MOTIONS } from './Accessibility'
import { HomeCardsSettings } from '../../components/home/HomeCardsSettings'
import { ZOOMS, setZoom, useZoom, zoomLabel, type Zoom } from '../../lib/zoom'

// Each theme's card (0.7.7): a small drawing of the app in it (components/account/ThemeDrawing, Home's Themes card draws the same).
// The built-in themes' names are names, the same in every language (as lib/serverThemes' ownThemeName keeps them);
// System is a choice, not a theme, and is translated
const THEME_NAMES: Record<ThemeBase, string> = { light: 'Light', dark: 'Dark', midnight: 'Midnight' } // i18n-english: the built-in themes' names
const THEMES: { id: Theme; label: string; note: string; base?: 'light' | 'dark' | 'midnight' }[] = [
  { id: 'light', label: THEME_NAMES.light, note: tk('Warm paper, dark text.'), base: 'light' },
  { id: 'dark', label: THEME_NAMES.dark, note: tk('Low-glare charcoal.'), base: 'dark' },
  { id: 'midnight', label: THEME_NAMES.midnight, note: tk('True black, vibrant accents. Kind to OLED screens.'), base: 'midnight' },
  { id: 'system', label: tk('System'), note: tk('Follows your device.') },
]
const DARK_THEMES: { id: DarkTheme; label: string }[] = [
  { id: 'dark', label: THEME_NAMES.dark },
  { id: 'midnight', label: THEME_NAMES.midnight },
]
// Pointing at an image plays it; on a touch screen, pressing and holding.
const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
const ANIMATED: { id: AnimatedImagesSetting; label: string }[] = [
  { id: 'always', label: tk('Always') },
  { id: 'hover', label: coarse ? tk('When touched') : tk('When pointed at') },
  { id: 'never', label: tk('Never') },
]
const AVATARS: { id: AnimatedAvatarsSetting; label: string }[] = [
  { id: 'same', label: tk('Like other images') },
  { id: 'speaking', label: tk('When talking') },
]
const DENSITIES: { id: Density; label: string }[] = [
  { id: 'cozy', label: tk('Cozy') },
  { id: 'compact', label: tk('Compact') },
]
// In a call, where the others sit while a share or the speaker is on stage (0.9.13)
const PLACES: { id: CallPeoplePlace; label: string }[] = [
  { id: 'auto', label: tk('Automatic') },
  { id: 'beside', label: tk('Beside') },
  { id: 'under', label: tk('Under') },
]
// Zoom (0.9.16): the desktop app's own; a browser zooms by itself (lib/zoom.ts says why)
const ZOOM_CHOICES = ZOOMS.map((z) => ({ id: String(z), label: zoomLabel(z) }))
const KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
// Swatches show the shade for the theme on screen (the brand kit's colors).
const ACCENTS = ACCENT_COLORS

// The preview's made-up channel and people: names, the same in every language (drawn as names, data-own)
const sampleChannel = 'chat' // i18n-english: a made-up channel's name

const SAMPLE = [
  { name: 'Mara', color: '#e9a48f', role: '', time: '10:42', text: tk('Morning all. The shared drive is synced again, so the new drawings should be showing up now.') },
  { name: 'Mara', color: '#e9a48f', role: '', time: '10:42', text: tk('Ping me if anything still looks stale.'), grouped: true },
  { name: 'Jonas', color: '#b9a5f2', role: tk('Provost'), time: '10:51', text: tk('Confirmed on my end. Can someone take the Thursday walkthrough?') },
  { name: 'Priya', color: '#86d3c8', role: tk('Provost'), time: '10:58', text: tk('I can take it. Are we booking the room or doing it remotely?') },
  { name: 'Theo', color: '#f0c76e', role: tk('Principal'), time: '11:04', text: tk('Remote, I think. I will drop the link in announcements.'), isNew: true },
]

// (names: options that are names, the built-in themes', drawn as names)
function Segmented<T extends string>({ label, options, value, onPick, names }: { label: string; options: { id: T; label: string }[]; value: T; onPick: (id: T) => void; names?: boolean }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-12 bg-selected p-[3px] col-2:max-w-[34rem]">
      {options.map((o) => (
        <button key={o.id} aria-pressed={value === o.id} onClick={() => onPick(o.id)}
          className={`h-11 flex-1 rounded-9 px-3.5 text-sm md:h-10 ${value === o.id ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>
          {names ? <span data-own="">{o.label}</span> : o.label}
        </button>
      ))}
    </div>
  )
}

/** Your own theme file (0.8.0) as a card: drawn in its own colors, over its base theme's. */
function customCard(file: ThemeFile, accent: Accent, mine: boolean): { label: string; note: string; look: Look } {
  return { label: file.name, note: i18n.t('Your theme file, on {{theme}}', { theme: known(THEME_NAMES, file.base, `${file.base[0].toUpperCase()}${file.base.slice(1)}`) }), look: fileLook(file, accent, mine) }
}

/** A theme to pick: a small drawing of the app in it. */
function ThemeCard({ theme, on, onPick }: { theme: { label: string; note: string; look: Look | null; name?: boolean }; on: boolean; onPick: () => void }) {
  return (
    <button role="radio" aria-checked={on} onClick={onPick}
      className={`glow min-w-0 flex-1 rounded-2xl border-2 bg-surface p-2.5 text-left ${on ? 'border-accent' : 'border-line hover:border-edge'}`}>
      <ThemeDrawing look={theme.look} h={84} />
      <span data-own={theme.name === false ? undefined : ''} className="mt-2.5 block text-[15px] font-semibold">{theme.label}</span>
      {theme.note && <span className="mt-0.5 block text-xs leading-snug text-muted">{theme.note}</span>}
    </button>
  )
}

function NewDivider() {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-2.5 px-5 pb-1 pt-2.5" role="separator" aria-label={t('New messages')}>
      <div className="h-px flex-1 bg-accent" />
      <span className="text-[11px] font-bold uppercase tracking-[.06em] text-accent">{t('New')}</span>
    </div>
  )
}

/**
 * Appearance (5.5): theme, accent, density. Each choice applies at once and
 * is saved to your account, so it follows you to every device.
 */
export function AppearanceSettings() {
  const { t } = useTranslation()
  // A table's choices in the app's language, for Segmented (which draws what it's given)
  const said = <T extends string>(options: { id: T; label: string }[]) => options.map((o) => ({ ...o, label: t(o.label) }))
  const appearance = useAppearance()
  const resolved = useResolvedTheme()
  const trial = useThemeTrial()
  const updateUser = useAuthStore((s) => s.updateUser)
  const user = useAuthStore((s) => s.user)!
  const access = useAuthStore((s) => s.instance)
  const instanceName = useInstanceStore((s) => s.info?.name ?? null)
  // Putting a theme on, and the themes an Admin installed for everyone here (0.9.2): lib/themePick, which Home's Themes card shares (0.9.13)
  const pick = useThemePick()
  const { error, setError, wear, ownFile, offered } = pick
  // Each card's "Aa" in its theme's heading face (0.9.18, part ten; asks 16)
  useCardFonts(offered.map((one) => one.theme))
  // The theme file on screen (yours or the instance's), or one being tried.
  const worn = trial ?? (appearance.theme === 'custom' ? appearance.custom : null)
  // The theme on draws your accent itself in a shade of its own (format 6, 0.10.0): said, since your swatch keeps the color
  // you chose; lighter or darker by the shade against the accent as Slandr draws it on the theme's base
  const shade = shadesYourAccent(worn, appearance)
  const shadeLine = worn && shade
    ? (shade === 'darker' ? t('{{theme}} draws {{accent}} a shade darker, so links read on it.', { theme: worn.name, accent: t(ACCENTS[appearance.accent].name) })
      : t('{{theme}} draws {{accent}} a shade lighter, so links read on it.', { theme: worn.name, accent: t(ACCENTS[appearance.accent].name) }))
    : null

  // Link previews for you (3.21); the instance can turn them off for everyone.
  const previews = useAuthStore((s) => s.user?.linkPreviews ?? true)
  const previewsForAll = useInstanceStore((s) => s.info?.linkPreviews ?? true)
  // Pictures marked Sensitive (0.9.18): blurred until Show, unless they always want them shown
  const showSensitive = useAuthStore((s) => !!s.user?.showSensitive)
  const choose = async (change: Partial<{ theme: Theme; darkTheme: DarkTheme; accent: Accent; density: Density; linkPreviews: boolean; showSensitive: boolean; animatedImages: AnimatedImagesSetting; animatedAvatars: AnimatedAvatarsSetting; accentOverTheme: boolean; callPeoplePlace: CallPeoplePlace; motion: MotionSetting }>) => {
    if ('theme' in change) tryTheme(null) // as above: a theme picked is what you see
    // The desktop app keeps the look on this computer (0.9.7); link previews and sensitive pictures stay with the account.
    if (onDevice && !('linkPreviews' in change) && !('showSensitive' in change)) { await saveAppearanceOnDevice(change); return }
    const before = { theme: appearance.theme, darkTheme: appearance.darkTheme, accent: appearance.accent, density: appearance.density, linkPreviews: previews, showSensitive, animatedImages: appearance.animatedImages, animatedAvatars: appearance.animatedAvatars, accentOverTheme: appearance.accentOverTheme, callPeoplePlace: appearance.callPeoplePlace, motion: appearance.motion }
    updateUser(change) // applies it right away
    setError('')
    const res = await authClient.updateUser(change as Parameters<typeof authClient.updateUser>[0])
    if (res.error) {
      updateUser(before)
      setError(t("That didn't save. Try again."))
    }
  }

  const dark = isDarkTheme(resolved)
  const systemNote = deviceTheme() === 'dark' ? t('Right now your device is dark.') : t('Right now your device is light.')
  const animated = animatedImages(appearance)
  const lessMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const compact = appearance.density === 'compact'
  const zoom = useZoom()

  return (
    <>
    {/* A wide column (0.9.16): the choices take what the preview leaves, the themes four to six across, and the
        preview and the profile card stay in view beside them as the page scrolls */}
    <div className="flex flex-col gap-12 xl:flex-row xl:items-start">
      <div className="xl:w-[400px] xl:shrink-0 col-2:!w-auto col-2:min-w-0 col-2:!flex-1">
        <PageHeader title={t('Appearance')} sub={onDevice ? t('How Slandr looks on this computer.') : t('Saved to your account, so it follows you to every device.')} />
        <OnThisComputer />
        {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

        <section className="mb-7 border-b border-line pb-7">
          <h2 id="theme-label" className={`mb-3 ${sectionHeading}`}>{t('Theme')}</h2>
          <div role="radiogroup" aria-labelledby="theme-label" className="grid grid-cols-2 gap-3 col-2:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
            {THEMES.map((theme) => <ThemeCard key={theme.id} theme={{ label: theme.base ? theme.label : t(theme.label), name: !!theme.base, note: t(theme.note), look: theme.base ? builtInLook(theme.base, appearance.accent) : null }} on={appearance.theme === theme.id} onPick={() => void choose({ theme: theme.id })} />)}
            {ownFile && (
              <ThemeCard theme={customCard(ownFile, appearance.accent, appearance.accentOverTheme)} on={appearance.theme === 'custom'} onPick={() => void choose({ theme: 'custom' })} />
            )}
          </div>
          {offered.length > 0 && (
            <>
              <h3 id="instance-themes-label" className="mb-3 mt-5 text-sm font-semibold">{pick.from}</h3>
              <div role="radiogroup" aria-labelledby="instance-themes-label" className="grid grid-cols-2 gap-3 col-2:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
                {offered.map((one) => (
                  <ThemeCard key={one.id} theme={{ ...customCard(one.theme, appearance.accent, appearance.accentOverTheme), note: pick.noteFor(one) }}
                    on={pick.wearing(one)} onPick={() => void wear(one.id, one.theme)} />
                ))}
              </div>
            </>
          )}
          {appearance.theme === 'system' && (
            <div className="mt-4 rounded-2xl border border-line bg-surface p-3.5 col-2:max-w-[36rem]">
              <div className="mb-2.5 flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold">{t('When your device is dark, use')}</h3>
              </div>
              <Segmented label={t('When your device is dark, use')} options={DARK_THEMES} names value={appearance.darkTheme} onPick={(darkTheme) => void choose({ darkTheme })} />
              <p className="mt-2 text-[13px] text-muted">{systemNote}</p>
            </div>
          )}
        </section>

        {/* A server's own theme (0.9.18, part ten): on the account, in the desktop app too */}
        <ServerThemesSection onError={setError} />

        <section className="mb-7 border-b border-line pb-7">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className={sectionHeading}>{t('Accent')}</h2>
            <span className="text-sm text-muted">{t(ACCENTS[appearance.accent].name)}</span>
          </div>
          <div role="group" aria-label={t('Accent')} className="flex flex-wrap gap-3">
            {Accents.map((id) => {
              const on = appearance.accent === id
              return (
                <button key={id} aria-pressed={on} aria-label={t(ACCENTS[id].name)} title={t(ACCENTS[id].name)} onClick={() => void choose({ accent: id })}
                  className="swatch relative flex h-11 w-11 items-center justify-center rounded-pill"
                  style={{ background: dark ? undefined : ACCENTS[id].light, boxShadow: on ? '0 0 0 3px rgb(var(--paper)), 0 0 0 5px rgb(var(--ink))' : 'none' }}>
                  {/* On Dark and Midnight the disc wears its own accent on the theme on screen, so it is the color a
                      button will be (0.9.13: the kit's shade is no longer the one a button has). Light is drawn as it was. */}
                  {dark ? (
                    <span aria-hidden="true" data-theme={resolved} data-accent={id} className="absolute inset-0 flex items-center justify-center rounded-pill bg-accent text-on-accent">
                      {on && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
                    </span>
                  ) : on && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
                </button>
              )
            })}
          </div>
          <p className="mt-3 text-[13px] text-muted">{t('Each accent has a shade for every theme, so text on it stays readable; Midnight’s are the brightest.')}</p>
          {worn && !fixesAccent(worn) && shadeLine && <p data-accent-shade className="mt-1.5 text-[13px] text-muted">{shadeLine}</p>}
          {worn && fixesAccent(worn) && (
            <div className="mt-4 flex items-center justify-between gap-4 rounded-14 border border-line bg-surface px-4 py-3 col-2:max-w-[40rem]">
              <div className="min-w-0">
                <div id="accent-over-theme-label" className="text-[15px] font-semibold">{t('Use my accent with {{theme}}', { theme: worn.name })}</div>
                <p className="mt-0.5 text-[13px] text-muted">{appearance.accentOverTheme ? t('{{theme}} keeps its colors; its buttons, links and glow take {{accent}}.', { theme: worn.name, accent: t(ACCENTS[appearance.accent].name) }) : t('{{theme}} comes with its own accent. Turn this on to use {{accent}} instead; {{theme}} picked its accent to go with its colors, so not every accent will.', { theme: worn.name, accent: t(ACCENTS[appearance.accent].name) })}</p>
                {shadeLine && <p data-accent-shade className="mt-1 text-[13px] text-muted">{shadeLine}</p>}
              </div>
              <Switch labelledBy="accent-over-theme-label" on={appearance.accentOverTheme} onChange={(accentOverTheme) => void choose({ accentOverTheme })} />
            </div>
          )}
        </section>

        <section>
          <h2 className={`mb-3 ${sectionHeading}`}>{t('Message density')}</h2>
          <Segmented label={t('Message density')} options={said(DENSITIES)} value={appearance.density} onPick={(density) => void choose({ density })} />
          <p className="mt-2.5 text-[13px] text-muted">
            {compact ? t('One line per message, like a chat log. Fits more on screen.') : t('Avatar and name each time someone new speaks.')}
          </p>
        </section>

        {/* Zoom (0.9.16): on this device, not the account (a 4K desk and a laptop want different ones) */}
        <section className="mt-7 border-t border-line pt-7">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className={sectionHeading}>{t('Zoom')}</h2>
            <span className="text-sm text-muted">{t('Kept on this device')}</span>
          </div>
          {onDevice ? (
            <>
              <Segmented label={t('Zoom')} options={ZOOM_CHOICES} value={String(zoom)} onPick={(z) => void setZoom(Number(z) as Zoom)} />
              <p className="mt-2.5 text-[13px] text-muted">{t('The whole app bigger or smaller. {{key}} and + or − change it too, and {{key}} and 0 puts it back to 100%.', { key: KEY })}</p>
            </>
          ) : (
            <p className="text-[13px] text-muted">
              {coarse ? t('Your browser’s own zoom sets how big Slandr is here.') : t('Your browser zooms Slandr: {{key}} and + or − make everything bigger or smaller, and {{key}} and 0 puts it back. The browser keeps it for this site.', { key: KEY })}
              {' '}{t('In the desktop app, Zoom is a choice here.')}
            </p>
          )}
        </section>

        <section className="mt-7 border-t border-line pt-7">
          <h2 className={`mb-3 ${sectionHeading}`}>{t('People during a share')}</h2>
          <Segmented label={t('People during a share')} options={said(PLACES)} value={appearance.callPeoplePlace} onPick={(callPeoplePlace) => void choose({ callPeoplePlace })} />
          <p className="mt-2.5 text-[13px] text-muted">{t('Beside the picture or under it. Automatic picks whichever leaves the picture bigger in this window. Your pick is kept unless it would leave the picture under half that size, and in a short window the people are always at the picture’s left.')}</p>
        </section>

        <section className="mt-7 border-t border-line pt-7">
          <h2 className={`mb-3 ${sectionHeading}`}>{t('Animated images')}</h2>
          <Segmented label={t('Animated images')} options={said(ANIMATED)} value={animated} onPick={(animatedImages) => void choose({ animatedImages })} />
          <p className="mt-2.5 text-[13px] text-muted">
            {t('Avatars, server icons, banners, emoji and GIFs.')}
            {appearance.theme === 'custom' && appearance.custom?.backdrop?.layers.some((l) => layerMotion(l)) && ` ${t("{{theme}}'s backdrop moves only on {{images}}, and with Motion (under Accessibility) on {{motion}}.", { theme: appearance.custom.name, images: t(ANIMATED[0].label), motion: t(MOTIONS[0].label) })}`}
            {appearance.animatedImages === null && lessMotion && ` ${t('Your device asks for less motion, so this started at {{choice}}.', { choice: t(ANIMATED[1].label) })}`}
          </p>
          <h3 className="mb-3 mt-5 text-sm font-semibold">{t('Animated avatars')}</h3>
          <Segmented label={t('Animated avatars')} options={said(AVATARS)} value={appearance.animatedAvatars} onPick={(animatedAvatars) => void choose({ animatedAvatars })} />
          <p className="mt-2.5 text-[13px] text-muted">
            {appearance.animatedAvatars === 'speaking'
              ? t('An avatar moves only while its person is talking in your call, with the ring around it. Everywhere else it stays still.')
              : t('Avatars play as you chose above.')}
          </p>
          {/* Motion was here until it got a page with Spoken updates (0.9.13): someone looking for it beside the pictures that move is shown the way */}
          <p className="mt-4 text-[13px] text-muted"><Trans t={t}>How much the app itself moves as things open and close is under <Link to="/settings/accessibility" className="font-semibold text-accent">Accessibility</Link>.</Trans></p>
        </section>

        <ThemeFileSection />

        <section className="mt-7 flex items-start justify-between gap-5 border-t border-line pt-7 col-2:max-w-[40rem]">
          <div>
            <h2 id="previews-label" className="text-[15px] font-semibold">{t('Link previews')}</h2>
            <p className="mt-1 text-[13px] text-muted">
              {!previewsForAll ? t('Turned off for everyone here by an Admin.')
                : previews ? t('Links to YouTube, Steam, GitHub, Wikipedia and other known sites show a card; players load when you press play.')
                : t('Off: every link is a plain link for you. Others still see previews.')}
            </p>
          </div>
          <Switch labelledBy="previews-label" on={previews && previewsForAll} disabled={!previewsForAll} onChange={(on) => void choose({ linkPreviews: on })} />
        </section>

        <section className="mt-7 flex items-start justify-between gap-5 border-t border-line pt-7 col-2:max-w-[40rem]">
          <div>
            <h2 id="sensitive-label" className="text-[15px] font-semibold">{t('Always show sensitive pictures')}</h2>
            <p className="mt-1 text-[13px] text-muted">
              {showSensitive ? t('Pictures marked Sensitive show as they are, in chat, galleries and the viewer.')
                : t('Off: pictures marked Sensitive are blurred until you choose Show. Age-restricted channels still ask first.')}
            </p>
          </div>
          <Switch labelledBy="sensitive-label" on={showSensitive} onChange={(on) => void choose({ showSensitive: on })} />
        </section>
      </div>

      <div className="min-w-0 flex-1 col-2:sticky col-2:top-0 col-2:w-[520px] col-2:!flex-none">
        <div className="mb-2.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Preview')}</div>
        <div aria-label={t('Preview of {{channel}} with your settings', { channel: `#${sampleChannel}` })} className="flex h-[480px] flex-col overflow-hidden rounded-2xl border border-edge bg-panel">
          <div className="flex h-[60px] shrink-0 items-center gap-2.5 border-b border-line px-5">
            <span className="text-xl text-muted">#</span>
            <span data-own="" className="text-[17px] font-bold">{sampleChannel}</span>
            <span className="h-[18px] w-px bg-line" />
            <span className="truncate text-sm text-muted">{t('Day-to-day chatter for the workshop.')}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden py-3">
            {SAMPLE.map((m, i) => (
              <div key={i}>
                {m.isNew && <NewDivider />}
                {compact ? (
                  <div className="grid grid-cols-[48px_84px_minmax(0,1fr)] gap-x-2.5 px-5 py-px text-sm leading-relaxed">
                    <span className="text-xs leading-[22px] text-muted">{m.time}</span>
                    <span data-own="" className="truncate text-right font-bold">{m.name}</span>
                    <span>{t(m.text)}</span>
                  </div>
                ) : (
                  <div className={`flex gap-3.5 px-5 ${m.grouped ? 'pt-0' : 'pt-2.5'}`}>
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-avatar text-sm font-bold text-[#23211d] ${m.grouped ? 'invisible' : ''}`}
                      style={{ background: m.color }}>{m.name[0]}</span>
                    <div className="min-w-0 flex-1">
                      {!m.grouped && (
                        <div className="mb-0.5 flex items-baseline gap-2">
                          <span data-own="" className="text-[15px] font-bold">{m.name}</span>
                          {m.role && <span className="text-[13px] font-medium text-muted">{t(m.role)}</span>}
                          <span className="text-xs text-muted">{m.time}</span>
                        </div>
                      )}
                      <p className="text-[15px] leading-normal">{t(m.text)}</p>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="shrink-0 px-5 pb-5">
            <div className="flex h-[52px] items-center gap-1.5 rounded-xl border border-edge bg-surface pl-4 pr-1.5">
              <span className="flex-1 text-[15px] text-muted">{t('Message {{channel}}', { channel: `#${sampleChannel}` })}</span>
              <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-10 bg-accent text-on-accent">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-3-7-7-1z" /></svg>
              </span>
            </div>
          </div>
        </div>
        <div className="mb-2.5 mt-6 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Your profile card')}</div>
        <div className="flex flex-wrap items-center gap-5">
          <div aria-label={t('Preview of your profile card')} className="w-[328px] shrink-0 overflow-hidden rounded-2xl border border-edge bg-surface pb-3.5">
            <ProfileBand id={user.id} name={user.name} image={myAvatar(user)} accent={appearance.accent} sub={t('{{rank}} on {{instance}}', { rank: rankName(access) || t('User'), instance: instanceName ?? t('this instance') })} />
          </div>
          <p className="min-w-[200px] flex-1 text-[13px] leading-relaxed text-muted">{t('Your accent colors the header of your profile card, so other people see it when they open your profile.')}</p>
        </div>
      </div>
    </div>
    {/* Home's cards (0.9.14): kept on the account, in the desktop app too */}
    <HomeCardsSettings />
    </>
  )
}
