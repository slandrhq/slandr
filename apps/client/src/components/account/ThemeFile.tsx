import { useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { THEME_FILE_MAX_BYTES, THEME_TOKENS, ThemeFileSchema, issueValues, lookAsThemeFile, newerThemeFormat, type ThemeFile } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { andList } from '../../lib/clock'
import { saveAppearanceOnDevice, takeOffInstanceThemeOnDevice, tryTheme, useAppearance, useResolvedTheme, useThemeTrial } from '../../lib/appearance'
import { onDevice } from '../../lib/devicePrefs'
import { useFileDrop } from '../../lib/fileDrop'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { sectionHeading } from '../layout/SettingsPage'

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', 'inherit', 'initial'])
/**
 * The faces a theme file names first for its headings and its text that this device doesn't have (0.9.18, 5d): a file
 * can't bring fonts (only a package an Admin installs can), so those fall to the next face in the list, and the page
 * said nothing. One the app serves itself is loaded and so here; else told by width: a face that measures as each of
 * two different generic faces does isn't on the device.
 */
export async function missingFaces(theme: ThemeFile): Promise<{ family: string; for: 'headings' | 'text' }[]> {
  if (typeof document === 'undefined') return []
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return []
  const sample = 'mmmmmmmmmmlliWW 0123456789'
  const width = (font: string) => { ctx.font = `32px ${font}`; return ctx.measureText(sample).width }
  const out: { family: string; for: 'headings' | 'text' }[] = []
  for (const [token, use] of [['font-display', 'headings'], ['font-sans', 'text']] as const) {
    const first = theme.tokens[token]?.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '')
    if (!first || GENERIC.has(first.toLowerCase())) continue
    const served = await document.fonts.load(`32px "${first}"`).then((faces) => faces.length > 0, () => false)
    const here = served || ['monospace', 'serif'].some((generic) => width(`"${first}", ${generic}`) !== width(generic))
    if (!here) out.push({ family: first, for: use })
  }
  return out
}

// "On dark · by Ana · 12 values": its base theme, who made it, how many values (each a phrase; the dots join them)
const about = (theme: ThemeFile) => [
  i18n.t('On {{base}}', { base: theme.base }),
  ...(theme.author ? [i18n.t('by {{name}}', { name: theme.author })] : []),
  i18n.t('{{count}} values', { count: Object.keys(theme.tokens).length, defaultValue_one: '{{count}} value' }),
].join(' · ')

/**
 * The faces a tried file names that this device hasn't got, as a sentence: its headings' face, its text's, or both (at
 * most one of each, the headings' first: missingFaces' order). Said as it's drawn.
 */
function missingSentence(missing: Awaited<ReturnType<typeof missingFaces>>) {
  const headings = missing.find((m) => m.for === 'headings')?.family
  const text = missing.find((m) => m.for === 'text')?.family
  if (headings && text) return i18n.t('{{headings}}, for its headings, and {{text}}, for its text, aren’t on this device, and a theme file can’t bring fonts: they show in the next face the file names until an Admin installs the theme as a package with its fonts.', { headings, text })
  if (headings) return i18n.t('{{family}}, for its headings, isn’t on this device, and a theme file can’t bring fonts: it shows in the next face the file names until an Admin installs the theme as a package with its font.', { family: headings })
  return i18n.t('{{family}}, for its text, isn’t on this device, and a theme file can’t bring fonts: it shows in the next face the file names until an Admin installs the theme as a package with its font.', { family: text })
}

/**
 * Your own theme (0.8.0, the Theming Interface): a theme file, values for
 * the app's design tokens on top of a built-in theme; or the current look
 * saved as one, to start from. A file that's loaded or dropped is tried
 * first (0.9.8): it goes on this page only, and nothing is kept until
 * **Keep it**, so a file can be edited and loaded again until it's right.
 * Kept, it's on your account like the rest of Appearance (in the desktop
 * app, on this computer).
 */
