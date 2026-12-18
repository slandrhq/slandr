import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { radioKeys } from '../../components/ui/Choice'
import { Link } from 'react-router-dom'
import { Switch } from '../../components/ui/Switch'
import { Modal, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { AddInstanceDialog, RemoveInstanceDialog } from '../../components/layout/InstanceMenu'
import { desktop, instancePages, type DesktopInstance, type MediaAnswer, type ShortcutsState, type StartupState } from '../../lib/desktop'
import { useOwnPagesKeys } from '../../components/layout/ownPagesWords'
import { setDevicePref, useDevicePref } from '../../lib/devicePrefs'
import { useUpdateState } from '../../lib/updates'
import { UPDATER_NOTICE, updateLine } from '../../lib/updateWords'
import { bindingFromEvent, describeBinding, sameBinding, typesToo, SHORTCUT_LABELS, SHORTCUT_NAMES, type Binding, type ShortcutName } from '../../lib/shortcuts'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'

const SHORTCUT_HINTS: Record<ShortcutName, string> = { talk: tk('Hold to speak; your microphone is off otherwise.'), mute: '', deafen: '' }
// The recording dialog's title, a whole message for each shortcut
const SHORTCUT_KEY_TITLES: Record<ShortcutName, string> = { talk: tk('A key for push to talk'), mute: tk('A key for mute'), deafen: tk('A key for deafen') }

// One line per instance (0.10.0 DA): what the app was told about calls there. Reset goes back to asking at the next call
const MEDIA_LINES: Record<MediaAnswer, string> = {
  allowed: tk('Microphone, camera and screen: allowed'),
  refused: tk('Microphone, camera and screen: not allowed'),
  ask: tk('Microphone, camera and screen: asks at the first call'),
}

/**
 * This computer (0.9.7, board 10.8): what the desktop app does on this
 * computer. Nothing here is saved to any instance. Starting with the
 * computer, the shortcuts that work in any window, the instances on this
 * computer, and the app's version. Closing to the tray and updates come
 * with their items. On an instance's own pages (0.10.0 P1, board P1ThisComputer) what those pages can't change (start at
 * login, shortcuts, updates, their Pages answer) opens the app's own pages instead.
 */
const LICENCE_NAME = 'GNU AGPL 3.0 only' // i18n-english: the licence's own name (version 3 only: fix round 2, R2-B3)

export function ThisComputerSettings() {
  const { t } = useTranslation()
  const shell = desktop
  const [startup, setStartup] = useState<StartupState | null>(null)
  const closing = useDevicePref('closing')
  const updatesPref = useDevicePref('updates')
  const update = useUpdateState()
  const [shortcuts, setShortcuts] = useState<ShortcutsState | null>(null)
  const [instances, setInstances] = useState<DesktopInstance[]>([])
  const [media, setMedia] = useState<Record<string, MediaAnswer>>({})
  const [recording, setRecording] = useState<ShortcutName | null>(null)
  const [dialog, setDialog] = useState<'add' | DesktopInstance | null>(null)
  const load = useCallback(() => {
    if (!shell) return
    void shell.startup.get().then(setStartup)
    void shell.shortcuts.get().then(setShortcuts)
    void shell.instances.list().then((r) => setInstances(r.instances))
    void shell.media?.list().then(setMedia)
  }, [shell])
  useEffect(() => { load(); return shell?.instances.onChange(load) }, [load, shell])
  if (!shell) return null

  const setKey = async (name: ShortcutName, binding: Binding | null) => setShortcuts(await shell.shortcuts.set(name, binding))
  // (0.10.0 P1) The instance's own pages: these rows open the app's own pages, where they can be changed
  const own = instancePages
  const openAppPages = (
    <div className="flex items-center justify-between gap-6 border-y border-line py-[18px]">
      <span className="text-[14px] text-ink-soft">{t('Open the app’s own pages for this.')}</span>
      <button type="button" onClick={() => void shell.instances.openAppPages?.()} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{t('Open the app’s own pages')}</button>
    </div>
  )
  const how = shortcuts?.how
  const systemName = shell.platform === 'win32' ? 'Windows' : 'Linux' // i18n-english: the systems' names
  const kbd = 'inline-flex h-8 items-center rounded-lg border border-edge border-b-2 bg-panel px-2.5 font-mono text-[13px] font-semibold'
  return (
    <div className="flow-2">
      <PageHeader title={t('This computer')} sub={t('What the app does on this computer. Nothing here is saved to {{host}} or any other instance.', { host: window.location.host })} />

      <section className="mb-10">
        <h2 className={`mb-1 ${sectionHeading}`}>{t('Starting', { context: 'startup' })}</h2>
        {own ? openAppPages : <div className="divide-y divide-line border-y border-line">
          <div className="flex items-center justify-between gap-6 py-5">
            <div>
              <h3 className="text-[15px] font-semibold">{t('Start Slandr when I sign in to this computer')}</h3>
              <p className="mt-0.5 text-[13px] text-muted">{startup?.supported === false ? t('Not on this system yet.') : t('Ready for calls and notifications.')}</p>
            </div>
            <Switch label={t('Start when I sign in')} on={!!startup?.on} disabled={!startup || !startup.supported} onChange={(on) => void shell.startup.set({ on }).then(setStartup)} />
          </div>
          <div className="flex items-center justify-between gap-6 py-5">
            <div>
              <h3 className="text-[15px] font-semibold">{t('Start with the window hidden')}</h3>
              <p className="mt-0.5 text-[13px] text-muted">{t('Only the tray icon, until you open it.')}</p>
            </div>
            <Switch label={t('Start hidden')} on={!!startup?.hidden} disabled={!startup?.on} onChange={(hidden) => void shell.startup.set({ hidden }).then(setStartup)} />
          </div>
          <div className="flex items-center justify-between gap-6 py-5">
            <div>
              <h3 className="text-[15px] font-semibold">{t('When I close the window')}</h3>
              <p className="mt-0.5 text-[13px] text-muted">{t('Keep running means calls go on and notifications arrive; quit from the tray.')}</p>
            </div>
            <div role="radiogroup" onKeyDown={radioKeys} aria-label={t('When I close the window')} className="flex shrink-0 rounded-12 bg-selected p-[3px]">
              {([['tray', tk('Keep running in the tray')], ['quit', tk('Quit')]] as const).map(([value, label]) => (
                <button key={value} type="button" role="radio" aria-checked={(closing?.mode ?? 'tray') === value} onClick={() => void setDevicePref('closing', { mode: value })}
                  className={`h-11 rounded-9 px-4 text-[14px] md:h-9 ${(closing?.mode ?? 'tray') === value ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink hover:bg-hover'}`}>{t(label)}</button>
              ))}
            </div>
          </div>
        </div>}
      </section>

      <section className="mb-10">
        <h2 className={`mb-1 ${sectionHeading}`}>{t('Shortcuts that work in any window')}</h2>
        <p className="mb-3 text-[13px] text-muted">
          {t('For calls while a game or another app has focus.')}
          {!own && how === 'portal' && ` ${t('Your desktop asks once before Slandr may listen for them, and lists them in its settings.')}`}
          {!own && how === 'press-only' && ` ${t('On this desktop Slandr only hears a press, not the release, so push to talk isn’t available here.')}`}
          {!own && how === 'none' && ` ${t('Not available on this desktop.')}`}
        </p>
        {own && openAppPages}
        {!own && shortcuts?.error && <p role="alert" className="mb-3 text-[13px] text-danger">{/app id/i.test(shortcuts.error) ? t('Your desktop couldn’t tell which app this is, so it won’t bind keys for it. Start Slandr from its icon in the app menu or dock, not from a terminal.') : t('Couldn’t bind the shortcuts: {{error}}', { error: shortcuts.error })}</p>}
        {!own && <div className="divide-y divide-line border-y border-line">
          {SHORTCUT_NAMES.map((name) => {
            const binding = shortcuts?.bindings[name] ?? null
            const unavailable = name === 'talk' && (how === 'press-only' || how === 'none')
            return (
              <div key={name} className="flex items-center justify-between gap-6 py-4">
                <div className="min-w-0">
                  <h3 className="text-[15px] font-semibold">{t(SHORTCUT_LABELS[name])}</h3>
                  {SHORTCUT_HINTS[name] && <p className="mt-0.5 text-[13px] text-muted">{t(SHORTCUT_HINTS[name])}</p>}
                  {name === 'talk' && binding && <p className="mt-0.5 text-[13px] text-muted">{t('Works when Voice is set to push to talk.')}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {binding ? <kbd className={kbd}>{describeBinding(binding, shell.platform)}</kbd> : <span className="text-[13px] text-muted">{t('Not set')}</span>}
                  {!unavailable && <button type="button" onClick={() => setRecording(name)} className="h-9 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{binding ? t('Change') : t('Set a key')}</button>}
                  {binding && <button type="button" onClick={() => void setKey(name, null)} className="h-9 rounded-pill px-3 text-sm font-semibold text-muted hover:bg-hover">{t('Remove')}</button>}
                </div>
              </div>
            )
          })}
        </div>}
      </section>

      <section className="mb-10">
        <h2 className={`mb-1 ${sectionHeading}`}>{t('Instances on this computer')}</h2>
        <div className="divide-y divide-line border-y border-line">
          {instances.map((i) => (
            <div key={i.id}>
            <div className="flex items-center gap-4 py-4">
              <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-13 bg-accent font-display text-xl font-semibold text-on-accent">{(i.name || i.host).charAt(0).toUpperCase()}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{i.name || i.host}{i.id === shell.instance.id && <span className="ml-2 rounded-pill bg-accent-soft px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-accent-ink">{t('This one')}</span>}</span>
                <span className="block truncate text-[13px] text-muted">{i.version ? `${i.host} · Slandr ${i.version}` : i.host}</span>
                {shell.media && <span className="block truncate text-[13px] text-muted">{t(MEDIA_LINES[media[i.id] ?? 'ask'])}</span>}
              </span>
              {!own && shell.media && media[i.id] && media[i.id] !== 'ask' && <button type="button" onClick={() => void shell.media?.reset(i.id).then(load)} aria-label={t('Reset the microphone, camera and screen for {{host}}', { host: i.host })} className="h-9 shrink-0 rounded-pill px-3 text-sm font-semibold text-muted hover:bg-hover">{t('Reset', { context: 'media' })}</button>}
              {(!own || i.id === shell.instance.id) && <button type="button" onClick={() => setDialog(i)} className="h-9 shrink-0 rounded-pill px-3 text-sm font-semibold text-muted hover:bg-hover">{t('Remove…')}</button>}
            </div>
            {i.plugins && <PagesRow instance={i} here={i.id === shell.instance.id} own={own} onAppPages={() => void shell.instances.openAppPages?.()} onAnswer={(pages) => void shell.instances.setPages?.(pages)} />}
            </div>
          ))}
        </div>
        <button type="button" onClick={() => { if (own && shell.instances.openAdd) void shell.instances.openAdd(); else setDialog('add') }} className="mt-4 h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">{t('Add an instance…')}</button>
        {/* 0.10.0 DA (DA-D6): no keyring the app can use on this Linux desktop (none, or Chromium's fixed key, basic_text) */}
        {shell.platform === 'linux' && (shell.keys.backend === 'none' || shell.keys.backend === 'basic_text') && (
          <p role="note" className="mt-4 rounded-12 bg-accent-soft px-3.5 py-3 text-[13px] leading-relaxed">
            <strong>{t('Not protected by a keyring.')}</strong> {t('The app couldn’t use a keyring on this desktop (such as GNOME Keyring or KWallet), so what it keeps for each instance stays in that instance’s page storage, as in a browser: the keys to your earlier encrypted messages, and this computer’s device mark. Removing an instance deletes them, so if you add it again, it sees this computer as a new device.')}
          </p>
        )}
      </section>

      <section>
        <h2 className={`mb-1 ${sectionHeading}`}>{t('Updates')}</h2>
        <div className="divide-y divide-line border-y border-line">
          <div className="flex items-center justify-between gap-6 py-5">
            <div>
              <h3 className="text-[15px] font-semibold">{`Slandr ${shell.version}`}<span className="font-normal text-muted"> · {systemName}</span></h3>
              <p className="mt-0.5 text-[13px] text-muted">{updateLine(update)}</p>
            </div>
            {own
              ? <button type="button" onClick={() => void shell.instances.openAppPages?.()} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{t('Open the app’s own pages')}</button>
              : update?.status === 'ready'
              ? <button type="button" onClick={() => void shell.updates.restart()} className="h-9 shrink-0 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:opacity-90">{t('Restart now')}</button>
              : update?.status === 'available'
                ? <button type="button" onClick={() => void shell.updates.download()} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{t('Download')}</button>
                : <button type="button" onClick={() => void shell.updates.check()} disabled={update?.status === 'checking' || update?.status === 'downloading'} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover disabled:opacity-50">{t('Check now')}</button>}
          </div>
          {!own && <div className="flex items-center justify-between gap-6 py-5">
            <div>
              <h3 className="text-[15px] font-semibold">{t('Install updates by themselves')}</h3>
              <p className="mt-0.5 text-[13px] text-muted">{update?.admin
                ? t('Downloaded in the background, installed when the app restarts and Windows allows it (Slandr is installed for everyone here). It opens again where you left it.')
                : t('Downloaded in the background, installed when the app restarts. It opens again where you left it.')}</p>
            </div>
            <Switch label={t('Install updates by themselves')} on={updatesPref?.auto !== false} onChange={(auto) => void setDevicePref('updates', { auto })} />
          </div>}
        </div>
        <p className="mt-3 text-[13px] text-muted"><Trans t={t}>Settings for every instance, like your look and devices, are under <Link to="/settings/appearance" className="font-semibold text-accent">Appearance</Link>, <Link to="/settings/voice" className="font-semibold text-accent">Voice</Link> and <Link to="/settings/notifications" className="font-semibold text-accent">Notifications</Link>.</Trans></p>
      </section>

      {/* Legal notices (1.0.0): the licence and the source (/source), and what the update checks send and to whom.
          The Windows installer's last page points here. */}
      <section id="legal-notices" className="mt-10">
        <h2 className={`mb-1 ${sectionHeading}`}>{t('Legal notices')}</h2>
        <div className="divide-y divide-line border-y border-line">
          <div className="py-5">
            <h3 className="text-[15px] font-semibold">{t('Licence and source')}</h3>
            <p className="mt-0.5 text-[13px] leading-normal text-muted">{t('This app is Slandr {{version}}, licensed under the {{licence}}.', { version: shell.version, licence: LICENCE_NAME })}</p>
            <p className="mt-1.5 text-[13px]"><Link to="/source" className="font-semibold text-accent">{t('The licence and the source')}</Link></p>
          </div>
          <div className="py-5">
            <h3 className="text-[15px] font-semibold">{t('Where updates come from')}</h3>
            <p id="updater-notice" className="mt-0.5 max-w-[640px] text-[13px] leading-normal text-muted">{t(UPDATER_NOTICE)}</p>
          </div>
        </div>
      </section>

      {recording && shortcuts && <RecordShortcutDialog name={recording} taken={shortcuts.bindings} platform={shell.platform} onClose={() => setRecording(null)} onSave={(b) => { void setKey(recording, b); setRecording(null) }} />}
      {dialog === 'add' && <AddInstanceDialog onClose={() => setDialog(null)} />}
      {dialog && dialog !== 'add' && <RemoveInstanceDialog instance={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}

/** Board 10.9: press the keys; a combination already used by another shortcut is refused. */
/**
 * An instance's Pages (0.10.0 P1, board P1ThisComputer): only for one whose client has pages of its own. On the app's
 * copy, this instance's own answer, the app's or its own; on its own pages, what it is and the way to the app's own
 * pages to change it; another instance's, read-only, with where to change it. Then what its own pages may do.
 */
function PagesRow({ instance, here, own, onAppPages, onAnswer }: { instance: DesktopInstance; here: boolean; own: boolean; onAppPages: () => void; onAnswer: (pages: 'instance' | 'copy') => void }) {
  const { t } = useTranslation()
  const keys = useOwnPagesKeys()
  const host = instance.host
  const its = instance.pages === 'instance'
  const choice = (on: boolean) => `h-11 rounded-9 px-4 text-[14px] md:h-9 ${on ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium text-ink hover:bg-hover'}`
  const line = <span className="text-[15px]"><Trans t={t}><strong className="font-semibold">Pages:</strong> {{ pages: its ? t('{{host}}’s own (with its plugins)', { host }) : t('The app’s own') }}</Trans></span>
  return (
    <div className="ml-14 flex flex-col gap-2.5 pb-[18px]">
      {here && !own && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <span id={`pages-${instance.id}`} className="text-[15px] font-semibold">{t('Pages')}</span>
          <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby={`pages-${instance.id}`} className="flex shrink-0 rounded-12 bg-selected p-[3px]">
            <button type="button" role="radio" aria-checked={!its} onClick={() => onAnswer('copy')} className={choice(!its)}>{t('The app’s own')}</button>
            <button type="button" role="radio" aria-checked={its} onClick={() => onAnswer('instance')} className={choice(its)}>{t('{{host}}’s own (with its plugins)', { host })}</button>
          </div>
        </div>
      )}
      {here && own && (
        <div className="flex items-center justify-between gap-4">
          <span className="flex flex-col gap-0.5">{line}<span className="text-[13px] text-ink-soft">{t('Open the app’s own pages for this.')}</span></span>
          <button type="button" onClick={onAppPages} className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{t('Open the app’s own pages')}</button>
        </div>
      )}
      {!here && <span className="flex flex-col gap-0.5">{line}<span className="text-[13px] text-ink-soft">{t('To change it, switch to {{host}} and open This computer there.', { host })}</span></span>}
      {here && <p className="text-[13px] leading-relaxed text-muted">{t('{{keys}} Its pages can bring the window up, as a notification does. With a call on its own pages and another on the app’s own pages, push to talk goes to the one on the app’s own pages.', { keys: keys(host) })}</p>}
    </div>
  )
}

function RecordShortcutDialog({ name, taken, platform, onClose, onSave }: { name: ShortcutName; taken: Record<ShortcutName, Binding | null>; platform: string; onClose: () => void; onSave: (b: Binding) => void }) {
  const { t } = useTranslation()
  const [binding, setBinding] = useState<Binding | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return
      e.preventDefault()
      const b = bindingFromEvent(e)
      if (b) setBinding(b)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const clash = binding && (Object.entries(taken) as [ShortcutName, Binding | null][]).find(([other, b]) => other !== name && sameBinding(b, binding))?.[0]
  const kbd = 'inline-flex h-10 items-center rounded-lg border border-edge border-b-2 bg-panel px-3.5 font-mono text-[17px] font-semibold'
  return (
    <Modal title={t(SHORTCUT_KEY_TITLES[name])} onClose={onClose} width={500}>
      <p className="text-[15px] leading-relaxed text-ink-soft">{name === 'talk'
        ? t('Press the keys you want to hold while you talk. A combination with Ctrl, Alt or Shift is safest: a plain key would also type.')
        : t('Press the keys you want. A combination with Ctrl, Alt or Shift is safest: a plain key would also type.')}</p>
      <div aria-live="polite" className={`mt-4 flex h-[88px] items-center justify-center gap-2.5 rounded-2xl border-2 bg-panel text-[16px] ${binding ? (clash ? 'border-danger' : 'border-accent') : 'border-dashed border-edge text-muted'}`}>
        {binding ? describeBinding(binding, platform).split('+').map((part, i, all) => <span key={i} className="flex items-center gap-2.5"><kbd className={kbd}>{part}</kbd>{i < all.length - 1 && <span>+</span>}</span>) : t('Listening…')}
      </div>
      {clash && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-[14px] text-danger-ink"><Trans t={t}><strong>That’s already {{ shortcut: t(SHORTCUT_LABELS[clash]) }}.</strong> Press another combination, or change {{ shortcut: t(SHORTCUT_LABELS[clash]) }} first.</Trans></p>}
      {binding && !clash && typesToo(binding) && <p className="mt-4 rounded-xl bg-warn/15 px-3.5 py-3 text-[14px] text-ink">{t('A key on its own also types wherever you are. It works, but a combination is safer.')}</p>}
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={!binding || !!clash} onClick={() => binding && onSave(binding)} className={`${primaryButton} ${!binding || clash ? 'opacity-50' : ''}`}>{binding && !clash ? t('Use {{keys}}', { keys: describeBinding(binding, platform) }) : t('Use this key')}</button>
      </div>
    </Modal>
  )
}
