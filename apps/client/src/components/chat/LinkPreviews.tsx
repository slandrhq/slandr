import { useBlur } from '../../lib/sensitive'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { previewLinksOf, tk, type LinkPreview } from '@slandr/shared'
import { api } from '../../lib/api'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useMessageStore } from '../../stores/messageStore'
import { useLooksOnly, useServerStore } from '../../stores/serverStore'
import type { ChatMessage } from '../../lib/types'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { PREVIEW_MARKS, factWords, previewLine } from '../../lib/previewSites'

// One request per link in a message, and one per link in a channel once it has a preview (null: no preview). Asked with
// the message that carries it (0.10.0, S26): the server previews only a link in a message you read, and reads a
// server's lock (0.9.0) from its channel. A link the server couldn't fetch yet (its count of fetches spent) stays a
// plain link until the app loads again.
const known = new Map<string, Promise<LinkPreview | null>>()
async function load(url: string, messageId: string, channelId: string) {
  const inChannel = known.get(`${channelId}|${url}`)
  if (inChannel) return inChannel
  const key = `${messageId}|${url}`
  let found = known.get(key)
  if (!found) {
    found = api.get<{ preview: LinkPreview }>(`/api/link-previews?url=${encodeURIComponent(url)}&messageId=${encodeURIComponent(messageId)}`).then((r) => r.preview, () => null)
    known.set(key, found)
    const answer = found
    void answer.then((p) => { if (p && !known.has(`${channelId}|${url}`)) known.set(`${channelId}|${url}`, answer) })
  }
  return found
}

// What a frame that isn't a video is opened with: Show map, Open, else Play (0.9.20: each kind with its own sentences)
const OPEN_KIND: Partial<Record<LinkPreview['provider'], 'map' | 'open'>> = { openstreetmap: 'map', figma: 'open', pinterest: 'open' }

// A pull request's or a stream's state on its card (0.9.20: each a phrase, drawn with t(); the pill capitalizes it)
const PREVIEW_STATE_WORDS: Record<NonNullable<LinkPreview['state']>, string> = { open: tk('open'), closed: tk('closed'), merged: tk('merged'), live: tk('live') }

const duration = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

/**
 * One preview (3.21); a player only after you press play. The looser list's picture and player (0.9.15) wait for
 * Show picture, unless the channel is marked 18 and over (whoever reads it there has said they're 18 or older).
 */
