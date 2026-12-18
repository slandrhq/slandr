import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HeldMine } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { useHeldStore } from '../../stores/heldStore'
import { threadKey } from '../../stores/messageStore'
import { useLooksOnly } from '../../stores/serverStore'
import { Avatar } from '../ui/Avatar'
import { reachPill } from '../ui/Modal'
import { dateTimeWords, stamp } from '../../lib/clock'

const EMPTY: HeldMine[] = []

/**
 * Your own messages that wait for a moderator (0.9.12), at the end of the
 * channel or thread they were sent in: dimmed, marked, and yours to take
 * back. Nobody else sees them here.
 */
export function HeldMessages({ serverId, serverName, channelId, threadId }: { serverId: string; serverName: string; channelId: string; threadId?: string }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user)
  const held = useHeldStore((s) => s.held[threadId ? threadKey(threadId) : channelId] ?? EMPTY)
  const load = useHeldStore((s) => s.load)
  const remove = useHeldStore((s) => s.remove)
  // Sent while they were a member: read-only now (an instance Admin looking in), it stays for the moderators to answer
  const looksOnly = useLooksOnly(serverId)
  const [busy, setBusy] = useState<string | null>(null)
  // Once for the channel: a thread's list shows what the channel's fetch found for it.
  useEffect(() => { if (serverId && !threadId) void load(channelId) }, [serverId, channelId, threadId, load])
  if (!serverId || !me || !held.length) return null
  return (
    <>
      {held.map((h) => (
        <article key={h.id} aria-label={t('Your message, held for a moderator')} className="mt-2 flex gap-4 rounded-xl bg-warn/10 px-3 py-2.5">
          <div className="w-10 shrink-0 opacity-60"><Avatar id={me.id} name={me.name} image={me.image ?? null} /></div>
          <div className="chat-shows min-w-0 flex-1">
            <div className="chat-words flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="text-[15px] font-semibold opacity-60">{me.name}</span>
              <time className="text-[13px] text-muted" dateTime={h.createdAt} title={dateTimeWords(h.createdAt)}>{stamp(h.createdAt)}</time>
              <span className="inline-flex h-6 items-center gap-1.5 rounded-pill bg-surface px-2.5 text-xs font-bold text-warn">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                {t('Held for a moderator')}
              </span>
            </div>
            {h.title && <div className="mt-0.5 text-[15px] font-semibold opacity-60">{h.title}</div>}
            <p className="chat-words whitespace-pre-wrap break-words text-[15px] leading-relaxed opacity-60">{h.content}</p>
            {h.files > 0 && <p className="text-[13px] text-muted">{t('With {{count}} files', { count: h.files, defaultValue_one: 'With {{count}} file' })}</p>}
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
              <span>{serverName
                ? t('Only you and {{server}}’s moderators see this. It’s posted if one of them says so.', { server: serverName })
                : t('Only you and the moderators see this. It’s posted if one of them says so.')}</span>
              {!looksOnly && <button type="button" disabled={busy === h.id} onClick={() => { setBusy(h.id); void remove(h).catch(() => {}).finally(() => setBusy(null)) }}
                className={`${reachPill} inline-flex h-9 items-center rounded-pill px-2 font-semibold text-accent hover:bg-hover disabled:opacity-50`}>{t('Delete it')}</button>}
            </p>
          </div>
        </article>
      ))}
    </>
  )
}
