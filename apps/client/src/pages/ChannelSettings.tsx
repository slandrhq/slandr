import { useEffect, useState } from 'react'
import { useTitle } from '../lib/title'
import { PageBones } from '../components/ui/Bones'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ChannelNameSchema, Permissions, SLOW_MODE_SECONDS, TALK_LIMIT_MAX, TALK_LIMIT_MIN, issueValues, reasonInSentence } from '@slandr/shared'
import { api, ApiError, inBackground } from '../lib/api'
import type { Channel } from '../lib/types'
import { useLock, waitWords } from '../lib/locks'
import { LockIcon, LockedNote } from '../components/ui/LockedNote'
import { useCan, useServerStore } from '../stores/serverStore'
import { SettingsLayout, icons } from '../components/layout/SettingsLayout'
import { PageHeader, SaveBar } from '../components/layout/SettingsPage'
import { withoutAsking } from '../lib/leaveGuard'
import { Modal, dangerButton, inputClass, labelClass, reachSmallEdged, secondaryButton } from '../components/ui/Modal'
import { toChannelName } from '../components/dialogs/CreateChannelDialog'
import { ChannelAccessPanel } from '../components/channel/ChannelAccessPanel'
import { ChannelPermissions } from '../components/channel/ChannelPermissions'
import { ChannelWebhooks } from '../components/channel/ChannelWebhooks'
import { ForumSettings } from '../components/forum/ForumSettings'
import { ForumIcon, ForumMark } from '../components/forum/parts'
import { Switch } from '../components/ui/Switch'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../components/ui/Choice'
import { Textarea } from '../components/ui/Textarea'
import { BookIcon } from '../components/layout/GettingStarted'
import { InfoIcon, SpeakerIcon } from '../components/voice/icons'
import { useInstanceStore } from '../stores/instanceStore'
import { useVoiceStore } from '../stores/voiceStore'
import { LimitStepper } from '../components/voice/MemberLimit'

