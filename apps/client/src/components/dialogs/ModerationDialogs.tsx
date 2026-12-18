import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../ui/Choice'
import { api, ApiError } from '../../lib/api'
import { Modal, dangerButton, labelClass, secondaryButton } from '../ui/Modal'
import { Textarea } from '../ui/Textarea'
import { labelList, longDateTime, unitWords } from '../../lib/clock'
import { useDesktop } from '../../lib/media'
import { reasonWords } from '../../lib/storedWords'
import { showUndo } from '../badges/UndoToast'

// Acting on one person (0.9.12): a ban with a length, and deleting what
// they wrote lately. One person at a time.

const REASON_MAX = 300
// One choice of a few (ui/Choice): side by side in one box from 768 px; on a phone, where a dialog is 302 px wide
// inside and the lengths and "Every channel I moderate" wrapped onto a second row, a stack of radio cards.
const seg = (on: boolean) => `${choiceOption(on)} md:px-3.5`
const group = `${choiceGroup} md:inline-flex md:max-w-full md:flex-wrap`

type Length = 'forever' | 1 | 7 | 30 | 'date'
const LENGTHS: [Length, string][] = [['forever', tk('For good')], [1, tk('1 day')], [7, tk('7 days')], [30, tk('30 days')], ['date', tk('Until a date…')]]
const HOURS: [number, string][] = [[1, tk('Hour')], [24, tk('24 hours')], [168, tk('7 days')]]
const long = longDateTime
// A <input type="datetime-local"> value, in this device's own time
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

/** How long a ban lasts: for good, a number of days, or until a time someone picks. */
function useLength(start: Length = 'forever') {
  const { t } = useTranslation()
  const [length, setLength] = useState<Length>(start)
  const [date, setDate] = useState(() => local(new Date(Date.now() + 14 * 86_400_000)))
  const ends = length === 'forever' ? null : length === 'date' ? (date ? new Date(date) : null) : new Date(Date.now() + length * 86_400_000)
  const bad = length === 'date' && (!ends || Number.isNaN(ends.getTime()) || ends.getTime() <= Date.now())
  // first: the dialog opens with the keyboard on the chosen length (BanDialog says when)
  const picker = (labelledBy: string, first = false) => (
    <>
      <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby={labelledBy} className={group}>
        {LENGTHS.map(([v, text]) => <button key={String(v)} type="button" role="radio" aria-checked={length === v} autoFocus={first && length === v} onClick={() => setLength(v)} className={seg(length === v)}><ChoiceDot on={length === v} />{t(text)}</button>)}
      </div>
      {length === 'date' && (
        <input type="datetime-local" aria-label={t('When the ban ends')} value={date} min={local(new Date())} onChange={(e) => setDate(e.target.value)}
          className="mt-2.5 block h-11 rounded-10 border border-edge bg-surface px-3 text-[15px] text-ink outline-none focus:border-accent" />
      )}
    </>
  )
  return { length, ends, bad, picker }
}

/**
 * Ban someone: for good or for a while (0.9.12), and, if asked, without what they wrote lately. Once the ban is made,
 * the app's toast says so (no Undo: lifting a ban brings nobody back and no deleted message), from wherever it was
 * opened. `storedReason`: the reason sent when the field is left empty, stored as written (the reports queue's English
 * "Reported: Spam"; lib/storedWords draws it in the reader's language). `onDone`: called, in place of `onClose`, only
 * once the ban is made (the reports queue closes the report then); a refused ban keeps the dialog open with its error.
 */
