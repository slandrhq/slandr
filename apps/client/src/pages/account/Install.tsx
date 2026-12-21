import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { isIos, isStandalone, promptInstall, usePwaStore } from '../../lib/pwa'
import { useInstanceStore } from '../../stores/instanceStore'
import { known } from '../../lib/known'
import { primaryButton, secondaryButton } from '../../components/ui/Modal'
import { DESKTOP_SITE, DESKTOP_SOURCE_INDEX, desktopHref, desktopPlatform, desktopSourceHref, useDesktopDownloads, type DesktopDownloads, type DesktopFile } from '../../lib/desktopDownloads'
import { fileSize } from '../../lib/uploads'
import { useTouch } from '../../lib/media'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'
import { QrCode } from '../../components/account/TwoFactorDialogs'

function ShareIcon() {
  const { t } = useTranslation()
  return <svg className="inline-block align-[-3px]" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label={t('Share', { context: 'ios' })}><path d="M12 3v12M8 7l4-4 4 4" /><path d="M6 11H5v10h14V11h-1" /></svg>
}

const DOWNLOAD_ICON = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11" /><path d="m7 11 5 5 5-5" /><path d="M5 20h14" /></svg>

const DESKTOP_LABEL: Record<DesktopFile['kind'], string> = { windows: tk('Download for Windows'), appimage: tk('Download the AppImage'), deb: tk('Download the .deb') }
const DESKTOP_SHORT: Record<DesktopFile['kind'], string> = { windows: tk('the Windows installer'), appimage: tk('the AppImage'), deb: tk('the .deb') }
// A command people type, as typed
const CHMOD = 'chmod +x' // i18n-english: a command, typed as it is

/**
 * The desktop app (0.9.7), where this instance hands it out: the package for
 * this computer first, the others as links. Not on phones, and not in the
 * app itself (which has no Install page).
 */