/** /channels/:serverId/:channelId/settings: a channel's name, topic, who can see it, moderators, deletion (4.1). */
export default function ChannelSettings() {
  const { t } = useTranslation()
  const { serverId = '', channelId = '', section } = useParams()
  // Settings locked by an instance Admin (0.9.0): voice channels take at most so many
  const videoLock = useLock(serverId, 'video')
  const limitCap = videoLock?.value.memberLimitMax ?? null
  // A slow mode floor (0.9.21): the steps under it can't be picked, and the channel waits at least that long
  const slowLock = useLock(serverId, 'slowMode')
  const slowFloor = slowLock?.value.seconds ?? 0
  const navigate = useNavigate()
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const channels = useServerStore((s) => s.channels[serverId])
  const loadChannels = useServerStore((s) => s.loadChannels)
  const access = useServerStore((s) => s.access[serverId])
  const loadAccess = useServerStore((s) => s.loadAccess)
  const upsertChannel = useServerStore((s) => s.upsertChannel)
  const removeChannel = useServerStore((s) => s.removeChannel)
  const canManage = useCan(serverId, Permissions.MANAGE_CHANNELS)
  const channel = channels?.find((c) => c.id === channelId)
  useTitle(section === 'permissions' ? t('Permissions') : section === 'tags' ? t('Tags and posts') : section === 'webhooks' ? t('Webhooks') : t('Overview'), channel ? (channel.type === 'text' ? `#${channel.name}` : channel.name) : undefined, t('Channel settings'))

  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => { if (!serversLoaded) inBackground(loadServers()) }, [serversLoaded, loadServers])
  useEffect(() => { if (!channels) void loadChannels(serverId).catch(() => {}) }, [serverId, channels, loadChannels])
  useEffect(() => { void loadAccess(serverId).catch(() => {}) }, [serverId, loadAccess])
  // Fill the form once the channel is known (and again if it changes live).
  useEffect(() => {
    if (channel) { setName(channel.name); setTopic(channel.topic ?? '') }
  }, [channel?.name, channel?.topic]) // eslint-disable-line react-hooks/exhaustive-deps
  // Off to another section, the form is as saved again (0.9.18, 5d): after "Leave without saving" to Permissions,
  // coming back to Overview showed the typed name and the save bar
  useEffect(() => {
    if (section && channel) { setName(channel.name); setTopic(channel.topic ?? ''); setStatus(null) }
  }, [section]) // eslint-disable-line react-hooks/exhaustive-deps

  // People talking at once (0.9.18, part seven): the instance's ceiling for one channel
  const ceiling = useServerStore((s) => s.access[serverId]?.talkingCeiling ?? TALK_LIMIT_MAX)
  // People in one call (0.9.18, slice 7b): the instance's for any one call, which a channel's own stays under
  const peopleCeiling = useServerStore((s) => s.access[serverId]?.channelPeopleCeiling)
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('This instance')

  const back = `/channels/${serverId}/${channelId}`
  // Deleted (here or by someone else) or never existed.
  if (channels && !channel) return <Navigate to={`/channels/${serverId}`} replace />
  if (access && !canManage) return <Navigate to={back} replace />
  if (!channel || !access) return <PageBones label={t('Loading channel settings')} />

  // A stage (0.9.11) is set up like a voice channel, without a limit on people
  const isStage = channel.type === 'stage'
  const isVoice = channel.type === 'voice' || isStage
  // A pages channel (0.7.4): named without #, and no slow mode (nothing's posted but discussions).
  const isPages = channel.type === 'pages'
  // A category (0.7.5): any name, no topic or slow mode; its channels and whether they follow it.
  const isCategory = channel.type === 'category'
  // A forum (0.9.11): named without #; its topic is its guidelines
  const isForum = channel.type === 'forum'
  const inIt = isCategory ? (channels ?? []).filter((c) => c.parentId === channel.id) : []
  const mark = isCategory ? null : isVoice ? <span className="inline-flex align-middle text-muted"><SpeakerIcon size={20} /></span>
    : isPages ? <span className="inline-flex align-middle text-muted"><BookIcon size={20} /></span>
    : isForum ? <span className="inline-flex align-middle text-muted"><ForumMark gallery={channel.forumLayout === 'gallery'} size={20} /></span> : <span className="font-normal text-muted">#</span>
  const label = isVoice || isPages || isCategory || isForum ? channel.name : `#${channel.name}`
  const dirty = name !== channel.name || (!isVoice && !isCategory && topic.trim() !== (channel.topic ?? ''))
  // Age-restricted (0.9.12) saves as it's switched.
  const setAgeRestricted = async (ageRestricted: boolean) => {
    try {
      const { channel: updated } = await api.patch<{ channel: Channel }>(`/api/servers/${serverId}/channels/${channelId}`, { ageRestricted })
      upsertChannel({ ...channel!, ageRestricted: updated.ageRestricted })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not change that.') })
    }
  }
  // Slow mode (4.9) saves as it's picked.
  const setSlow = async (slowModeSeconds: number) => {
    setStatus(null)
    try {
      const { channel: updated } = await api.patch<{ channel: Channel }>(`/api/servers/${serverId}/channels/${channelId}`, { slowModeSeconds })
      upsertChannel(updated)
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not change slow mode.') })
    }
  }
  // People talking at once (0.9.18, part seven): its own number, saved as it's changed, under the instance's ceiling
  const talkMax = Math.min(TALK_LIMIT_MAX, ceiling)
  const setTalkLimit = async (talkLimit: number | null) => {
    setStatus(null)
    try {
      const { channel: updated } = await api.patch<{ channel: Channel }>(`/api/servers/${serverId}/channels/${channelId}`, { talkLimit })
      upsertChannel(updated)
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not change how many talk at once.') })
    }
  }
  // A voice channel's limit (4.6) saves as it's changed, under the instance's number for one call and an Admin's lock
  const peopleMax = Math.min(limitCap ?? 99, peopleCeiling ?? 99)
  const setLimit = async (memberLimit: number | null) => {
    setStatus(null)
    try {
      const { channel: updated } = await api.patch<{ channel: Channel }>(`/api/servers/${serverId}/channels/${channelId}`, { memberLimit })
      upsertChannel(updated)
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not change the limit.') })
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    const parsed = isCategory ? { success: true as const, data: name.trim() } : ChannelNameSchema.safeParse(name.replace(/-+$/, ''))
    // (the schema's words: the shared package's catalog keys)
    if (!parsed.success) return setStatus({ kind: 'error', text: t(parsed.error.issues[0].message, issueValues(parsed.error.issues[0])) })
    if (!parsed.data) return
    setBusy(true)
    setStatus(null)
    try {
      const { channel: updated } = await api.patch<{ channel: Channel }>(`/api/servers/${serverId}/channels/${channelId}`, {
        name: parsed.data,
        ...(!isVoice && !isCategory && { topic: topic.trim() || null }),
      })
      upsertChannel(updated)
      setStatus({ kind: 'saved', text: t('Saved.') })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not save.') })
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    setBusy(true)
    try {
      const answer = await api.delete<{ deleting?: boolean } | undefined>(`/api/servers/${serverId}/channels/${channelId}`)
      if (answer?.deleting) {
        // There's a lot in it: it stays in the list until the server says it's gone
        withoutAsking(() => navigate(`/channels/${serverId}`, { replace: true }))
        useVoiceStore.getState().say(t('{{channel}} is being deleted. It disappears when everything in it is gone.', { channel: label }))
        return
      }
      // Leave first, straight to where we're going: dropping the channel
      // while this page is up sets off its own "channel gone" redirect, and
      // chained redirects could leave a blank page. (An unsaved name goes with the channel: no question.)
      withoutAsking(() => navigate(`/channels/${serverId}`, { replace: true }))
      removeChannel(serverId, channelId)
    } catch (err) {
      setConfirming(false)
      setBusy(false)
      // (one that stopped on the way says what's gone)
      setStatus({ kind: 'error', text: err instanceof ApiError && err.body.code === 'DELETION_STOPPED' ? err.message : t('Could not delete the channel.') })
    }
  }

  return (
    <SettingsLayout
      back={{ to: back, label: server ? t('Back to {{server}}', { server: server.name }) : t('Back to the server') }}
      heading={<>{mark} {channel.name}</>}
      wide={section === 'permissions'}
      subheading={isStage ? t('Stage settings') : isVoice ? t('Voice channel settings') : isPages ? t('Pages channel settings') : isCategory ? t('Category settings') : isForum ? (channel.forumLayout === 'gallery' ? t('Gallery settings') : t('Forum settings')) : t('Channel settings')}
      items={[
        { to: `${back}/settings`, label: t('Overview'), icon: icons.overview },
        // A forum's tags, and what it asks of a post (0.9.11)
        ...(isForum ? [{ to: `${back}/settings/tags`, label: t('Tags and posts'), icon: <ForumIcon size={20} /> }] : []),
        // Per-channel permissions (0.7.5)
        { to: `${back}/settings/permissions`, label: t('Permissions'), icon: icons.roles },
        // Incoming webhooks (0.8.0): text channels only
        ...(channel.type === 'text' || isForum ? [{ to: `${back}/settings/webhooks`, label: t('Webhooks'), icon: icons.webhooks }] : []),
      ]}
    >
      {section === 'permissions' ? <ChannelPermissions key={channel.id} serverId={serverId} channel={channel} />
        : section === 'tags' && isForum ? <ForumSettings key={channel.id} serverId={serverId} channel={channel} />
        : section === 'webhooks' && (channel.type === 'text' || isForum) ? <ChannelWebhooks key={channel.id} serverId={serverId} channelId={channel.id} channelName={channel.name} /> : <div className="flow-2">
          <PageHeader title={t('Overview')} sub={isVoice ? t('Basic details for {{channel}}, and who can join it.', { channel: label }) : t('Basic details for {{channel}}, and who can see it.', { channel: label })} />

          <form id="channel-overview" onSubmit={save}>
            <label htmlFor="settings-channel-name" className={labelClass}>{isCategory ? t('Category name') : t('Channel name')}</label>
            <div className={`${inputClass} mb-5 flex items-center gap-1 focus-within:border-accent`}>
              {!isCategory && <span className="flex text-muted" aria-hidden="true">{isVoice ? <SpeakerIcon /> : isPages ? <BookIcon size={16} /> : isForum ? <ForumMark gallery={channel.forumLayout === 'gallery'} /> : '#'}</span>}
              <input id="settings-channel-name" className="h-full min-w-0 flex-1 bg-transparent outline-none" maxLength={100}
                value={name} onChange={(e) => { setName(isCategory ? e.target.value : toChannelName(e.target.value)); setStatus(null) }} required />
            </div>
            {!isVoice && !isCategory && (
              <>
                <label htmlFor="settings-channel-topic" className={labelClass}>{isForum ? t('Guidelines') : t('Topic')}</label>
                <Textarea id="settings-channel-topic" rows={isForum ? 3 : 2} maxLength={1024} placeholder={isForum ? t('What to say in a post. Shown above where one is written.') : t("What's this channel for?")}
                  value={topic} onChange={(e) => { setTopic(e.target.value); setStatus(null) }} />
              </>
            )}
            {status?.kind === 'error' && !dirty && <p role="alert" className="mt-3 text-sm text-danger">{status.text}</p>}
          </form>
          <SaveBar form="channel-overview" dirty={dirty} busy={busy} saved={status?.kind === 'saved'} error={status?.kind === 'error' ? status.text : undefined} disabled={!name}
            onUndo={() => { setName(channel.name); setTopic(channel.topic ?? ''); setStatus(null) }} />

          {isCategory && (
            <section className="mt-8">
              <h2 className="mb-1 text-[15px] font-semibold">{t('Channels in {{category}}', { category: channel.name })}</h2>
              <p className="mb-2 text-[13px] text-muted">{t('Synced channels follow {{category}}’s permissions; the others keep their own.', { category: channel.name })}</p>
              {inIt.length === 0 && <p className="text-sm text-muted">{t('None yet.')}</p>}
              {inIt.map((c) => (
                <div key={c.id} className="flex h-[52px] items-center gap-3 border-t border-line">
                  <span className="text-muted">{c.type === 'voice' ? <SpeakerIcon /> : c.type === 'pages' ? <BookIcon size={16} /> : '#'}</span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{c.name}</span>
                  {c.permissionsSynced
                    ? <span className="text-[13px] text-ok">{t('Synced')}</span>
                    : <button onClick={() => void api.post(`/api/servers/${serverId}/channels/${c.id}/permissions/sync`).then(() => upsertChannel({ ...c, permissionsSynced: true })).catch(() => setStatus({ kind: 'error', text: t('Could not sync it.') }))}
                        className={`${reachSmallEdged} h-8 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover`}>{t('Sync with {{category}}', { category: channel.name })}</button>}
                </div>
              ))}
            </section>
          )}

          {!isVoice && !isPages && !isCategory && (
            <div className="mt-8 border-t border-line py-5">
              <div id="slow-mode" className="text-[15px] font-semibold">{t('Slow mode')}</div>
              <div className="mb-3 mt-0.5 text-[13px] leading-snug text-muted">{t('How long each person waits between messages in {{channel}}. Everyone waits, moderators and the Principal included.', { channel: label })}</div>
              <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="slow-mode" className={`${choiceGroup} md:inline-flex md:flex-wrap`}>
                {SLOW_MODE_SECONDS.map((sec) => {
                  // What the channel waits: its own, or the floor where that's longer
                  const on = Math.max(channel.slowModeSeconds ?? 0, slowFloor) === sec
                  return (
                    <button key={sec} type="button" role="radio" aria-checked={on} disabled={sec < slowFloor} onClick={() => void setSlow(sec)}
                      className={`${choiceOption(on)} md:px-3 disabled:cursor-not-allowed disabled:opacity-45`}>
                      <ChoiceDot on={on} />{sec === 0 ? t('Off') : sec < 60 ? t('{{count}}s', { count: sec }) : sec < 3600 ? t('{{count}} min', { count: sec / 60 }) : t('1 hour')}
                    </button>
                  )
                })}
              </div>
              {slowLock && (
                <p role="note" className="mt-3 flex items-start gap-1.5 text-[13px] text-muted">
                  <span className="mt-0.5 shrink-0"><LockIcon /></span>
                  <span>{reasonInSentence(slowLock.reason)
                    ? t('At least {{length}}, set by an instance Admin: {{reason}}.', { length: waitWords(slowFloor), reason: reasonInSentence(slowLock.reason) })
                    : t('At least {{length}}, set by an instance Admin.', { length: waitWords(slowFloor) })}</span>
                </p>
              )}
            </div>
          )}

          {!isCategory && (
            <div className="border-t border-line py-5">
              <div className="flex items-start justify-between gap-6">
                <div className="min-w-0">
                  <div id="age-restricted" className="text-[15px] font-semibold">{t('Age-restricted')}</div>
                  <div className="mt-0.5 text-[13px] leading-normal text-muted">
                    {t('Before seeing anything in {{channel}}, a person is asked once whether they’re 18 or older. Until someone has said yes, the channel shows its name and the question and no messages; nothing in it turns up in their search, in link previews or in a notification; and visitors who aren’t signed in never see it.', { channel: label })}
                  </div>
                </div>
                <Switch labelledBy="age-restricted" on={!!channel.ageRestricted} onChange={(on) => void setAgeRestricted(on)} />
              </div>
              {channel.ageRestricted && (
                <p className="mt-3 rounded-xl bg-accent-soft px-3.5 py-3 text-[13px] leading-normal">
                  {t('Slandr asks and remembers the answer. It doesn’t check anyone’s age, and it can’t. What belongs in a channel like this is still up to this server’s rules and the instance’s.')}
                </p>
              )}
            </div>
          )}

          {isVoice && !isStage && (
            <div className="mt-8 border-t border-line py-5">
              <div className="flex items-center justify-between gap-6">
                <div>
                  <div id="limit-on" className="text-[15px] font-semibold">{t('Limit how many people can join')}</div>
                  <div className="mt-0.5 text-[13px] leading-snug text-muted">{t("People who can move members can still join when it's full, and bring others in.")}</div>
                </div>
                <Switch labelledBy="limit-on" on={!!channel.memberLimit} disabled={!!limitCap} onChange={(on) => void setLimit(on ? Math.min(8, peopleMax) : null)} />
              </div>
              {!!channel.memberLimit && (
                <div className="mt-4 flex items-center gap-3.5 text-sm text-ink-soft">
                  <LimitStepper value={Math.min(channel.memberLimit, peopleMax)} min={1} max={peopleMax} label={t('People at a time')} onChange={(n) => void setLimit(n || 1)} />
                  <span>{t('people at a time')}</span>
                </div>
              )}
              {limitCap && <LockedNote lock={videoLock} className="mt-3" />}
              {/* People in one call (0.9.18, slice 7b): the instance's number, which holds for everyone, moderators too */}
              {!!peopleCeiling && (
                <p className="mt-3 flex items-start gap-2 text-[13px] leading-snug text-muted">
                  <span className="mt-px flex shrink-0"><InfoIcon /></span>
                  <span>{channel.memberLimit
                    ? t('Up to {{max}}. {{instance}} takes {{ceiling}} in any one call, for everyone, moderators too.', { max: peopleMax, instance: instanceName, ceiling: peopleCeiling })
                    : t('Off: {{instance}}’s {{ceiling}} for any one call holds, for everyone, moderators too.', { instance: instanceName, ceiling: peopleCeiling })}</span>
                </p>
              )}
              {/* People talking at once (0.9.18, part seven): off, or 2 to 10, never above the instance's number for one channel. A stage has no row */}
              <div className="mt-6 flex items-center justify-between gap-6">
                <div>
                  <div id="talk-on" className="text-[15px] font-semibold">{t('Limit how many people talk at once')}</div>
                  <div className="mt-0.5 text-[13px] leading-snug text-muted">{t('When that many are talking, the next to unmute waits in a line for a place. People who can mute members are never held.')}</div>
                </div>
                <Switch labelledBy="talk-on" on={!!channel.talkLimit} disabled={talkMax < TALK_LIMIT_MIN} onChange={(on) => void setTalkLimit(on ? Math.min(8, talkMax) : null)} />
              </div>
              {!!channel.talkLimit && (
                <div className="mt-4 flex items-center gap-3.5 text-sm text-ink-soft">
                  <LimitStepper value={Math.min(channel.talkLimit, talkMax)} min={TALK_LIMIT_MIN} max={talkMax} label={t('People talking at once')} onChange={(n) => void setTalkLimit(Math.max(TALK_LIMIT_MIN, n))} />
                  <span>{t('people talking at once')}</span>
                </div>
              )}
              <p className="mt-3 flex items-start gap-2 text-[13px] leading-snug text-muted">
                <span className="mt-px flex shrink-0"><InfoIcon /></span>
                {talkMax < TALK_LIMIT_MAX
                  ? <span>{talkMax < TALK_LIMIT_MIN
                    ? t('{{instance}} allows {{ceiling}} talking in any one channel, so a channel can’t set a number of its own.', { instance: instanceName, ceiling })
                    : t('{{instance}} allows {{ceiling}} talking in any one channel, so this goes up to {{max}}.', { instance: instanceName, ceiling, max: talkMax })}</span>
                  : <span>{channel.talkLimit
                    ? t('From {{min}} to {{max}}, and never above {{instance}}’s {{ceiling}} for any one channel.', { min: TALK_LIMIT_MIN, max: TALK_LIMIT_MAX, instance: instanceName, ceiling })
                    : t('Off: {{instance}}’s {{ceiling}} for any one channel holds.', { instance: instanceName, ceiling })}</span>}
              </p>
            </div>
          )}

          <ChannelAccessPanel serverId={serverId} channel={channel} />

          <section className="mt-12 rounded-14 border border-danger-line bg-danger-soft p-5">
            <h2 className="text-[15px] font-semibold text-danger-ink">{isCategory ? t('Delete category') : t('Delete channel')}</h2>
            <p className="mb-3.5 mt-1 text-[13px] leading-relaxed text-danger-muted">
              {isCategory ? t('Deletes {{channel}}. Its channels stay, above every category, keeping the permissions they have.', { channel: label }) : isVoice ? t('Permanently deletes {{channel}}. Anyone in it is disconnected.', { channel: label }) : isPages ? t('Permanently deletes {{channel}}, its pages and their discussions.', { channel: label }) : t('Permanently deletes {{channel}} and everything posted in it.', { channel: label })} {!isCategory && t('Its files go first, then its messages, then the channel itself.')} {t('This cannot be undone.')}
            </p>
            <button onClick={() => setConfirming(true)} className="h-11 rounded-pill bg-danger px-4 text-sm font-semibold text-on-danger hover:opacity-90 md:h-10">
              {t('Delete {{channel}}', { channel: label })}
            </button>
          </section>

      </div>}
      {confirming && (
        <Modal title={t('Delete {{channel}}?', { channel: label })} onClose={() => setConfirming(false)}>
          <p className="text-[15px] text-muted">{isCategory ? t('{{channel}} goes for everyone; its channels stay.', { channel: label }) : isVoice ? t('{{channel}} will be gone for everyone, and anyone in it is disconnected.', { channel: label }) : isPages ? t('{{channel}}’s pages and their discussions will be gone for everyone.', { channel: label }) : t('Everything posted in {{channel}} will be gone for everyone.', { channel: label })} {t('This cannot be undone.')}</p>
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setConfirming(false)}>{t('Cancel')}</button>
            <button className={dangerButton}
              onClick={() => void remove()} disabled={busy}>{isCategory ? t('Delete category') : t('Delete channel')}</button>
          </div>
        </Modal>
      )}
    </SettingsLayout>
  )
}
