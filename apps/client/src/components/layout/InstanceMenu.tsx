import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { desktop, instancePages, type DesktopInstance, type ProbeResult } from '../../lib/desktop'
import { useE2eeStore } from '../../stores/e2eeStore'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { useMenu } from './useMenu'

/**
 * The desktop app (0.9.7, boards 10.0, 10.2 and 10.4): the instance's
 * address under the wordmark is a menu of the instances on this computer,
 * with adding one and removing this one. It sits over the lockup's box where
 * the browser shows the address (InstanceLockup), so nothing moves. On an instance's own pages (0.10.0 P1) adding opens
 * the app's own page for it, since those pages can't look up an address.
 */
export function InstanceMenu({ height = 34 }: { height?: number }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const [list, setList] = useState<{ instances: DesktopInstance[]; current: string | null }>({ instances: [], current: null })
  const [dialog, setDialog] = useState<'add' | 'remove' | null>(null)
  const load = useCallback(() => { void desktop?.instances.list().then(setList) }, [])
  useEffect(() => { load(); return desktop?.instances.onChange(load) }, [load])
  const shell = desktop
  if (!shell) return null
  const here = list.instances.find((i) => i.id === shell.instance.id) ?? null
  const host = here?.host ?? window.location.host
  const left = height * 1.105, top = 6 + height * 0.85
  const itemClass = 'flex w-full items-center gap-3 rounded-xl px-2.5 text-left row-bar hover:bg-hover'
  return (
    <span ref={ref} className="absolute left-0 top-0 hidden sm:block">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={t('{{host}}: instances on this computer', { host })} onClick={() => setOpen(!open)}
        className={`absolute flex items-center gap-1 whitespace-nowrap rounded px-1 text-[12px] leading-none ${open ? 'text-ink' : 'text-muted hover:text-ink'}`} style={{ left: left - 4, top: top - 3 }}>
        <span className="max-w-[min(46vw,420px)] truncate">{host}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div role="menu" aria-label={t('Instances on this computer')} className="absolute left-0 top-[64px] z-40 w-[340px] rounded-2xl border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
          <div className="px-2.5 pb-2 pt-1.5 text-[12px] font-semibold uppercase tracking-wider text-muted">{t('Instances on this computer')}</div>
          {list.instances.map((i) => {
            const current = i.id === shell.instance.id
            return (
              <button key={i.id} role="menuitem" aria-current={current ? 'true' : undefined} className={`${itemClass} h-14 ${current ? 'bg-selected' : ''}`}
                onClick={() => { setOpen(false); if (!current) void shell.instances.switchTo(i.id) }}>
                <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-accent font-display text-lg font-semibold text-on-accent">{(i.name || i.host).charAt(0).toUpperCase()}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{i.name || i.host}</span>
                  <span className="block truncate text-[13px] text-muted">{i.version ? `${i.host} · Slandr ${i.version}` : i.host}</span>
                </span>
                {current && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-label={t('Current')}><path d="M5 12l5 5L20 7" /></svg>}
              </button>
            )
          })}
          <div className="mx-2.5 my-1.5 h-px bg-line" />
          <button role="menuitem" className={`${itemClass} h-11`} onClick={() => { setOpen(false); if (instancePages && shell.instances.openAdd) void shell.instances.openAdd(); else setDialog('add') }}>
            <span className="flex w-9 justify-center text-muted"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></span>
            <span className="text-[15px]">{t('Add an instance…')}</span>
          </button>
          {here && <button role="menuitem" className={`${itemClass} h-11`} onClick={() => { setOpen(false); setDialog('remove') }}>
            <span className="flex w-9 justify-center text-muted"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg></span>
            <span className="truncate text-[15px]">{t('Remove {{host}} from this computer…', { host: here.host })}</span>
          </button>}
        </div>
      )}
      {dialog === 'add' && <AddInstanceDialog onClose={() => setDialog(null)} />}
      {dialog === 'remove' && here && <RemoveInstanceDialog instance={here} onClose={() => setDialog(null)} />}
    </span>
  )
}

/** An origin's host, or the fallback when it isn't one. */
const hostOf = (origin: string, fallback: string) => { try { return new URL(origin).host } catch { return fallback } }