export function BanDialog({ serverId, serverName, member, onClose, storedReason, onDone }: {
  serverId: string; serverName: string; member: { id: string; name: string }; onClose: () => void; storedReason?: string; onDone?: () => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] = useState('')
  const [deleteHours, setDeleteHours] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { length, ends, bad, picker } = useLength()
  // On a phone the two choices are stacks and the dialog is taller than the screen. A dialog's keyboard goes to its
  // first field, which here is Reason, the last thing in it: it opened scrolled to its foot, its title out of sight.
  // There it opens at its top with the keyboard on the chosen length, and the on-screen keyboard stays down until
  // Reason is pressed. From 768 px it opens on Reason, as it did.
  const phone = !useDesktop()
  const name = member.name
  const ban = async (e: React.FormEvent) => {
    e.preventDefault()
    if (bad) return setError(t('Pick a time ahead for the ban to end.'))
    setBusy(true)
    setError('')
    // How many of their messages went: the server's count; null when none were asked for; 'unsure' when the reply was
    // a failure after the ban was made (deleting what they wrote runs after it, and can fail on its own). `until`: when
    // the ban ends, as made: this dialog's choice, or, after such a failure, the ban found on the list
    let deleted: number | null | 'unsure'
    let until = ends
    try {
      const done = await api.put<{ deleted: number } | undefined>(`/api/servers/${serverId}/bans/${member.id}`, { reason: reason.trim() || storedReason || undefined, ...(ends && { expiresAt: ends.toISOString() }), ...(deleteHours && { deleteHours }) })
      deleted = deleteHours ? done?.deleted ?? 0 : null
    } catch (err) {
      // A 5xx may come after the ban was made: the bans list says whether it was, and a ban that's there is done (the
      // reports queue closes the report as acted; asked again, the server would only answer they aren't a member). Its
      // length is the found ban's: one made by someone else meanwhile may not be this dialog's
      const made = err instanceof ApiError && err.status >= 500 && await api.get<{ bans: { user: { id: string }; expiresAt: string | null }[] }>(`/api/servers/${serverId}/bans`)
        .then((r) => r.bans.find((b) => b.user.id === member.id), () => undefined)
      if (!made) {
        setBusy(false)
        setError(err instanceof ApiError ? err.message : t('Could not ban them.'))
        return
      }
      deleted = deleteHours ? 'unsure' : null
      until = made.expiresAt ? new Date(made.expiresAt) : null
    }
    showUndo([
      until ? t('{{name}} is banned from {{server}} until {{date}}.', { name, server: serverName, date: long(until) }) : t('{{name}} is banned from {{server}} for good.', { name, server: serverName }),
      // Nothing of theirs may have gone, and a ban again can't: the server answers they aren't a member. Delete recent
      // messages, in the menu on their name (not their card, which has no moderation once they've left), works on
      // someone who has left (PersonMenu)
      deleted === null ? '' : deleted === 'unsure' ? t('Their recent messages may not have been deleted: Delete recent messages on their name does it.') : deleted === 0 ? t('They had no messages from then to delete.') : t('{{count}} of their messages deleted.', { count: deleted, defaultValue_one: '{{count}} message of theirs deleted.' }),
      t('Server settings → Bans lifts it.'),
    ].filter(Boolean).join(' '))
    if (onDone) onDone()
    else onClose()
  }
  return (
    <Modal title={t('Ban {{name}} from {{server}}', { name, server: serverName })} onClose={onClose} width={580}>
      <form onSubmit={ban}>
        <p className="text-[15px] leading-normal text-muted">{t('{{name}} leaves {{server}} now and can’t come back until the ban ends or someone lifts it (Server settings → Bans).', { name, server: serverName })}</p>
        <div id="ban-length" className={`${labelClass} mt-4`}>{t('For how long')}</div>
        {picker('ban-length', phone)}
        <p className="mt-2 text-[13px] leading-normal text-muted">
          {length === 'forever' ? t('Until someone lifts it.') : ends && !bad ? t('Ends by itself on {{date}}. {{name}} isn’t brought back: joining again takes an invite.', { date: long(ends), name }) : t('Pick a time ahead.')}
        </p>
        <div id="ban-delete" className={`${labelClass} mt-4`}>{t('Also delete {{name}}’s messages from the last', { name })}</div>
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="ban-delete" className={group}>
          {([[0, ''], ...HOURS] as [number, string][]).map(([v, text]) => <button key={v} type="button" role="radio" aria-checked={deleteHours === v} onClick={() => setDeleteHours(v)} className={seg(deleteHours === v)}><ChoiceDot on={deleteHours === v} />{v === 0 ? t('Nothing', { context: 'delete' }) : t(text)}</button>)}
        </div>
        <p className="mt-2 text-[13px] leading-normal text-muted">{deleteHours ? t('In every channel of {{server}}: messages, replies in threads and forum posts. This can’t be undone.', { server: serverName }) : t('Their messages stay.')}</p>
        <label htmlFor="ban-reason" className={`${labelClass} mt-4`}>{t('Reason (optional)')}</label>
        <Textarea id="ban-reason" rows={2} maxLength={REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={storedReason && reasonWords(storedReason)} />
        <p className="mt-1 text-[13px] text-muted">
          {[storedReason && t('Left empty, it says “{{reason}}”.', { reason: reasonWords(storedReason) }), t('{{name}} sees this. It’s kept in the bans list and the audit log.', { name })].filter(Boolean).join(' ')}
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={dangerButton} disabled={busy}>{busy ? t('Banning…') : length === 'forever' ? t('Ban') : typeof length === 'number' ? t('Ban for {{length}}', { length: unitWords(length, 'day') }) : t('Ban until then')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Change how long someone stays banned. */
export function BanLengthDialog({ serverId, user, expiresAt, onClose }: { serverId: string; user: { id: string; name: string }; expiresAt: string | null; onClose: (changed: boolean) => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { length, ends, bad, picker } = useLength(expiresAt ? 7 : 'forever')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (bad) return setError(t('Pick a time ahead for the ban to end.'))
    setBusy(true)
    setError('')
    try {
      await api.patch(`/api/servers/${serverId}/bans/${user.id}`, { expiresAt: ends ? ends.toISOString() : null })
      onClose(true)
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Could not change the ban.'))
    }
  }
  return (
    <Modal title={t('{{name}}’s ban', { name: user.name })} onClose={() => onClose(false)} width={580}>
      <form onSubmit={save}>
        <p className="text-[15px] leading-normal text-muted">{expiresAt ? t('It ends on {{date}} as things stand. Counted from now:', { date: long(new Date(expiresAt)) }) : t('It lasts until someone lifts it, as things stand. Counted from now:')}</p>
        <div id="ban-new-length" className={`${labelClass} mt-4`}>{t('For how long')}</div>
        {picker('ban-new-length')}
        <p className="mt-2 text-[13px] text-muted">{length === 'forever' ? t('Until someone lifts it.') : ends && !bad ? t('Ends by itself on {{date}}.', { date: long(ends) }) : t('Pick a time ahead.')}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={() => onClose(false)}>{t('Cancel')}</button>
          <button type="submit" disabled={busy} className="inline-flex h-11 items-center rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent hover:bg-accent-dark disabled:opacity-50">{busy ? t('Saving…') : t('Save')}</button>
        </div>
      </form>
    </Modal>
  )
}

interface Count { count: number; channels: { id: string; name: string; count: number }[]; elsewhere: number }

/**
 * Delete what one person wrote lately (0.9.12): in every channel where you
 * hold Manage messages, or in this one only. The count is shown first.
 */
export function DeleteRecentDialog({ serverId, member, channel, onClose }: {
  serverId: string; member: { id: string; name: string }
  // The channel it was opened from, when you moderate it
  channel?: { id: string; name: string } | null
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [hours, setHours] = useState(24)
  const [here, setHere] = useState(false)
  const [found, setFound] = useState<Count | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<number | null>(null)
  const name = member.name
  const scope = here && channel ? `&channelId=${channel.id}` : ''
  useEffect(() => {
    let live = true
    setFound(null)
    setError('')
    api.get<Count>(`/api/servers/${serverId}/members/${member.id}/recent-messages?hours=${hours}${scope}`)
      .then((c) => { if (live) setFound(c) })
      .catch((err) => { if (live) setError(err instanceof ApiError ? err.message : t('Couldn’t count their messages.')) })
    return () => { live = false }
  }, [serverId, member.id, hours, scope]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await api.post<{ deleted: number }>(`/api/servers/${serverId}/members/${member.id}/delete-messages`, { hours, ...(here && channel && { channelId: channel.id }) })
      setDone(res.deleted)
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Couldn’t delete them.'))
    }
  }
  // Where they are ("#art 3, #general 2 and more."), and what stays where you don't moderate: two sentences side by side
  const listed = found ? labelList(found.channels.slice(0, 6).map((c) => `#${c.name} ${c.count}`)) : ''
  const foundWhere = found && [
    found.channels.length > 6 ? t('{{channels}} and more.', { channels: listed }) : `${listed}.`,
    found.elsewhere > 0 && t('{{name}} also wrote {{count}} messages where you don’t hold Manage messages: those stay.', { name, count: found.elsewhere, defaultValue_one: '{{name}} also wrote {{count}} message where you don’t hold Manage messages: it stays.' }),
  ].filter(Boolean).join(' ')
  if (done !== null) {
    return (
      <Modal title={t('Deleted {{count}} messages', { count: done, defaultValue_one: 'Deleted {{count}} message' })} onClose={onClose}>
        <p className="text-[15px] leading-normal text-muted">{t('{{name}}’s messages are gone for everyone, and the audit log says how many.', { name, count: done, defaultValue_one: '{{name}}’s message is gone for everyone, and the audit log says how many.' })}</p>
        <div className="mt-6 flex justify-end"><button type="button" className={secondaryButton} onClick={onClose}>{t('Done')}</button></div>
      </Modal>
    )
  }
  return (
    <Modal title={t('Delete {{name}}’s recent messages', { name })} onClose={onClose} width={540}>
      <form onSubmit={run}>
        <p className="text-[15px] leading-normal text-muted">{t('Messages, replies in threads and forum posts. Older ones stay, and nothing here can be undone.')}</p>
        <div id="recent-hours" className={`${labelClass} mt-4`}>{t('From the last')}</div>
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="recent-hours" className={group}>
          {HOURS.map(([v, text]) => <button key={v} type="button" role="radio" aria-checked={hours === v} onClick={() => setHours(v)} className={seg(hours === v)}><ChoiceDot on={hours === v} />{t(text)}</button>)}
        </div>
        {channel && (
          <>
            <div id="recent-where" className={`${labelClass} mt-4`}>{t('In')}</div>
            <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="recent-where" className={group}>
              <button type="button" role="radio" aria-checked={!here} onClick={() => setHere(false)} className={seg(!here)}><ChoiceDot on={!here} />{t('Every channel I moderate')}</button>
              <button type="button" role="radio" aria-checked={here} onClick={() => setHere(true)} className={seg(here)}><ChoiceDot on={here} /><span className="min-w-0 break-words">{t('{{channel}} only', { channel: `#${channel.name}` })}</span></button>
            </div>
          </>
        )}
        <p role="status" className="mt-4 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-normal">
          {!found ? (error ? '' : t('Counting…')) : found.count === 0 ? (
            found.elsewhere
              ? t('Nothing of {{name}}’s to delete there. {{count}} messages are in channels where you don’t hold Manage messages.', { name, count: found.elsewhere, defaultValue_one: 'Nothing of {{name}}’s to delete there. {{count}} message is in channels where you don’t hold Manage messages.' })
              : t('Nothing of {{name}}’s to delete there.', { name })
          ) : (
            <>
              <strong>{t('{{messages}} in {{channels}}.', { messages: t('{{count}} messages', { count: found.count, defaultValue_one: '{{count}} message' }), channels: t('{{count}} channels', { count: found.channels.length, context: 'found', defaultValue_one: '{{count}} channel' }) })}</strong>{' '}
              {foundWhere}
            </>
          )}
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={dangerButton} disabled={busy || !found?.count}>{busy ? t('Deleting…') : found?.count ? t('Delete {{count}} messages', { count: found.count, defaultValue_one: 'Delete {{count}} message' }) : t('Delete')}</button>
        </div>
      </form>
    </Modal>
  )
}
