import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { sourceArchiveUrl, sourceHome, type InstanceSource, type SourcePlugin } from '@slandr/shared'
import { Attribution, InstanceLockup, Lockup } from '../components/brand/Logo'
import { api } from '../lib/api'
import { desktop, instancePages } from '../lib/desktop'
import { DESKTOP_SOURCE_INDEX } from '../lib/desktopDownloads'
import { fileSize } from '../lib/uploads'
import { shortDateYear } from '../lib/clock'
import { useTitle } from '../lib/title'
import { usePage } from '../lib/pageMotion'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'

const pageVersion: string = __SLANDR_CLIENT_VERSION__
const pagePlugins = __SLANDR_CLIENT_PLUGINS__
const LICENCE_NAME = 'GNU AGPL 3.0 only' // i18n-english: the licence's own name (version 3 only: fix round 2, R2-B3)
const LICENCE_TEXT = '/LICENSE.txt'

/** One version in /desktop/source/index.json (scripts/source/lib/index.mjs): the parts /source lists. */
interface IndexedVersion { version: string; date?: string; archives: { name: string; size?: number }[] }

/** The folder's index on this instance, when it has one (slandr.app does); anything else is no list. */
function readIndex(body: unknown): IndexedVersion[] | null {
  const versions = (body as { versions?: unknown } | null)?.versions
  if (!Array.isArray(versions)) return null
  const named = /^slandr-[0-9A-Za-z.+-]+-source\.tar\.gz$/
  return versions.flatMap((v: Partial<IndexedVersion>) => {
    if (typeof v?.version !== 'string' || !Array.isArray(v.archives)) return []
    const archives = v.archives.filter((a) => typeof a?.name === 'string' && named.test(a.name)).map((a) => ({ name: a.name, size: typeof a.size === 'number' ? a.size : undefined }))
    return archives.length ? [{ version: v.version, date: typeof v.date === 'string' ? v.date : undefined, archives }] : []
  })
}

const link = 'font-semibold text-accent-ink underline-offset-2 hover:underline'

/** A plugin as the page lists it: its name, then its version, licence and source when its package says them. */
function PluginRow({ plugin }: { plugin: SourcePlugin }) {
  const { t } = useTranslation()
  const facts = [plugin.version, plugin.license].filter(Boolean).join(' · ')
  return (
    <li className="py-2">
      <span className="font-semibold">{plugin.name}</span>
      {facts && <span className="text-muted"> · {facts}</span>}
      {plugin.source && <> · <a href={plugin.source} target="_blank" rel="noreferrer" className={link}>{t('Its source')}</a></>}
    </li>
  )
}

/**
 * /source (1.0.0): what runs here and where its source is, signed in or not, in the sign-in pages' frame as /about
 * is. The GNU AGPL asks whoever runs Slandr for others to offer them its source (section 13): the sign-in pages' Source
 * code link comes here. First the address this instance's Admins give for their own source, when they set one; then
 * the version this page runs (in the desktop app, the app's own and the instance's) with its archive and the licence;
 * the plugins compiled into the page and the server's; and the earlier versions, where this instance keeps them
 * (/desktop/source/index.json). An instance without GET /api/instance/source (older than 1.0.0) leaves out its lines.
 */