// blurred (0.9.18): the message is marked Sensitive and not shown, so its cards' pictures are blurred with it
function Card({ p, adultChannel, onRemove, blurred }: { p: LinkPreview; adultChannel: boolean; onRemove?: () => void; blurred?: boolean }) {
  const { t } = useTranslation()
  // A title Slandr made up (a map, an issue with none) in the app's language (0.9.20); a site's own as it gave it
  const title = p.titleFact ? factWords(p.titleFact) : p.title
  const veil = blurred ? { filter: 'blur(16px)', transform: 'scale(1.1)' } : undefined
  const [playing, setPlaying] = useState(false)
  const [shown, setShown] = useState(false)
  const { color, glyph } = PREVIEW_MARKS[p.provider] ?? { color: '#54595d', glyph: '•' }
  const held = p.list === 'looser' && !adultChannel && !shown && !!(p.thumbnailUrl || p.player)
  const video = p.playerSize === 'video' || p.playerSize === 'tall'
  const tall = p.playerSize === 'tall'
  // A bar or a frame of its own height (audio, a map, a design, a pin)
  const bar = typeof p.playerSize === 'number' ? p.playerSize : null
  const openKind = OPEN_KIND[p.provider]
  const openWord = openKind === 'map' ? t('Show map') : openKind === 'open' ? t('Open') : t('Play')
  const player = p.player && playing && (
    <iframe src={p.player} title={title} loading="lazy"
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
      className={`mt-2.5 block w-full rounded-10 border-0 bg-black ${video ? (tall ? 'mx-auto aspect-[9/16] max-w-[240px]' : 'aspect-video') : ''}`}
      style={bar ? { height: bar } : undefined} />
  )
  const thumb = p.thumbnailUrl && !video && !held && (
    <span className={`shrink-0 overflow-hidden rounded-lg ${bar ? 'h-[84px] w-[84px]' : 'h-24 w-24'}`}><img src={p.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" style={veil} /></span>
  )
  return (
    <div className="relative mt-1.5 w-full max-w-[520px] rounded-xl border border-line bg-surface py-3 pl-4 pr-3.5 text-ink" style={{ borderLeft: `4px solid ${color}` }}>
      <div className="flex gap-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-muted">
            <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-5 px-0.5 text-[10px] font-bold text-white" style={{ background: color }} aria-hidden="true">{glyph}</span>
            {p.site}
          </div>
          <a href={p.url} target="_blank" rel="noopener noreferrer nofollow ugc" className="mt-1.5 block text-base font-semibold leading-snug text-accent hover:underline">{title}</a>
          {p.author && <p className="mt-0.5 truncate text-sm text-ink-soft">{p.author}</p>}
          {p.description && <p className={`mt-0.5 text-sm text-ink-soft ${p.author ? 'line-clamp-2' : 'line-clamp-3'}`}>{p.description}</p>}
          {/* A post's own words (the looser list): plain text from the server, shown as text */}
          {p.text && <p className="mt-1 line-clamp-4 whitespace-pre-line break-words text-sm text-ink">{p.text}</p>}
          {(p.state || p.detail) && (
            <div className="mt-2 flex flex-wrap items-center gap-2.5 text-[13px] text-muted">
              {p.state && (
                <span className={`rounded-pill px-2.5 py-0.5 text-xs font-bold capitalize ${p.state === 'open' ? 'bg-[#e2f1e8] text-[#1f6a44]' : p.state === 'merged' ? 'bg-[#ece4f7] text-[#5c3d8f]' : p.state === 'live' ? 'bg-[#c4302b] text-white' : 'bg-hover text-ink-soft'}`}>{PREVIEW_STATE_WORDS[p.state] ? t(PREVIEW_STATE_WORDS[p.state]) : p.state}</span>
              )}
              {p.detail && <span>{previewLine(p)}</span>}
            </div>
          )}
          {held && (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <button type="button" onClick={() => setShown(true)} aria-label={t('Show the picture for {{title}}', { title })}
                className="flex h-9 items-center gap-1.5 rounded-pill border border-edge px-3.5 text-[13px] font-semibold text-ink hover:bg-hover max-md:h-11">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 8" /></svg>
                {p.thumbnailUrl ? t('Show picture') : t('Show player')}
              </button>
              <span className="text-xs text-muted">{t('Held back until you ask: {{site}} isn’t on the trusted list.', { site: p.site })}</span>
            </div>
          )}
          {bar && !held && !playing && p.player && (
            <div className="mt-2.5 flex items-center gap-2.5">
              <button type="button" onClick={() => setPlaying(true)} aria-label={openKind === 'map' ? t('Show map {{title}}', { title }) : openKind === 'open' ? t('Open {{title}}', { title }) : t('Play {{title}}', { title })}
                className="flex h-9 items-center gap-1.5 rounded-pill pl-2.5 pr-3.5 text-[13px] font-semibold text-white max-md:h-11" style={{ background: color }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>{openWord}
              </button>
              <span className="text-xs text-muted">{openKind === 'map' ? t('Loads the map from {{host}}.', { host: new URL(p.player).hostname }) : t('Loads the player from {{host}}.', { host: new URL(p.player).hostname })}</span>
            </div>
          )}
        </div>
        {thumb}
      </div>
      {video && !held && !playing && p.player && (
        <>
          <button type="button" onClick={() => setPlaying(true)} aria-label={t('Play {{title}}', { title })}
            className={`relative mt-2.5 block overflow-hidden rounded-10 bg-[#2a2622] ${tall ? 'mx-auto aspect-[9/16] w-full max-w-[240px]' : 'aspect-video w-full'}`}>
            {p.thumbnailUrl && <img src={p.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" style={veil} />}
            <span className="absolute left-1/2 top-1/2 flex h-12 w-[68px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-14" style={{ background: color }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
            </span>
            {p.duration !== null && <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-semibold text-white">{duration(p.duration)}</span>}
          </button>
          <p className="mt-1.5 text-xs text-muted">{t('The player loads from {{host}} when you press play.', { host: new URL(p.player).hostname })}</p>
        </>
      )}
      {/* A video site's picture with no player here (a Twitch link before the Admin gave its app, say): shown as it is */}
      {video && !held && !p.player && p.thumbnailUrl && <span className="mt-2.5 block aspect-video w-full overflow-hidden rounded-10"><img src={p.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" style={veil} /></span>}
      {player}
      {onRemove && (
        <button type="button" onClick={(e) => { e.stopPropagation(); onRemove() }} aria-label={t('Remove this preview')} title={t('Remove the previews (only you can, as the sender)')}
          className="absolute -right-2.5 -top-2.5 flex h-[26px] w-[26px] items-center justify-center rounded-pill border border-edge bg-surface text-ink-soft shadow-sm hover:bg-hover">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      )}
    </div>
  )
}

/**
 * The previews for a message's links to the two lists' sites (3.21, 0.9.15), unless
 * the instance or you turned them off, or its sender took them away.
 */
export function LinkPreviews({ message }: { message: ChatMessage }) {
  const { t } = useTranslation()
  const instanceOn = useInstanceStore((s) => s.info?.linkPreviews ?? true)
  // The looser list (0.9.15): not even asked about until an Admin turns it on
  const looserOn = useInstanceStore((s) => !!s.info?.loosePreviews)
  const mine = useAuthStore((s) => s.user?.linkPreviews ?? true)
  const me = useAuthStore((s) => s.user?.id)
  const hide = useMessageStore((s) => s.hidePreviews)
  // A Sensitive message (0.9.18): its cards' pictures stay blurred with its own until Show
  const { blurred } = useBlur(message.id, message.sensitive)
  const on = instanceOn && mine && !message.previewsHidden && !message.deleted && !message.pending && !message.failed
  const urls = useMemo(() => (on ? previewLinksOf(message.content, looserOn) : []), [on, looserOn, message.content])
  const [previews, setPreviews] = useState<LinkPreview[]>([])
  // Their sender takes them off, unless they now look into this server read-only as an instance Admin (6.3)
  const looksOnly = useLooksOnly(useServerStore((s) => s.activeChannel?.serverId))
  // A channel marked 18 and over (0.9.12) shows the looser list's pictures at once: whoever reads it said they're 18 or older
  const adultChannel = useServerStore((s) => {
    const serverId = s.activeChannel?.serverId
    const channel = serverId ? s.channels[serverId]?.find((c) => c.id === message.channelId) : undefined
    return !!channel?.ageRestricted && !channel.gated
  })
  // The × asks first (0.9.13): it takes every preview off the message, for everyone, and nothing puts them back
  const [asking, setAsking] = useState(false)
  // Nothing left to ask about (taken off from another device, edited away, previews turned off): the question goes and stays gone
  useEffect(() => { if (!on || !previews.length) setAsking(false) }, [on, previews.length])
  useEffect(() => {
    let live = true
    if (!urls.length) { setPreviews([]); return }
    void Promise.all(urls.map((u) => load(u, message.id, message.channelId))).then((all) => { if (live) setPreviews(all.filter((p): p is LinkPreview => !!p)) })
    return () => { live = false }
  }, [urls, message.id, message.channelId])
  if (!on || !previews.length) return null
  const remove = async () => { hide(message); void api.delete(`/api/messages/${message.id}/previews`).catch(() => {}) }
  const one = previews.length === 1
  return (
    <>
      {previews.map((p) => <Card key={p.url} p={p} adultChannel={adultChannel} blurred={blurred} onRemove={message.authorId === me && !looksOnly ? () => setAsking(true) : undefined} />)}
      {/* On the page itself, not in the message: a tap inside it must not reach the message's own tap (the phone's message sheet) */}
      {asking && createPortal(
        <div data-leave onClick={(e) => e.stopPropagation()}>
          <ConfirmDialog title={one ? t('Remove this preview?') : previews.length === 2 ? t('Remove both previews?') : t('Remove all {{count}} previews?', { count: previews.length })} action={t('Remove')} danger run={remove} onClose={() => setAsking(false)}
            body={one ? t('It comes off your message for everyone, and it can’t be put back. The link stays.') : t('They come off your message for everyone, and they can’t be put back. The links stay.')} />
        </div>,
        document.body,
      )}
    </>
  )
}
