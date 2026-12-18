import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { compareVersions, desktop, instancePages } from '../../lib/desktop'
import { useInstanceStore } from '../../stores/instanceStore'
import { useUpdateState } from '../../lib/updates'

/**
 * The desktop app (0.9.7, board 10.11): the app carries its own copy of the
 * client, so an instance can be ahead of it or behind it. A strip under the
 * header says so: ahead, newer things there may not work until the app
 * updates; behind, things should work, said once per version; too old, open
 * it in the browser. Not on an instance's own pages (0.10.0 P1): they are the instance's, whatever the app's version,
 * and the app's restart isn't theirs to ask for.
 */
export function VersionStrip() {
  const { t } = useTranslation()
  const update = useUpdateState()
  const version = useInstanceStore((s) => s.info?.version)
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem('slandr.versionStrip') } catch { return null } })
  const shell = desktop
  if (!shell || instancePages) return null
  if (update?.status === 'ready') return (
    <div role="status" className="flex min-h-12 shrink-0 items-center gap-3.5 bg-accent-soft px-6 py-2 text-[14px] text-ink">
      <span className="min-w-0 flex-1">{update.admin
        ? <Trans t={t}><strong>Slandr {{ version: update.version }} is ready.</strong> Restart the app to update; your call and your place in it come back after. Slandr is installed for everyone on this computer, so Windows asks you to allow it first.</Trans>
        : <Trans t={t}><strong>Slandr {{ version: update.version }} is ready.</strong> Restart the app to update; your call and your place in it come back after.</Trans>}</span>
      <button type="button" onClick={() => void shell.updates.restart()} className="h-9 shrink-0 rounded-pill bg-accent px-4 font-semibold text-on-accent hover:opacity-90">{t('Restart now')}</button>
    </div>
  )
  if (!version || !shell.version) return null
  const app = shell.version
  const minor = (v: string) => v.split('.').slice(0, 2).join('.')
  const host = window.location.host
  let kind: 'newer' | 'older' | 'too-old' | null = null
  if (compareVersions(version, shell.oldestInstance) < 0) kind = 'too-old'
  else if (compareVersions(minor(version), minor(app)) > 0) kind = 'newer'
  else if (compareVersions(minor(version), minor(app)) < 0) kind = 'older'
  if (!kind || (kind === 'older' && dismissed === version)) return null
  const dismiss = () => { setDismissed(version); try { localStorage.setItem('slandr.versionStrip', version) } catch { /* fine */ } }
  const openInBrowser = () => window.open(window.location.href, '_blank', 'noopener')
  const base = 'flex min-h-12 shrink-0 items-center gap-3.5 px-6 py-2 text-[14px] text-ink'
  if (kind === 'too-old') return (
    <div role="status" className={`${base} bg-danger-soft !text-danger-ink`}>
      <span className="min-w-0 flex-1"><Trans t={t}><strong>{{ host }} runs Slandr {{ version }}, which this app no longer supports.</strong> Open it in your browser, and ask its admin to update.</Trans></span>
      <button type="button" onClick={openInBrowser} className="h-9 shrink-0 rounded-pill border border-edge px-4 font-semibold text-ink hover:bg-hover">{t('Open in the browser')}</button>
    </div>
  )
  if (kind === 'newer') return (
    <div role="status" className={`${base} bg-warn/15`}>
      <span className="min-w-0 flex-1"><Trans t={t}><strong>{{ host }} runs Slandr {{ version }}; this app is {{ app }}.</strong> Newer things there may not work in the app until it updates. Everything works in your browser.</Trans></span>
      <button type="button" onClick={openInBrowser} className="h-9 shrink-0 rounded-pill px-3 font-semibold text-accent-ink hover:bg-hover">{t('Open in the browser')}</button>
    </div>
  )
  return (
    <div role="status" className={`${base} bg-accent-soft`}>
      <span className="min-w-0 flex-1"><Trans t={t}><strong>{{ host }} runs Slandr {{ version }}, older than this app.</strong> Things should work; its admin can update when they’re ready.</Trans></span>
      <button type="button" onClick={dismiss} className="h-9 shrink-0 rounded-pill px-3 font-semibold text-accent-ink hover:bg-hover">{t('Dismiss')}</button>
    </div>
  )
}