export default function SourcePage() {
  const { t } = useTranslation()
  const signedIn = useAuthStore((s) => !!s.user)
  const name = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const arriving = usePage()
  const title = t('Source code')
  useTitle(title)
  const [server, setServer] = useState<InstanceSource | null>(null)
  const [earlier, setEarlier] = useState<IndexedVersion[] | null>(null)
  const [licence, setLicence] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    api.get<{ source: InstanceSource }>('/api/instance/source').then(({ source }) => { if (live) setServer(source) }).catch(() => undefined)
    fetch(`${DESKTOP_SOURCE_INDEX}index.json`, { cache: 'no-cache' })
      .then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null))
      .then((body) => { if (live) setEarlier(readIndex(body)) })
      .catch(() => undefined)
    return () => { live = false }
  }, [])
  const readLicence = () => {
    if (licence !== null) return
    fetch(LICENCE_TEXT).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status))))).then(setLicence).catch(() => setLicence(''))
  }

  // What runs here: in the desktop app, the app itself (and the instance's own pages, when they're showing and differ);
  // in a browser, this page. The server's line when it says something new: always in the app, else when it differs
  const appVersion = desktop?.version ?? null
  const showsPage = !desktop || (instancePages && pageVersion !== appVersion)
  const showsServer = !!server && (!!desktop || server.version !== pageVersion)
  const offsite = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer" className={link}>{text}</a>
  const ownAddress = server?.sourceUrl ?? null

  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-4 sm:px-6">
        <Link to={signedIn ? '/' : '/login'} aria-label={signedIn ? t('Home') : t('Sign in')} className="flex min-w-0 items-end gap-2.5 no-underline">
          <span className="hidden sm:block"><InstanceLockup /></span>
          <span className="sm:hidden"><Lockup height={34} /></span>
          <span className="mb-0.5 min-w-0 truncate text-[13px] text-muted sm:hidden">{window.location.hostname}</span>
        </Link>
        <span className="flex-1" />
        {!signedIn && <Link to="/login" className="flex h-11 shrink-0 items-center rounded-pill border border-edge px-5 text-sm font-semibold text-ink no-underline hover:bg-hover">{t('Sign in')}</Link>}
      </header>
      <article ref={arriving.ref} className={`mx-auto w-full max-w-[760px] flex-1 px-5 pb-16 pt-8 text-[15px] leading-relaxed sm:px-8 sm:pt-11 ${arriving.className}`} style={arriving.style}>
        <h1 className="font-display text-[32px] font-semibold leading-tight tracking-tight sm:text-[44px]">{title}</h1>

        {ownAddress && (
          <p id="source-own" className="mt-6 rounded-12 bg-accent-soft px-4 py-3.5">
            <Trans t={t}>{{ instance: name }}’s Admins publish the source of what runs here at <a href={ownAddress} target="_blank" rel="noreferrer" className={`${link} break-all`}>{{ url: ownAddress }}</a>.</Trans>
          </p>
        )}

        <div className="mt-6 flex flex-col gap-5">
          {appVersion && (
            <section id="source-app">
              <p>{t('This app is Slandr {{version}}, licensed under the {{licence}}.', { version: appVersion, licence: LICENCE_NAME })}</p>
              <p className="mt-1">{offsite(sourceArchiveUrl(appVersion), t('Download the source of Slandr {{version}}', { version: appVersion }))}</p>
            </section>
          )}
          {showsPage && (
            <section id="source-page">
              <p>{t('This page runs Slandr {{version}}, licensed under the {{licence}}.', { version: pageVersion, licence: LICENCE_NAME })}</p>
              <p className="mt-1">{offsite(sourceArchiveUrl(pageVersion), t('Download the source of Slandr {{version}}', { version: pageVersion }))}</p>
            </section>
          )}
          {showsServer && server && (
            <section id="source-server">
              <p>{t('{{instance}} runs Slandr {{version}}.', { instance: name, version: server.version })}</p>
              <p className="mt-1">{offsite(server.official, t('Download the source of Slandr {{version}}', { version: server.version }))}</p>
            </section>
          )}
        </div>

        <details className="mt-5" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) readLicence() }}>
          <summary className={`cursor-pointer ${link}`}>{t('Read the licence')}</summary>
          {licence === null ? <p className="mt-2 text-muted">{t('Loading…')}</p>
            : licence ? <pre className="mt-3 max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-12 border border-line bg-surface p-4 font-mono text-[12.5px] leading-normal">{licence}</pre>
              : <p className="mt-2">{t('It didn’t load here. It’s the GNU Affero General Public License, version 3 only, at gnu.org.')}</p>}
          {!desktop && <p className="mt-2 text-[13px]"><a href={LICENCE_TEXT} target="_blank" rel="noreferrer" className={link}>{t('Open it as plain text')}</a></p>}
        </details>

        {(pagePlugins.length > 0 || (server?.plugins.length ?? 0) > 0) && (
          <section id="source-plugins" className="mt-8 border-t border-line pt-6">
            <h2 className="font-display text-[22px] font-semibold">{t('Plugins')}</h2>
            <p className="mt-1 text-[14px] text-muted">{t('Added to Slandr here. Each has its own licence and source.')}</p>
            {pagePlugins.length > 0 && <>
              <h3 className="mt-4 text-[15px] font-semibold">{desktop && !instancePages ? t('Built into this app') : t('Built into this page')}</h3>
              <ul className="divide-y divide-line">{pagePlugins.map((p) => <PluginRow key={p.name} plugin={p} />)}</ul>
            </>}
            {server && server.plugins.length > 0 && <>
              <h3 className="mt-4 text-[15px] font-semibold">{t('On {{instance}}’s server', { instance: name })}</h3>
              <ul className="divide-y divide-line">{server.plugins.map((p) => <PluginRow key={p.name} plugin={p} />)}</ul>
            </>}
          </section>
        )}

        <section id="source-earlier" className="mt-8 border-t border-line pt-6">
          <h2 className="font-display text-[22px] font-semibold">{t('Earlier versions')}</h2>
          {earlier && earlier.length > 0 ? <>
            <ul className="mt-2 divide-y divide-line">
              {earlier.map((v) => (
                <li key={v.version} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
                  <span><span className="font-semibold">{`Slandr ${v.version}`}</span>{v.date && <span className="text-muted"> · {shortDateYear(v.date)}</span>}</span>
                  <span className="flex flex-wrap gap-x-3">
                    {v.archives.map((a) => (
                      <a key={a.name} href={`${DESKTOP_SOURCE_INDEX}${a.name}`} download target="_blank" rel="noreferrer" className={link}>
                        {a.name}{a.size ? <span className="font-normal text-muted"> ({fileSize(a.size)})</span> : null}
                      </a>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[14px]"><a href={DESKTOP_SOURCE_INDEX} target="_blank" rel="noreferrer" className={link}>{t('Every version, with its checksum and where it was handed out')}</a></p>
          </> : (
            <p className="mt-2">{t('Slandr’s source is published at')} {offsite(sourceHome(appVersion ?? pageVersion), sourceHome(appVersion ?? pageVersion))}</p>
          )}
        </section>
      </article>
      <footer className="px-5 pb-6"><Attribution /></footer>
    </div>
  )
}