export function ThemeFileSection() {
  const { t } = useTranslation()
  const appearance = useAppearance()
  const resolved = useResolvedTheme()
  const trial = useThemeTrial()
  const updateUser = useAuthStore((s) => s.updateUser)
  const user = useAuthStore((s) => s.user)!
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [keeping, setKeeping] = useState(false)
  const loaded = appearance.custom
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  // One of the instance's own themes is on (not a file being tried): it's the instance's, so the look isn't saved as a file.
  const theirs = !trial && appearance.theme === 'custom' && loaded?.package ? loaded : null

  // The faces the file being tried names and can't bring (measured once its tokens are on the page)
  const [missing, setMissing] = useState<Awaited<ReturnType<typeof missingFaces>>>([])
  useEffect(() => {
    if (!trial) { setMissing([]); return }
    let live = true
    void missingFaces(trial).then((m) => { if (live) setMissing(m) })
    return () => { live = false }
  }, [trial])
  // Leaving Appearance puts back what was on.
  useEffect(() => () => tryTheme(null), [])

  /** Read a file and try it. A file that's refused changes nothing, a trial under way included. */
  const load = async (file: File) => {
    setError('')
    setNote('')
    // Two sentences side by side: why, then that nothing changed
    const refuse = (why: string) => setError(`${why} ${t('Nothing changed.')}`)
    if (file.size > THEME_FILE_MAX_BYTES) return refuse(t('That file is too big to be a theme.'))
    let json: unknown
    try {
      json = JSON.parse(await file.text())
    } catch {
      return refuse(t("That isn't a theme file (it isn't JSON)."))
    }
    // A file from a later Slandr: say that, not that a number is out of range.
    const newer = newerThemeFormat(json)
    if (newer) return refuse(t('That theme file is format {{format}}, newer than this version of Slandr reads.', { format: newer }))
    const parsed = ThemeFileSchema.safeParse(json)
    if (!parsed.success) {
      // The schema's own words (the shared package's catalog keys, their values filled in), and where in the file
      const issue = parsed.error.issues[0]
      const why = issue ? t(issue.message, issueValues(issue)) : t('wrong shape')
      return refuse(issue?.path.length ? t("That isn't a theme file: {{why}} ({{path}}).", { why, path: issue.path.join('.') }) : t("That isn't a theme file: {{why}}.", { why }))
    }
    // As the account's route answers: fonts come only in a package an Admin installs.
    if (parsed.data.fonts?.length || parsed.data.package) return refuse(t('A theme with its own fonts has to be installed by an Admin, as a package.'))
    tryTheme(parsed.data)
  }
  const dropping = useFileDrop(true, (files) => void load(files[0]))

  /** Keep the file being tried: on the account, or on this computer in the desktop app. */
  const keep = async () => {
    if (!trial || keeping) return
    const theme = trial
    setError('')
    setNote('')
    setKeeping(true)
    try {
      if (onDevice) await saveAppearanceOnDevice({ theme: 'custom', customTheme: JSON.stringify(theme) })
      else {
        const before = { theme: user.theme, customTheme: user.customTheme }
        updateUser({ theme: 'custom', customTheme: JSON.stringify(theme) })
        try {
          await api.put('/api/users/me/theme', theme)
        } catch (err) {
          updateUser(before)
          throw err
        }
      }
      tryTheme(null)
      setNote(t('{{theme}} is on.', { theme: theme.name }))
    } catch (err) {
      tryTheme(theme) // still on the page, to keep again
      setError(err instanceof ApiError ? err.message : t("That didn't save. Try again."))
    } finally {
      setKeeping(false)
    }
  }

  const putBack = () => {
    setError('')
    setNote('')
    tryTheme(null)
  }

  const remove = async () => {
    setError('')
    setNote('')
    // In the desktop app an instance's theme is kept apart from a file of your own: taking it off leaves yours.
    if (onDevice && loaded?.package) { await takeOffInstanceThemeOnDevice(); return }
    if (onDevice) { await saveAppearanceOnDevice({ theme: appearance.theme === 'custom' ? 'system' : appearance.theme, customTheme: null }); return }
    const before = { theme: user.theme, customTheme: user.customTheme }
    updateUser({ theme: user.theme === 'custom' ? 'system' : user.theme, customTheme: null })
    try {
      await api.delete('/api/users/me/theme')
    } catch (err) {
      updateUser(before)
      setError(err instanceof ApiError ? err.message : t("That didn't save. Try again."))
    }
  }

  /**
   * The look on screen now, as a theme file: a starting point for your own.
   * A theme file in use, or being tried, is saved whole (its corners,
   * backdrop, glow and display type too); one kept for later isn't what's
   * on screen.
   */
  const save = () => {
    setError('')
    if (theirs) return
    const style = getComputedStyle(document.documentElement)
    const tokens = Object.fromEntries(THEME_TOKENS.map((token) => [token.name, style.getPropertyValue(`--${token.name}`).trim()]).filter(([, v]) => v)) as ThemeFile['tokens']
    const base = (resolved === 'dark' || resolved === 'midnight' ? resolved : 'light') as ThemeFile['base']
    const { file, fontsLeft } = lookAsThemeFile({ base, name: `${base[0].toUpperCase()}${base.slice(1)} ${appearance.accent}`, tokens, theme: trial ?? (appearance.theme === 'custom' ? loaded : null) })
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${file.name.replace(/[^\w-]+/g, '-').toLowerCase()}.slandr-theme.json` })
    a.click()
    URL.revokeObjectURL(a.href)
    // A package's fonts stay with the instance: the file names them and can't bring them.
    setNote(fontsLeft.length ? t("Saved. {{fonts}} come with this instance's theme, so the file names them without bringing them along.", { fonts: andList(fontsLeft), count: fontsLeft.length, defaultValue_one: "Saved. {{fonts}} comes with this instance's theme, so the file names it without bringing it along." }) : '')
  }

  return (
    <section className="mt-7 border-t border-line pt-7" aria-labelledby="theme-file-label">
      <h2 id="theme-file-label" className={`mb-1 ${sectionHeading}`}>{t('Your own theme')}</h2>
      <p className="mb-3 text-[13px] leading-relaxed text-muted">
        {t("A theme file sets the app's colors and fonts on top of Light, Dark or Midnight. It's only values, never code, so it can't do anything but change how things look.")}
        {' '}<a href="https://github.com/slandrhq/slandr/blob/main/docs/api/themes.md" target="_blank" rel="noopener" className="font-semibold text-accent hover:underline">{t('How to write one')}</a>
      </p>
      {trial && (
        <div role="group" aria-label={t('Trying {{theme}}', { theme: trial.name })} className="mb-3 flex flex-col gap-3.5 rounded-14 border-2 border-accent bg-surface px-4 py-3.5">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="h-8 w-8 shrink-0 rounded-full border border-line" style={{ background: `rgb(${trial.tokens.accent ?? 'var(--accent)'})` }} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[15px] font-semibold">
                <span className="truncate">{trial.name}</span>
                <span className="flex h-5 shrink-0 items-center rounded-pill bg-accent-soft px-[7px] text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('Trying')}</span>
              </div>
              <div className="text-[13px] text-muted">{about(trial)} · {t('not saved yet')}</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => void keep()} disabled={keeping} className={`${primaryButton} h-10 text-sm`}>{t('Keep it')}</button>
            <button onClick={putBack} disabled={keeping} className={`${secondaryButton} h-10 text-sm`}>{t('Put it back')}</button>
          </div>
        </div>
      )}
      {loaded && (
        <div className="mb-3 flex items-center gap-3 rounded-14 border border-line bg-surface px-4 py-3">
          <span aria-hidden="true" className="h-8 w-8 shrink-0 rounded-full border border-line" style={{ background: `rgb(${loaded.tokens.accent ?? '0 0 0'})` }} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold">{loaded.name}</div>
            <div className="text-[13px] text-muted">{about(loaded)}{appearance.theme === 'custom' ? '' : ` · ${t('not in use')}`}</div>
          </div>
          <button onClick={() => void remove()} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover">{t('Remove')}</button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept=".json,application/json" aria-label={t('Theme file')} className="sr-only"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = '' }} />
        <button onClick={() => input.current?.click()} className={`${trial ? secondaryButton : primaryButton} h-10 text-sm`}>{t('Load a theme file…')}</button>
        <button onClick={save} disabled={!!theirs} aria-describedby={theirs ? 'look-is-theirs' : undefined} className={`${secondaryButton} h-10 text-sm disabled:cursor-not-allowed disabled:opacity-50`}>{t('Save the current look as a file')}</button>
      </div>
      {theirs && <p id="look-is-theirs" className="mt-2 text-[13px] text-muted">{t('{{theme}} is {{instance}}’s theme, so the look isn’t saved as a file while it’s on. Pick another theme to save yours.', { theme: theirs.name, instance: instanceName })}</p>}
      {trial
        ? <p role="status" className="mt-2 text-[13px] text-muted">{onDevice ? t('{{theme}} is on this page only. Keep it to use it on this computer, or load the file again after a change.', { theme: trial.name }) : t('{{theme}} is on this page only. Keep it to save it, or load the file again after a change.', { theme: trial.name })}{missing.length > 0 && ` ${missingSentence(missing)}`}</p>
        : !note && !error && !theirs && <p className="mt-2 text-[13px] text-muted">{t("Or drop a file on this page. You'll see it here before anything is saved.")}</p>}
      {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
      {note && !trial && <p role="status" className="mt-2 text-[13px] text-muted">{note}</p>}
      {dropping && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-3 z-50 flex flex-col items-center justify-center gap-3 rounded-20 border-2 border-dashed border-accent bg-accent-soft/95 text-accent-ink animate-fade md:inset-6">
          <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-accent text-on-accent">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
          </span>
          <span className="px-6 text-center font-display text-[28px] font-semibold">{t('Drop the theme file to try it')}</span>
          <span className="px-6 text-center text-[15px] text-ink-soft">{t('Nothing is saved until you keep it.')}</span>
        </div>
      )}
    </section>
  )
}
