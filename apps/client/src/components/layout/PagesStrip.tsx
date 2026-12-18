import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { desktop, instancePages, type DesktopInstance } from '../../lib/desktop'
import { useOwnPagesKeys } from './ownPagesWords'

/**
 * The desktop app (0.10.0 P1, board P1Strip): an instance whose client has pages of its own (its plugins), shown on the
 * app's own copy, asks once under the header whether to use them. "Use its pages" makes its view show them; "Not now"
 * says nothing more, and the choice waits in This computer. Never on the instance's own pages.
 */
export function PagesStrip() {
  const { t } = useTranslation()
  const keys = useOwnPagesKeys()
  const [here, setHere] = useState<DesktopInstance | null>(null)
  const [busy, setBusy] = useState(false)
  const shell = desktop
  const load = useCallback(() => { void shell?.instances.list().then((r) => setHere(r.instances.find((i) => i.id === shell.instance.id) ?? null)) }, [shell])
  useEffect(() => { if (!shell || instancePages || !shell.instances.setPages) return; load(); return shell.instances.onChange(load) }, [load, shell])
  if (!shell || instancePages || !shell.instances.setPages || !here?.plugins || here.pages !== null) return null
  const host = here.host
  const answer = (pages: 'instance' | 'copy') => { setBusy(true); void shell.instances.setPages?.(pages).finally(() => setBusy(false)) }
  return (
    <div role="status" className="flex shrink-0 items-center gap-4 border-b border-line bg-accent-soft px-6 py-3 text-[14px] leading-normal text-ink">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-accent"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M8 4v5" /></svg>
      <span className="min-w-0 max-w-[980px] flex-1"><Trans t={t}><strong>{{ host }} has pages of its own.</strong> Use its own pages here to see them (its plugins). Its own code then runs in this window, as in a browser. Its pages also see the other instances on this computer, by name and address, so you can switch to them from there. {{ keys: keys(host) }}</Trans></span>
      <div className="ml-auto flex shrink-0 gap-2">
        <button type="button" disabled={busy} onClick={() => answer('instance')} className="h-9 rounded-pill bg-accent px-4 font-semibold text-on-accent hover:opacity-90 disabled:opacity-50">{t('Use its pages')}</button>
        <button type="button" disabled={busy} onClick={() => answer('copy')} className="h-9 rounded-pill px-3 font-semibold text-accent-ink hover:bg-hover disabled:opacity-50">{t('Not now')}</button>
      </div>
    </div>
  )
}
