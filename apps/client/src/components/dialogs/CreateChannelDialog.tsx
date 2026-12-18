import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { ChannelNameSchema, DEFAULT_ROLES, Permissions, hasPermission, issueValues, tk } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import type { Channel, Role } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { Switch } from '../ui/Switch'
import { SpeakerIcon } from '../voice/icons'
import { LimitStepper } from '../voice/MemberLimit'
import { BookIcon } from '../layout/GettingStarted'
import { ForumIcon, GalleryIcon } from '../forum/parts'
import { StageIcon } from '../voice/StageView'
import { byTitle, useOwnerTitle } from '../../lib/ownerTitle'

/** Channel names are lowercase with hyphens; shape them as they're typed. */
export const toChannelName = (value: string) =>
  value.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-_]/g, '').slice(0, 100)

const TYPES = [
  { id: 'text', hint: tk('Messages, threads and pins.') },
  { id: 'voice', hint: tk('Talk live. People drop in and out.') },
  { id: 'pages', hint: tk('Writing that lasts: guides, rules, a wiki.') },
  // 0.9.11
  { id: 'forum', hint: tk('Posts that each keep their own replies: questions, guides, showing work.') },
  { id: 'stage', hint: tk('A few speakers and an audience that listens, for a meeting or a talk.') },
  // 0.9.18: a forum with the Gallery layout, and its card says so
  { id: 'gallery', hint: tk('A forum for pictures: every post starts with one, shown by its first picture.') },
] as const

// The categories a new server starts with, by the names the server gives them, to find where a kind of channel goes
const USUAL_CATEGORY: Record<string, string> = { text: 'Text channels', voice: 'Voice channels', stage: 'Voice channels', pages: 'Pages', forum: 'Forums', gallery: 'Forums' } // i18n-english: compared with the names the server stores

// 'gallery' is made as a forum with the Gallery layout (0.9.18)
type Kind = 'text' | 'voice' | 'pages' | 'forum' | 'stage' | 'gallery'

/**
 * The kind a new channel starts as: what its category already holds, when
 * that's all one kind (the + on Voice channels makes a voice channel), else
 * what an empty category's name says, else text.
 */
function kindFor(all: Channel[], parentId?: string | null): Kind {
  if (!parentId) return 'text'
  const kinds = new Set(all.filter((c) => c.parentId === parentId).map((c): Kind => c.type === 'video' || c.type === 'voice' ? 'voice' : c.type === 'stage' ? 'stage' : c.type === 'pages' ? 'pages' : c.type === 'forum' ? (c.forumLayout === 'gallery' ? 'gallery' : 'forum') : 'text'))
  if (kinds.size === 1) return [...kinds][0]
  if (kinds.size) return 'text'
  const name = all.find((c) => c.id === parentId)?.name.toLowerCase() ?? ''
  return /voice|call|talk/.test(name) ? 'voice' : /page|doc|wiki/.test(name) ? 'pages' : /\b(galler(y|ies)|art|arts|artwork|photos?|screenshots?|show-your-work)\b/.test(name) ? 'gallery' : /forum/.test(name) ? 'forum' : 'text'
}