/** Board 10.2: an address, a look for the instance there, then its own sign-in page in this window. */
export function AddInstanceDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const [address, setAddress] = useState('')
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<ProbeResult | null>(null)
  const [adding, setAdding] = useState(false)
  const shell = desktop
  if (!shell) return null
  const found = result && result.ok && !result.tooOld ? result : null
  const check = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!address.trim() || checking) return
    setChecking(true)
    setResult(await shell.instances.probe(address))
    setChecking(false)
  }
  const add = async () => {
    if (!found || adding) return
    setAdding(true)
    const r = await shell.instances.add(found.origin)
    setAdding(false)
    if (r.ok) onClose()
    else setResult(r)
  }
  const typedHost = address.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  const httpHost = result && !result.ok && result.reason === 'http-only' ? hostOf(result.origin, typedHost) : typedHost
  return (
    <Modal title={t('Add an instance')} onClose={onClose} width={540}>
      <p className="mb-4 text-[15px] leading-relaxed text-ink-soft">{t('The address you open in your browser. It gets its own place in this menu, with its own sign-in.')}</p>
      <form onSubmit={check}>
        <label htmlFor="add-instance-address" className={labelClass}>{t('Instance address')}</label>
        <div className="flex gap-2.5">
          <input id="add-instance-address" type="text" value={address} onChange={(e) => { setAddress(e.target.value); setResult(null) }} placeholder="chat.example.com" autoComplete="off" spellCheck={false} className={inputClass} />
          {!found && <button type="submit" disabled={!address.trim() || checking} className={`${primaryButton} shrink-0`}>{checking ? t('Looking…') : t('Continue')}</button>}
        </div>
      </form>
      {found && (
        <div className="mt-4 flex items-center gap-3 rounded-14 border border-line bg-panel px-4 py-3.5">
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-13 bg-accent font-display text-xl font-semibold text-on-accent">{found.name.charAt(0).toUpperCase()}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold">{found.name}</span>
            <span className="block truncate text-[13px] text-muted">{`${new URL(found.origin).host} · Slandr ${found.version}`}</span>
          </span>
        </div>
      )}
      {result && !result.ok && result.reason === 'not-slandr' && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-[14px] text-danger-ink"><Trans t={t}><strong>That address answers, but it isn’t a Slandr instance.</strong> Check it for a typo, or ask the person who gave it to you.</Trans></p>}
      {result && !result.ok && result.reason === 'unreachable' && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-[14px] text-danger-ink"><Trans t={t}><strong>Nothing answers at {{ host: typedHost }}.</strong> If it’s on a home network, you may need to be on it, or on its VPN.</Trans></p>}
      {result && !result.ok && result.reason === 'http-only' && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-[14px] text-danger-ink"><Trans t={t}><strong>{{ host: httpHost }} answers only over http, without encryption.</strong> Anyone on the network in between could read and change what you send, your password included. To add it anyway, type http://{{ host: httpHost }}.</Trans></p>}
      {result && !result.ok && result.reason === 'bad-address' && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-[14px] text-danger-ink"><Trans t={t}><strong>That doesn’t look like an address.</strong> Something like chat.example.com, or https://chat.example.com.</Trans></p>}
      {result && ((result.ok && result.tooOld) || (!result.ok && result.reason === 'too-old')) && <p role="alert" className="mt-4 rounded-xl bg-warn/15 px-3.5 py-3 text-[14px] text-ink"><Trans t={t}><strong>{{ host: typedHost }} runs Slandr {{ version: result.version }}; this app needs {{ oldest: shell.oldestInstance }} or newer.</strong> Ask its admin to update, or open it in your browser for now.</Trans></p>}
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        {found ? <button type="button" onClick={add} disabled={adding} className={primaryButton}>{adding ? t('Adding…') : t('Add and sign in')}</button> : <button type="button" disabled className={`${primaryButton} opacity-50`}>{t('Add and sign in')}</button>}
      </div>
    </Modal>
  )
}

/** Board 10.4: the app forgets the instance; nothing changes on the instance itself. */
export function RemoveInstanceDialog({ instance, onClose }: { instance: DesktopInstance; onClose: () => void }) {
  const { t } = useTranslation()
  // (1.0.0: keys an earlier version kept on this computer for the page's own instance, for when encrypted messages come back)
  const keysHere = useE2eeStore((s) => s.here)
  const ownInstance = instance.id === desktop?.instance.id
  const [removing, setRemoving] = useState(false)
  const shell = desktop
  if (!shell) return null
  const remove = async () => {
    setRemoving(true)
    const removed = await shell.instances.remove(instance.id)
    // This page's own instance goes with its page; another one (This computer) leaves the list, or was kept when the app asked
    if (instance.id !== shell.instance.id || !removed) { setRemoving(false); onClose() }
  }
  return (
    <Modal title={t('Remove {{host}} from this computer?', { host: instance.host })} onClose={onClose} width={540}>
      <p className="text-[15px] leading-relaxed text-ink-soft">{t('This app forgets {{host}}: you’re signed out, here and on {{host}} if it answers, and the keys it kept for you on this computer are deleted. Your account, servers and messages stay, and your phone and your other devices keep working.', { host: instance.host })}</p>
      {ownInstance && keysHere.device && <p className="mt-4 rounded-xl bg-warn/15 px-3.5 py-3 text-[14px] leading-relaxed text-ink"><Trans t={t}><strong>This computer keeps keys to your earlier encrypted messages there.</strong> Removing it deletes them. Your other devices and your recovery key still open those messages when encrypted messages come back; if this is your only device and you have no recovery key, they won’t open again.</Trans>{keysHere.recovery && ` ${t('It also keeps the only copy of a recovery key that was never saved.')}`}</p>}
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" onClick={remove} disabled={removing} className={dangerButton}>{removing ? t('Removing…') : t('Remove {{host}}', { host: instance.host })}</button>
      </div>
    </Modal>
  )
}