function DesktopApp({ downloads }: { downloads: DesktopDownloads }) {
  const { t } = useTranslation()
  const platform = desktopPlatform()
  const of = (kind: DesktopFile['kind']) => downloads.files.find((f) => f.kind === kind)
  const mine = (platform === 'windows' ? [of('windows')] : platform === 'linux' ? [of('appimage'), of('deb')] : []).filter((f): f is DesktopFile => !!f)
  const others = downloads.files.filter((f) => !mine.includes(f))
  const detail = (f: DesktopFile) => [f.version && t('Version {{version}}', { version: f.version }), f.size > 0 && fileSize(f.size)].filter(Boolean).join(' · ')
  // A kind of file newer than this app: its own words, or the kind as the server named it
  const labelOf = (f: DesktopFile) => { const label = known(DESKTOP_LABEL, f.kind, ''); return label ? t(label) : t('Download {{kind}}', { kind: String(f.kind) }) }
  const shortOf = (f: DesktopFile) => { const short = known(DESKTOP_SHORT, f.kind, ''); return short ? t(short) : String(f.kind) }
  const windowsOffered = downloads.unsigned && !!of('windows') && platform !== 'linux'
  return (
    <section aria-labelledby="desktop-app" className="rounded-18 border border-line bg-surface p-5 md:p-6">
      <h3 id="desktop-app" className="font-display text-[19px] font-semibold">{t('The desktop app')}</h3>
      <p className="mb-3 mt-1 text-[15px] leading-relaxed text-ink-soft">{t('Slandr as a program on your computer, for Windows and Linux:')}</p>
      <Why lines={WHY_COMPUTER} />
      {mine.length > 0 ? (
        <div className="flex flex-wrap gap-x-5 gap-y-4">
          {mine.map((f, i) => (
            <div key={f.kind}>
              <a href={desktopHref(f)} download className={`${i === 0 ? primaryButton : secondaryButton} gap-2`}>{DOWNLOAD_ICON}{labelOf(f)}</a>
              <div className="mt-1.5 text-[13px] text-muted">{detail(f)}</div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-[15px] leading-relaxed">{t('There’s no version for this device yet. For another computer:')}</p>
      )}
      {others.length > 0 && (
        <p className="mt-4 text-sm leading-relaxed text-ink-soft">
          {mine.length > 0 ? <>{platform === 'windows' ? t('For Linux:') : t('For Windows:')}{' '}</> : ''}
          {others.map((f, i) => (
            <span key={f.kind}>
              {i > 0 && ', '}
              <a href={desktopHref(f)} download className="font-semibold text-accent-ink underline-offset-2 hover:underline">{shortOf(f)}</a>
              {f.size > 0 && <span className="text-muted"> ({fileSize(f.size)})</span>}
            </span>
          ))}
          .
        </p>
      )}
      {downloads.source && (
        <p className="mt-4 text-sm leading-relaxed text-ink-soft">
          <a href={desktopSourceHref(downloads.source)} download className="font-semibold text-accent-ink underline-offset-2 hover:underline">{t('Source code')}</a>
          {downloads.source.size > 0 && <span className="text-muted"> ({fileSize(downloads.source.size)})</span>}
          {' · '}
          <a href={DESKTOP_SOURCE_INDEX} className="font-semibold text-accent-ink underline-offset-2 hover:underline">{t('Every version’s source')}</a>
        </p>
      )}
      <ul className="mt-5 list-disc space-y-1.5 border-t border-line pt-4 pl-5 text-sm leading-relaxed text-ink-soft">
        {windowsOffered && <li><Trans t={t}><strong>Windows</strong> will say it doesn’t recognize the app, because it isn’t signed yet: choose <strong>More info</strong>, then <strong>Run anyway</strong>.</Trans></li>}
        {platform !== 'windows' && of('appimage') && <li><Trans t={t}><strong>The AppImage</strong> runs on any distribution and updates itself. Make it executable first (its Properties, or <code className="rounded bg-hover px-1 py-0.5 text-[13px]">{{ command: CHMOD }}</code>).</Trans></li>}
        {platform !== 'windows' && of('deb') && <li><Trans t={t}><strong>The .deb</strong> is for Ubuntu and Debian. It tells you when there’s a new one to download.</Trans></li>}
        <li><Trans t={t}>When it asks where your Slandr is, enter <strong>{{ host: window.location.host }}</strong>.</Trans></li>
      </ul>
    </section>
  )
}

// Why install (0.9.16), only what each really does: checked against the code (lib/pwa.ts, InstalledApp's badge,
// the server's pushes; the desktop app's shortcuts, tray, instances, links and updater).
const WHY_PHONE = [
  tk('Its own icon on your home screen, and the whole screen with no browser bars.'),
  tk('Notifications for mentions and direct messages even while it’s closed. On an iPhone it’s the only way to get them: Safari gives them only to an installed app.'),
  tk('A count on its icon of what’s waiting for you.'),
]
const WHY_COMPUTER = [
  tk('Push to talk while a game or another program has focus.'),
  tk('Calls that go on with the window closed, from the tray.'),
  tk('All your instances in one window, and slandr:// links that open in it.'),
  tk('It updates itself (the .deb says when a new one is out).'),
]

const CHECK = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-[3px] shrink-0 text-accent"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>

function Why({ lines }: { lines: string[] }) {
  const { t } = useTranslation()
  return (
    <ul className="mb-5 space-y-1.5 text-[15px] leading-relaxed text-ink-soft">
      {lines.map((l) => <li key={l} className="flex gap-2.5">{CHECK}<span>{t(l)}</span></li>)}
    </ul>
  )
}

/** The iPhone's and iPad's steps: Safari alone can add a web app with its notifications. */
function IphoneSteps({ name }: { name: string }) {
  const { t } = useTranslation()
  return (
    <ol className="list-decimal space-y-2 pl-6 text-[15px] leading-relaxed">
      <li><Trans t={t}>Open {{ name }} in <strong>Safari</strong> (it must be Safari).</Trans></li>
      <li><Trans t={t}>Tap Share <ShareIcon /> (at the bottom, or at the top on an iPad).</Trans></li>
      <li><Trans t={t}>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</Trans></li>
      <li><Trans t={t}>Open {{ name }} from your Home Screen and sign in. Turn on push notifications there, in <Link to="/settings/notifications" className="font-semibold text-accent">Notifications</Link>.</Trans></li>
    </ol>
  )
}

/** Android's: the browser's own prompt where it offers one, else its menu. */
function AndroidSteps({ name, prompt }: { name: string; prompt: boolean }) {
  const { t } = useTranslation()
  return (
    <ol className="list-decimal space-y-2 pl-6 text-[15px] leading-relaxed">
      {prompt ? (
        <li><button type="button" className={primaryButton} onClick={() => void promptInstall()}>{t('Install {{name}}', { name })}</button></li>
      ) : (
        <li><Trans t={t}>In <strong>Chrome</strong>: the menu (⋮) → <strong>Add to Home screen</strong> or <strong>Install app</strong>. In <strong>Firefox</strong>: the menu → <strong>Install</strong>.</Trans></li>
      )}
      <li><Trans t={t}>Open {{ name }} from your home screen and sign in. Turn on push notifications there, in <Link to="/settings/notifications" className="font-semibold text-accent">Notifications</Link>.</Trans></li>
    </ol>
  )
}

const stepsHeading = 'mb-2.5 text-[15px] font-semibold'

/**
 * Install the app (0.7.1; phones first since 0.9.16, the installed app's main
 * use): On your phone first on every device (a phone gets its own steps, a
 * computer a QR code of this instance's address and both phones' steps), then
 * On your computer (the desktop app, then the browser's install as the smaller
 * choice; where the instance has no packages, a line naming slandr.dev's; on a Mac, which has no desktop app yet, the browser's way leads; on a
 * phone, one line). Each says briefly why.
 */
export function InstallSettings() {
  const { t } = useTranslation()
  const name = useInstanceStore((s) => s.info?.name) ?? 'Slandr'
  const canPrompt = usePwaStore((s) => !!s.installPrompt)
  const installed = isStandalone()
  const phone = useTouch()
  const ios = isIos()
  const mac = !ios && /Mac/.test(navigator.platform)
  const downloads = useDesktopDownloads()
  const desktop = !phone && !mac ? downloads : null
  const address = window.location.origin
  const browserWay = (
    canPrompt && !installed ? (
      <button type="button" className={mac || !desktop ? primaryButton : secondaryButton} onClick={() => void promptInstall()}>{t('Install {{name}}', { name })}</button>
    ) : (
      <ul className="divide-y divide-line border-y border-line text-[15px] leading-relaxed [&>li]:py-3.5">
        <li><Trans t={t}><strong>Chrome or Edge:</strong> the install button at the right of the address bar, or the browser's menu → <strong>Install {{ name }}</strong>.</Trans></li>
        <li><Trans t={t}><strong>Safari on a Mac:</strong> File → <strong>Add to Dock</strong>.</Trans></li>
        <li><Trans t={t}><strong>Firefox</strong> on a computer can't install apps; it still gets push notifications in the browser.</Trans></li>
      </ul>
    )
  )
  return (
    <>
      <PageHeader title={t('Install the app')} sub={<Trans t={t}>{{ name }} on your phone as an app of its own, with <Link to="/settings/notifications" className="font-semibold text-accent">push notifications</Link> even while it's closed, and on your computer as the desktop app.</Trans>} />
      {installed && <p className="mb-8 rounded-14 border border-line bg-surface p-4 text-[15px]">{t("You're using the installed app.")}</p>}

      {!(installed && phone) && (
        <section aria-labelledby="on-your-phone" className="mb-10">
          <h2 id="on-your-phone" className={`mb-3 ${sectionHeading}`}>{t('On your phone')}</h2>
          <Why lines={WHY_PHONE} />
          {phone ? (
            ios ? <IphoneSteps name={name} /> : <AndroidSteps name={name} prompt={canPrompt} />
          ) : (
            <div className="grid gap-x-8 gap-y-6 md:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]">
              <figure className="m-0 w-fit">
                <div className="rounded-xl border border-line bg-white p-2"><QrCode text={address} size={152} label={t('QR code for {{host}}', { host: window.location.host })} /></div>
                <figcaption className="mt-2 max-w-[170px] text-[13px] leading-snug text-muted"><Trans t={t}>Scan with your phone’s camera to open <strong className="break-words text-ink">{{ host: window.location.host }}</strong>.</Trans></figcaption>
              </figure>
              <div>
                <h3 className={stepsHeading}>{t('iPhone and iPad')}</h3>
                <IphoneSteps name={name} />
              </div>
              <div>
                <h3 className={stepsHeading}>{t('Android')}</h3>
                <AndroidSteps name={name} prompt={false} />
              </div>
            </div>
          )}
        </section>
      )}

      <section aria-labelledby="on-your-computer">
        <h2 id="on-your-computer" className={`mb-3 ${sectionHeading}`}>{t('On your computer')}</h2>
        {phone ? (
          <p className="text-[15px] leading-relaxed text-ink-soft"><Trans t={t}>On a computer, open this page for the desktop app: <strong className="break-all text-ink">{{ link: `${address}/settings/install` }}</strong>.</Trans></p>
        ) : desktop ? (
          <>
            <DesktopApp downloads={desktop} />
            <h3 className={`mb-3 mt-8 ${stepsHeading}`}>{t('Or install it from your browser')}</h3>
            {browserWay}
          </>
        ) : (
          <>
            {mac && <p className="mb-4 text-[15px] leading-relaxed text-ink-soft">{t('There’s no desktop app for the Mac yet. Your browser installs {{name}} as an app of its own:', { name })}</p>}
            {!mac && downloads === null && (
              <p className="mb-4 text-[15px] leading-relaxed text-ink-soft"><Trans t={t}>For Windows and Linux there’s a desktop app: download it from <a href={DESKTOP_SITE} target="_blank" rel="noreferrer" className="font-semibold text-accent-ink underline-offset-2 hover:underline">{{ site: DESKTOP_SITE.replace('https://', '') }}</a>, and enter <strong className="break-all text-ink">{{ host: window.location.host }}</strong> when it asks where your Slandr is.</Trans></p>
            )}
            {browserWay}
          </>
        )}
      </section>
    </>
  )
}