/** Create a text, voice, pages or (0.9.11) forum channel (4.5, 4.14), or (0.9.18) a gallery: a forum with the Gallery layout. */
export function CreateChannelDialog({ serverId, parentId, onClose }: { serverId: string; parentId?: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const all = useServerStore((s) => s.channels[serverId]) ?? []
  const [type, setType] = useState<Kind>(() => kindFor(all, parentId))
  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [limit, setLimit] = useState(0)
  const [isPrivate, setPrivate] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const upsertChannel = useServerStore((s) => s.upsertChannel)
  // Its category (0.7.5): where it was asked for, or the one that holds this kind of channel.
  const categories = all.filter((c) => c.type === 'category')
  const [chosen, setChosen] = useState<string | null | undefined>(parentId ?? undefined)
  const usual = (kind: string) => categories.find((k) => all.some((c) => c.parentId === k.id && c.type === (kind === 'gallery' ? 'forum' : kind)))?.id
    ?? categories.find((k) => k.name === USUAL_CATEGORY[kind])?.id ?? null
  const category = chosen !== undefined ? chosen : usual(type)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  // Who else sees a private channel (lib/access.ts's seesEveryChannel): the owner, by what the server calls them
  // (0.9.20); whoever can manage channels, named by the seeded Provost while it's the only role that can (under the name
  // it has now; not at all when it's gone, can't, or another role can too, Administrator counting); and the instance's
  // Admins looking in
  const ownTitle = useOwnerTitle(serverId)
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const [provost, setProvost] = useState<{ name: string; asSeeded: boolean } | null>(null)
  useEffect(() => {
    let live = true
    api.get<{ roles: Role[] }>(`/api/servers/${serverId}/roles`).then(({ roles }) => {
      // Unreadable permissions (null) give the plain line: never a name that leaves someone out
      const manages = (x: Role) => { try { return hasPermission(BigInt(x.permissions), Permissions.MANAGE_CHANNELS) } catch { return null } }
      const r = roles.find((x) => x.seeded === 'provost')
      const only = !!r && manages(r) === true && roles.every((x) => x === r || manages(x) === false)
      if (live) setProvost(r && only ? { name: r.name, asSeeded: DEFAULT_ROLES.some((d) => d.seeded === 'provost' && d.name === r.name) } : null)
    }, () => undefined)
    return () => { live = false }
  }, [serverId])
  // People in one call (0.9.18, slice 7b): a channel's own number stays under the instance's
  const peopleMax = Math.min(99, useServerStore((s) => s.access[serverId]?.channelPeopleCeiling) ?? 99)
  const navigate = useNavigate()
  const voice = type === 'voice'
  const pages = type === 'pages'
  const gallery = type === 'gallery'
  const forum = type === 'forum' || gallery
  const stage = type === 'stage'

  // A kind's name, as a kind of channel (short words with other senses elsewhere: "Voice", "Pages", "Stage")
  const typeLabel = (id: Kind) => id === 'text' ? t('Text', { context: 'channel_type' }) : id === 'voice' ? t('Voice', { context: 'channel_type' })
    : id === 'pages' ? t('Pages', { context: 'channel_type' }) : id === 'forum' ? t('Forum', { context: 'channel_type' })
      : id === 'stage' ? t('Stage', { context: 'channel_type' }) : t('Gallery', { context: 'channel_type' })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const parsed = ChannelNameSchema.safeParse(name.replace(/-+$/, ''))
    if (!parsed.success) return setError(t(parsed.error.issues[0].message, issueValues(parsed.error.issues[0])))
    setBusy(true)
    setError('')
    try {
      const { channel } = await api.post<{ channel: Channel }>(`/api/servers/${serverId}/channels`, {
        name: parsed.data,
        type: gallery ? 'forum' : type,
        ...(gallery && { forumLayout: 'gallery' }),
        ...(!voice && !stage && topic.trim() && { topic: topic.trim() }),
        ...(voice && limit > 0 && { memberLimit: limit }),
        ...(isPrivate && { isPrivate: true }),
        ...(category && { parentId: category }),
      })
      upsertChannel({ ...channel, unread: false })
      onClose()
      navigate(`/channels/${serverId}/${channel.id}`)
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403 ? t("You don't have permission to create channels here.") : t('Could not create the channel.'))
      setBusy(false)
    }
  }

  return (
    <Modal title={t('Create a channel')} onClose={onClose} width={620}>
      <form onSubmit={submit}>
        {serverName && <p className="-mt-3 mb-5 text-sm text-muted">{t('In {{server}}', { server: serverName })}</p>}
        <div id="channel-type" className={labelClass}>{t('Type')}</div>
        <div role="radiogroup" aria-labelledby="channel-type" className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {TYPES.map((one) => {
            const on = one.id === type
            return (
              <button key={one.id} type="button" role="radio" aria-checked={on} onClick={() => setType(one.id)}
                className={`flex items-start gap-3 rounded-14 p-4 text-left ${on ? 'border-2 border-accent bg-accent-soft/60' : 'border border-edge bg-surface hover:bg-hover'}`}>
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-10 font-display text-[22px] ${on ? 'bg-accent text-on-accent' : 'bg-selected text-ink-soft'}`}>
                  {one.id === 'text' ? '#' : one.id === 'voice' ? <SpeakerIcon size={18} /> : one.id === 'forum' ? <ForumIcon size={18} /> : one.id === 'gallery' ? <GalleryIcon size={18} /> : one.id === 'stage' ? <StageIcon size={18} /> : <BookIcon size={18} />}
                </span>
                <span>
                  <span className="block text-[15px] font-semibold">{typeLabel(one.id)}</span>
                  <span className="mt-0.5 block text-[13px] leading-snug text-muted">{t(one.hint)}</span>
                </span>
              </button>
            )
          })}
        </div>
        <label htmlFor="channel-name" className={labelClass}>{t('Channel name')}</label>
        <div className={`${inputClass} flex items-center gap-1.5 focus-within:border-accent`}>
          <span className="flex text-muted" aria-hidden="true">{voice ? <SpeakerIcon /> : pages ? <BookIcon size={16} /> : gallery ? <GalleryIcon /> : forum ? <ForumIcon /> : stage ? <StageIcon /> : '#'}</span>
          <input id="channel-name" className="h-full min-w-0 flex-1 bg-transparent outline-none" placeholder={voice ? t('lounge', { context: 'channel_name' }) : pages ? t('handbook', { context: 'channel_name' }) : gallery ? t('show-your-work', { context: 'channel_name' }) : forum ? t('help', { context: 'channel_name' }) : stage ? t('town-hall', { context: 'channel_name' }) : t('new-channel', { context: 'channel_name' })}
            value={name} onChange={(e) => { setName(toChannelName(e.target.value)); setError('') }} required />
        </div>
        <p className="mt-1.5 text-[13px] text-muted">{t('Lowercase letters, numbers and hyphens.')}</p>
        {categories.length > 0 && (
          <>
            <label htmlFor="channel-category" className={`${labelClass} mt-4`}>{t('Category')}</label>
            <Select id="channel-category" variant="field" label={t('Category')} value={category ?? ''} onChange={(k) => setChosen(k || null)}
              options={[...categories.map((k) => ({ value: k.id, label: k.name })), { value: '', label: t('No category') }]} />
            {category && categories.find((k) => k.id === category)?.isPrivate && (
              <p className="mt-1.5 text-[13px] text-muted">{t('That category is private: the channel follows its permissions.')}</p>
            )}
          </>
        )}
        {!voice && !stage && (
          <>
            <label htmlFor="channel-topic" className={`${labelClass} mt-4`}>{forum ? <Trans t={t}>Guidelines <span className="font-normal">(optional)</span></Trans> : <Trans t={t}>Topic <span className="font-normal">(optional)</span></Trans>}</label>
            <input id="channel-topic" className={inputClass} maxLength={1024} placeholder={gallery ? t('What to post, shown above where a post is written') : forum ? t('What to say in a post, shown above where one is written') : t("What's this channel for?")}
              value={topic} onChange={(e) => setTopic(e.target.value)} />
          </>
        )}
        <div className="mt-5 border-b border-line">
          {pages && (
            <div className="border-t border-line py-4">
              <div className="text-[15px] font-semibold">{t('Who can edit pages')}</div>
              <div className="mt-0.5 text-[13px] leading-snug text-muted">
                <Trans t={t}>Roles with <strong className="text-ink">Edit pages</strong>: the Principal and Provosts, unless you change it in Roles. Moderators of this channel can too.</Trans>
              </div>
            </div>
          )}
          {voice && (
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line py-4">
              <div>
                <div className="text-[15px] font-semibold">{t('Member limit')}</div>
                <div className="mt-0.5 text-[13px] leading-snug text-muted">{limit ? t("People who can move members can still join when it's full.") : t('Anyone who can see it can join.')}</div>
              </div>
              <LimitStepper value={Math.min(limit, peopleMax)} max={peopleMax} onChange={setLimit} />
            </div>
          )}
          <div className="flex items-center justify-between gap-6 border-t border-line py-4">
            <div>
              <div id="create-private" className="text-[15px] font-semibold">{t('Private channel')}</div>
              <div className="mt-0.5 text-[13px] leading-snug text-muted">
                {isPrivate ? [
                  !provost ? t('Only the people and roles you add can see it, and anyone who can manage channels.')
                    : provost.asSeeded ? byTitle(ownTitle,
                      () => t('Only the people and roles you add can see it, and anyone who can manage channels: the Principal and Provosts, unless you change it in Roles.'),
                      (title) => t('Only the people and roles you add can see it, and anyone who can manage channels: the {{title}} and Provosts, unless you change it in Roles.', { title }))
                      : byTitle(ownTitle,
                        () => t('Only the people and roles you add can see it, and anyone who can manage channels: the Principal and the {{role}} role, unless you change it in Roles.', { role: provost.name }),
                        (title) => t('Only the people and roles you add can see it, and anyone who can manage channels: the {{title}} and the {{role}} role, unless you change it in Roles.', { title, role: provost.name })),
                  t('{{instance}}’s Admins can see it too if they look in.', { instance: instanceName }),
                ].join(' ')
                  : voice ? (serverName ? t("Everyone in {{server}} can see who's in it and join.", { server: serverName }) : t("Everyone in the server can see who's in it and join."))
                    : serverName ? t('Everyone in {{server}} can read it.', { server: serverName }) : t('Everyone in the server can read it.')}
              </div>
            </div>
            <Switch labelledBy="create-private" on={isPrivate} onChange={setPrivate} />
          </div>
        </div>
        {isPrivate && <p className="mt-2 text-[13px] text-muted">{t("Choose who can see it in the channel's settings afterwards.")}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || !name}>{t('Create channel')}</button>
        </div>
      </form>
    </Modal>
  )
}
