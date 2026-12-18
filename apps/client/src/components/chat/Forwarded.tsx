import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { FORWARD_PLACES_MAX, Permissions, markdownToPlain, type ForwardInfo, type ForwardResult } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import type { ChatMessage, Member } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useDmStore } from '../../stores/dmStore'
import { useE2eeStore } from '../../stores/e2eeStore'
import { gate } from '../../lib/e2ee/sendGate'
import { gifOf, useKlipyOn } from '../../stores/gifStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useMessageStore } from '../../stores/messageStore'
import { useServerStore } from '../../stores/serverStore'
import { Avatar } from '../ui/Avatar'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { Attachments } from './Attachments'
import { MessageGif } from './MessageGif'
import { RichText } from './RichText'
import { clockTime, labelList, shape } from '../../lib/clock'

const NOBODY = new Map<string, Member>()
const dated = shape({ month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const when = (iso: string) => {
  const d = new Date(iso), today = new Date().toDateString() === d.toDateString()
  return today ? clockTime(d) : dated(d)
}

export const ForwardIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 5l7 7-7 7M21 12H9a6 6 0 0 0-6 6v1" />
  </svg>
)

/**
 * Where a forward came from, as this person may know it (0.9.11). The
 * server sends ids only: the channel's name and the way back are shown to
 * someone whose own channel list has it, and nobody else learns its name.
 */
function useForwardSource(source: ForwardInfo['source'], hereServerId: string) {
  const { t } = useTranslation()
  const servers = useServerStore((s) => s.servers)
  const channels = useServerStore((s) => (source?.serverId ? s.channels[source.serverId] : undefined))
  const mine = useDmStore((s) => (source && !source.serverId ? s.conversations?.find((c) => c.channelId === source.channelId) : undefined))
  const server = source?.serverId ? servers.find((x) => x.id === source.serverId) : undefined
  // A server you're in whose channels aren't loaded yet: fetch them, to know whether you can see this one.
  useEffect(() => {
    if (server && !channels) inBackground(useServerStore.getState().loadChannels(server.id))
  }, [server, channels])

  if (!source) return { label: t('Forwarded'), to: null, hidden: '' }
  if (!source.serverId) {
    const to = mine && source.messageId ? `/dms/${source.channelId}?message=${source.messageId}` : null
    return { label: mine?.group ? t('Forwarded from a group') : t('Forwarded from a direct message'), to, hidden: '' }
  }
  if (!server) return { label: t('Forwarded from another server'), to: null, hidden: t('It came from a server you aren’t in, so there’s no way back to it.') }
  if (!channels) return { label: t('Forwarded'), to: null, hidden: '' }
  const channel = channels.find((c) => c.id === source.channelId)
  if (!channel) return { label: t('Forwarded from a private channel'), to: null, hidden: t('You can’t see the channel it came from, so there’s no way back to it and its name isn’t shown.') }
  return {
    label: source.serverId !== hereServerId ? t('Forwarded from {{channel}} in {{server}}', { channel: `#${channel.name}`, server: server.name }) : t('Forwarded from {{channel}}', { channel: `#${channel.name}` }),
    to: source.messageId ? `/channels/${source.serverId}/${source.channelId}?message=${source.messageId}` : null, hidden: '',
  }
}

/** What a forwarded message carries, drawn under the line its sender wrote: who wrote it, when, its text and its files. */
export function ForwardBlock({ message, serverId, compact }: { message: ChatMessage; serverId: string; compact?: boolean }) {
  const { t } = useTranslation()
  const f = message.forward!
  const from = useForwardSource(f.source, serverId)
  // An erased account's (0.9.21): its name blanked with its words
  const name = f.author?.name ?? (f.authorName || t('Deleted User'))
  const gif = gifOf(f.content, useKlipyOn())
  return (
    <div className="mt-1 max-w-[640px] rounded-xl border border-line bg-panel px-3.5 py-3" role="group" aria-label={t('{{label}}: a message from {{name}}', { label: from.label, name })}>
      <div className="flex items-center gap-2 text-[13px] text-muted"><span className="flex shrink-0"><ForwardIcon /></span><span className="min-w-0 truncate">{from.label}</span></div>
      <div className="mt-2 flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0"><Avatar id={f.author?.id} name={name} image={f.author?.image ?? null} size={28} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-semibold">{name}</span>
            <time dateTime={f.sentAt} className="text-xs text-muted">{when(f.sentAt)}</time>
          </div>
          {gif ? <MessageGif {...gif} /> : f.content && <RichText content={f.content} refs={[]} members={NOBODY} me={undefined} className={compact ? 'text-sm' : 'text-[15px]'} />}
          <Attachments files={message.attachments} caption={`${name} · ${when(f.sentAt)}`} messageId={message.id} sensitive={message.sensitive} by={name} />
        </div>
      </div>
      {from.to && <Link to={from.to} className="mt-2 inline-block text-[13px] font-semibold text-accent hover:underline">{t('Open the original')}</Link>}
      {from.hidden && <p className="mt-2 text-[13px] leading-snug text-muted">{from.hidden}</p>}
    </div>
  )
}

interface Place { channelId: string; name: string; sub: string; kind: 'channel' | 'person' | 'group'; encrypted: boolean; avatarId?: string; image?: string | null; find: string }

/**
 * Forward a message (0.9.11): choose up to five places you can post in,
 * add a line of your own, and a copy goes to each. Out of an encrypted
 * conversation, or into one, the server can't do it: this device sends the
 * text itself, and it arrives as an ordinary message.
 */
export function ForwardDialog({ message, serverId, where, onClose }: {
  message: ChatMessage
  // The server it's being forwarded from ('' in a DM), and how to say where that is ("#announcements", "this conversation")
  serverId: string; where: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user)
  const servers = useServerStore((s) => s.servers)
  const channels = useServerStore((s) => s.channels)
  const conversations = useDmStore((s) => s.conversations)
  // (no name: "this instance", its sentence whole, 0.9.20)
  const instanceName = useInstanceStore((s) => s.info?.name)
  const klipyOn = useKlipyOn()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ name: string; why: string }[]>([])
  const [error, setError] = useState('')

  // What goes: a forward forwarded carries the original, not the line that came with it.
  const original = message.forward
    ? { name: message.forward.author?.name ?? (message.forward.authorName || t('Deleted User')), id: message.forward.author?.id, image: message.forward.author?.image ?? null, content: message.forward.content, at: message.forward.sentAt }
    : { name: message.author?.name ?? message.importedAuthor ?? t('Deleted User'), id: message.author?.id, image: message.author?.image ?? null, content: message.poll ? message.poll.question : message.content, at: message.createdAt }
  const files = message.attachments?.length ?? 0
  const sealed = !!message.e2eeEpoch

  // Every server's channels and your conversations, loaded as the dialog opens.
  useEffect(() => {
    for (const s of useServerStore.getState().servers) if (!useServerStore.getState().channels[s.id]) inBackground(useServerStore.getState().loadChannels(s.id))
    if (!useDmStore.getState().conversations) inBackground(useDmStore.getState().load())
  }, [])

  const places = useMemo(() => {
    const out: Place[] = []
    const need = Permissions.SEND_MESSAGES | (files && !sealed ? Permissions.ATTACH_FILES : 0n)
    const inServer = (s: { id: string; name: string }) => {
      for (const c of channels[s.id] ?? []) {
        if (c.type !== 'text') continue
        let mine = 0n
        try { mine = BigInt(c.permissions ?? '0') } catch { /* not told: not listed */ }
        if ((mine & need) !== need) continue
        out.push({ channelId: c.id, name: `#${c.name}`, sub: s.name, kind: 'channel', encrypted: false, find: `${c.name} ${s.name}`.toLowerCase() })
      }
    }
    const here = servers.find((s) => s.id === serverId)
    if (here) inServer(here)
    for (const c of conversations ?? []) {
      // (1.0.0 fix round 1, N4: a conversation still encrypted isn't offered: nothing can be sent there in this version
      // until someone in it continues without encryption)
      if (c.encryption === 'on') continue
      if (c.person) out.push({ channelId: c.channelId, name: c.person.name, sub: t('Direct message'), kind: 'person', encrypted: false, avatarId: c.person.id, image: c.person.image, find: c.person.name.toLowerCase() })
      else if (c.group) {
        const names = c.group.people.filter((p) => p.id !== me?.id).map((p) => p.name)
        const name = c.group.name || labelList(names) || t('A group')
        const first = labelList(names.slice(0, 3))
        const people = names.length > 3 ? t('{{names}} and {{count}} more', { names: first, count: names.length - 3 }) : first
        out.push({ channelId: c.channelId, name, sub: `${t('Group')} · ${people}`, kind: 'group', encrypted: false, find: `${name} ${names.join(' ')}`.toLowerCase() })
      }
    }
    for (const s of servers) if (s.id !== serverId) inServer(s)
    return out
  }, [servers, channels, conversations, serverId, files, sealed, me?.id, t])

  const q = query.trim().toLowerCase().replace(/^[#@]/, '')
  const listed = places.filter((p) => !q || p.find.includes(q) || picked.includes(p.channelId))
  const full = picked.length >= FORWARD_PLACES_MAX
  const toggle = (id: string) => { setFailed([]); setError(''); setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : now.length >= FORWARD_PLACES_MAX ? now : [...now, id])) }
  const nameOf = (id: string) => { const p = places.find((x) => x.channelId === id); return p ? (p.kind === 'channel' ? t('{{channel}} in {{server}}', { channel: p.name, server: p.sub }) : p.name) : t('One place') }

  const send = async () => {
    if (!me || picked.length === 0) return
    setBusy(true); setError(''); setFailed([])
    // The device's own sending: out of an encrypted conversation everything goes this way, and into one always.
    // (A conversation that stopped being encrypted without this device's doing too: there it's asked first, as any message)
    // (0.10.0 E3-4 fix round 5: each place through the send gate, lib/e2ee/sendGate.ts, before anything leaves: the
    // instance copies it, with the note, only where this tab has checked that the conversation isn't encrypted and the lock
    // doesn't hold it; a place not checked in time says so and gets nothing. It used to go by the list alone)
    const wrong: { id: string; name: string; why: string }[] = []
    const answers = await Promise.all(picked.map(async (id) => [id, await gate(id, 'forward')] as const))
    for (const [id, a] of answers) if (a.go === 'hold') wrong.push({ id, name: nameOf(id), why: a.words })
    const open = answers.filter(([, a]) => a.go !== 'hold')
    const byDevice = open.filter(([id, a]) => sealed || a.go !== 'plain' || useE2eeStore.getState().lockHeld(id)).map(([id]) => id)
    const byServer = open.map(([id]) => id).filter((id) => !byDevice.includes(id))
    try {
      if (byServer.length) {
        const { results } = await api.post<{ results: ForwardResult[] }>(`/api/messages/${message.id}/forward`, { to: byServer, note: note.trim() })
        for (const r of results) if (!r.messageId) wrong.push({ id: r.channelId, name: nameOf(r.channelId), why: r.code === 'NOT_FOUND' || r.error === 'Not found' ? t('You can’t post there any more.') : r.error ?? t('That didn’t send.') })
      }
      const text = [note.trim(), original.content].filter(Boolean).join('\n\n')
      if (byDevice.length && !text) for (const id of byDevice) wrong.push({ id, name: nameOf(id), why: t('There’s no text in it for this device to send.') })
      else for (const id of byDevice) useMessageStore.getState().send(id, text, { id: me.id, name: me.name, image: me.image ?? null })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t send.')); setBusy(false); return
    }
    if (wrong.length === 0) return onClose()
    // What went has gone: only the places it didn't reach stay picked.
    setPicked(wrong.map((w) => w.id)); setFailed(wrong); setBusy(false)
  }

  return (
    <Modal title={t('Forward this message')} onClose={onClose} width={580}>
      <div className="rounded-xl border border-line bg-panel px-3.5 py-3">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 shrink-0"><Avatar id={original.id} name={original.name} image={original.image} size={28} /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2"><span className="text-sm font-semibold">{original.name}</span><span className="text-xs text-muted">{when(original.at)} · {where}</span></div>
            {original.content && <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm leading-normal">{gifOf(original.content, klipyOn) ? t('A GIF') : markdownToPlain(original.content)}</p>}
            {files > 0 && <p className="mt-0.5 text-[13px] text-muted">{sealed
              ? t('{{count}} files, which stay here', { count: files, defaultValue_one: '{{count}} file, which stays here' })
              : t('{{count}} files', { count: files, context: 'attached', defaultValue_one: '{{count}} file' })}</p>}
          </div>
        </div>
      </div>
      {sealed && (
        <p role="note" className="mt-3 rounded-xl bg-selected px-3.5 py-3 text-sm leading-snug">
          {instanceName
            ? t('This conversation is encrypted, so {{instance}} can’t copy the message for you. Your device sends its text again, and where it lands it’s an ordinary message from you.', { instance: instanceName })
            : t('This conversation is encrypted, so this instance can’t copy the message for you. Your device sends its text again, and where it lands it’s an ordinary message from you.')}
        </p>
      )}
      <label className="mt-3.5 flex h-11 items-center gap-2.5 rounded-pill border border-edge bg-panel px-3.5 text-muted focus-within:border-accent">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input aria-label={t('Find a channel or a person')} placeholder={t('A channel or a person')} value={query} onChange={(e) => setQuery(e.target.value)}
          className="min-w-0 flex-1 border-none bg-transparent text-[15px] text-ink outline-none" />
      </label>
      <div role="group" aria-label={t('Where to')} className="mt-1.5 max-h-[min(38vh,300px)] overflow-y-auto">
        {listed.length === 0 && <p className="px-1 py-5 text-center text-sm text-muted">{places.length === 0 ? t('Nowhere you can post yet.') : t('Nothing called “{{query}}” that you can post in.', { query: query.trim() })}</p>}
        {listed.map((p, i) => {
          const on = picked.includes(p.channelId)
          return (
            <label key={p.channelId} className={`flex min-h-[52px] cursor-pointer items-center gap-3 px-1 ${i ? 'border-t border-line' : ''} ${!on && full ? 'cursor-default opacity-50' : ''}`}>
              {p.kind === 'channel'
                ? <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-10 bg-selected text-[15px] font-semibold">#</span>
                : <span className="shrink-0"><Avatar id={p.avatarId} name={p.name} image={p.image ?? null} size={32} /></span>}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{p.name}</span>
                <span className="block truncate text-[13px] text-muted">{p.sub}</span>
              </span>
              <CheckboxInput checked={on} disabled={!on && full} onChange={() => toggle(p.channelId)} aria-label={p.kind === 'channel' ? t('{{channel}} in {{server}}', { channel: p.name, server: p.sub }) : p.name} />
            </label>
          )
        })}
      </div>
      {full && <p className="mt-1.5 text-[13px] text-muted">{t('Up to {{count}} places at a time.', { count: FORWARD_PLACES_MAX })}</p>}
      <label htmlFor="forward-note" className="mb-1.5 mt-4 block text-sm font-semibold">{t('Say something with it')}</label>
      <input id="forward-note" value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && picked.length && !busy) void send() }}
        className="h-12 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] outline-none focus:border-accent" />
      {failed.length > 0 && (
        <ul role="alert" className="mt-3 space-y-1 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-3 text-sm text-danger-ink">
          {failed.map((f) => <li key={f.name}><strong className="font-semibold">{f.name}:</strong> {f.why}</li>)}
        </ul>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
        <span className="min-w-0 flex-1 basis-56 text-[13px] leading-snug text-muted">{t('Only places you can post in are listed.')}{files > 0 && !sealed ? ` ${t('Files go with it.')}` : ''}</span>
        <button type="button" onClick={onClose} className={secondaryButton}>{failed.length ? t('Done') : t('Cancel')}</button>
        <button type="button" onClick={() => void send()} disabled={picked.length === 0 || busy} className={primaryButton}>
          {busy ? t('Forwarding…') : failed.length ? t('Try again') : picked.length > 1 ? t('Forward to {{count}}', { count: picked.length }) : t('Forward')}
        </button>
      </div>
    </Modal>
  )
}
