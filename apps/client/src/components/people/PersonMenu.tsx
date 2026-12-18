import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Permissions, type VoiceModerationInput, type VoiceParticipant } from '@slandr/shared'
import { api } from '../../lib/api'
import { mentionInComposer, useComposerOpen } from '../../lib/composerInsert'
import type { Channel, Member } from '../../lib/types'
import { useVoiceSettings } from '../../lib/voiceSettings'
import { useAuthStore } from '../../stores/authStore'
import { useDmStore } from '../../stores/dmStore'
import { useDmCallStore } from '../../stores/dmCallStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useFriendStore } from '../../stores/friendStore'
import { useAdminView, useCan, useServerStore } from '../../stores/serverStore'
import { useStatusDialog } from '../../stores/statusDialog'
import { useVoiceStore } from '../../stores/voiceStore'
import { usePeopleStore } from '../../stores/peopleStore'
import { MemberCard, NicknameDialog, RemoveDialog } from '../chat/MemberCard'
import { BanDialog, DeleteRecentDialog } from '../dialogs/ModerationDialogs'
import { BlockDialog } from '../dialogs/BlockDialog'
import { ReportDialog, TimeoutDialog } from '../dialogs/ReportDialog'
import { Avatar } from '../ui/Avatar'
import { ContextMenu, MenuError, SheetHead, errorWords, type MenuAt, type MenuEntries } from '../ui/ContextMenu'
import { UserCard } from './UserCard'
import { isDemoAccount } from './DemoAccount'
import { ownerOf, useOwnerTitle } from '../../lib/ownerTitle'

/** Who a person's menu is about. */
export interface PersonTarget { id: string; name: string; image: string | null }

type Phase = 'menu' | 'busy' | 'profile' | 'report' | 'block' | 'timeout' | 'nickname' | 'remove' | 'ban' | 'recent'

/**
 * A person's menu (0.9.18, board 18.30), on the members list, a message's name or picture, a mention, a conversation's
 * head, a friend's row or someone in a call: their card's actions in a menu. Profile, Message, the friend request's
 * state, Mention; a Moderate group with only what their rank and your permissions allow (each opens the dialog the card
 * opens); Report and Block. On yourself: Profile, Edit your profile here, Set a status, Mention. In a call, 0.9.9's
 * card first (their volume, Mute for me) and the call's moderation. Call joins with calls in DMs (part two).
 * It stays mounted while a dialog it opened is up; `onClose` when everything is done.
 */
export function PersonMenu({ person, serverId, member: given, at, sheet, mentionIn, mentionThread = null, call, onClose }: {
  person: PersonTarget
  // The server it was opened in: what a member card and moderation need; none in a conversation or a friend's row
  serverId: string | null
  member?: Member
  at: MenuAt
  sheet: boolean
  // The channel whose message box Mention writes into (a thread's, with its parent)
  mentionIn?: string | null
  mentionThread?: string | null
  call?: { channel: Channel; participant: VoiceParticipant | undefined }
  onClose: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const me = useAuthStore((s) => s.user?.id)
  const isMe = me === person.id
  const [phase, setPhase] = useState<Phase>('menu')
  const [error, setError] = useState<string | null>(null)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? ''
  // "Principal of …" in the server's own word for its owner (0.9.20)
  const titled = useOwnerTitle(serverId)
  const member = given
  const name = member?.name ?? person.name
  const lookingIn = !!useAdminView(serverId)

  // Where you stand with them, from your friends list (loaded once if it isn't)
  const friends = useFriendStore((s) => s.data)
  useEffect(() => { if (!friends && !isMe) void useFriendStore.getState().load().catch(() => {}) }, [friends, isMe])
  const relation = !friends ? null
    : friends.friends.some((f) => f.id === person.id) ? 'friends'
    : friends.outgoing.some((f) => f.id === person.id) ? 'sent'
    : friends.incoming.some((f) => f.id === person.id) ? 'received' : 'none'
  const blocked = useFriendStore((s) => s.blocked.has(person.id))
  const bot = !!member?.bot
  // A demo account (0.9.19) takes no messages, friend requests or calls: none offered
  const demo = isDemoAccount(member ?? person)

  // No member record, and the server has answered for them by id (or said they left): no longer a member. Until then
  // (not asked yet, or the read failed) they may well be one, the Principal included
  const gone = usePeopleStore((s) => !member && !!serverId && s.seen[serverId]?.[person.id] !== undefined && !s.members[serverId]?.[person.id])
  const rights = useModeration(serverId ?? '', member, isMe, gone)
  // Chosen: what opens next (a dialog, the card) keeps this mounted as the menu goes; an action keeps it until it's
  // answered, so a refusal can say why
  const staying = useRef(false)
  const go = (p: Phase) => () => { staying.current = true; setPhase(p) }
  const act = (work: () => Promise<unknown>) => {
    staying.current = true
    setPhase('busy')
    work().then(() => onClose(), (err) => setError(errorWords(err)))
  }
  const store = useFriendStore.getState()
  const message = () => act(async () => { const channelId = await useDmStore.getState().open(person.id); navigate(`/dms/${channelId}`) })
  // Call (0.9.18, part two): in your conversation with them, which says it if they don't take calls from you
  const callThem = () => act(async () => { const channelId = await useDmStore.getState().open(person.id); navigate(`/dms/${channelId}`); void useDmCallStore.getState().call(channelId) })
  const callable = !bot && !demo && !blocked && !!useInstanceStore.getState().info?.voiceEnabled
  // Only where a message box for that channel (or thread) is on the page and can be written in
  const writable = useComposerOpen(serverId ? mentionIn : null, mentionThread)
  const mention = mentionIn && serverId && writable ? () => mentionInComposer({ channelId: mentionIn, parentId: mentionThread, id: person.id, name }) : null

  const callItems = useCallItems(serverId ?? '', call, member, name, act)

  // The dialog it opened, once the menu is gone
  if (phase === 'profile') {
    return serverId && member
      ? <MemberCard serverId={serverId} serverName={serverName} member={member} anchor={new DOMRect(at.x, at.y, 0, 0)} sheet={sheet} onClose={onClose} />
      : <UserCard userId={person.id} name={name} image={person.image} at={at} onClose={onClose} serverId={serverId} serverName={serverName || undefined} canReport={!lookingIn} />
  }
  // A person: to the server's moderators when reported from it; with no server, to the instance's Admins (0.9.18)
  if (phase === 'report') return <ReportDialog serverName={serverName || undefined} onClose={onClose} target={{ kind: 'user', userId: person.id, name, serverId }} />
  if (phase === 'block') return <BlockDialog userId={person.id} name={name} serverName={serverName || undefined} onClose={onClose} />
  if (phase === 'timeout' && serverId) return <TimeoutDialog serverId={serverId} serverName={serverName} userId={person.id} name={name} onClose={onClose} />
  if (phase === 'nickname' && serverId && member) return <NicknameDialog serverId={serverId} serverName={serverName} member={member} onClose={onClose} />
  if (phase === 'remove' && serverId && member) return <RemoveDialog serverId={serverId} serverName={serverName} member={member} onClose={onClose} />
  if (phase === 'ban' && serverId) return <BanDialog serverId={serverId} serverName={serverName} member={{ id: person.id, name }} onClose={onClose} />
  if (phase === 'recent' && serverId) return <DeleteRecentDialog serverId={serverId} member={{ id: person.id, name }} channel={rights.hereChannel} onClose={onClose} />
  if (error) return <MenuError title={t('That didn’t work')} message={error} onClose={onClose} />
  if (phase !== 'menu') return null

  const done = () => { if (!staying.current) onClose() }
  const friendItem: MenuEntries[number] = bot || demo || isMe || blocked ? null
    : relation === 'sent' ? { label: t('Friend request sent'), icon: 'friend', muted: true, sub: t('Cancel the request'), onSelect: () => act(() => store.dropRequest(person.id)) }
    : relation === 'received' ? { label: t('Accept friend request'), icon: 'friend', onSelect: () => act(() => store.accept(person.id)) }
    : relation === 'friends' ? (serverId ? null : { label: t('Remove friend'), icon: 'friend', onSelect: () => act(() => store.remove(person.id)) })
    : relation === 'none' ? { label: t('Add friend'), icon: 'friend', onSelect: () => act(() => store.request(person.id)) } : null

  const serverModeration: MenuEntries = [
    rights.any && { kind: 'head', label: t('Moderate') },
    rights.nick && { label: t('Change nickname…'), icon: 'tag', onSelect: go('nickname') },
    rights.timeout && { label: t('Time out…'), icon: 'clock', onSelect: go('timeout') },
    rights.clean && { label: t('Delete recent messages…'), icon: 'broom', onSelect: go('recent') },
    rights.kick && { label: t('Remove from {{server}}…', { server: serverName }), icon: 'leave', danger: true, onSelect: go('remove') },
    rights.ban && { label: t('Ban from {{server}}…', { server: serverName }), icon: 'ban', danger: true, onSelect: go('ban') },
  ]
  const items: MenuEntries = isMe ? [
    { kind: 'head', label: t('{{name}} (you)', { name }) },
    { label: t('Profile'), icon: 'person', onSelect: go('profile') },
    serverId && { label: t('Edit your profile in {{server}}', { server: serverName }), icon: 'edit', onSelect: () => navigate(`/settings/profile?server=${serverId}`) },
    { label: t('Set a status'), icon: 'status', onSelect: () => useStatusDialog.getState().setOpen(true) },
    mention && { label: t('Mention'), icon: 'mention', onSelect: mention },
  ] : [
    { kind: 'head', label: call ? t('{{name}} · in {{channel}}', { name, channel: call.channel.name }) : name },
    ...(call ? callItems.mine : []),
    call && { kind: 'sep' },
    { label: t('Profile'), icon: 'person', onSelect: go('profile') },
    !demo && { label: t('Message'), icon: 'message', onSelect: message },
    !call && callable && { label: t('Call'), icon: 'call', onSelect: callThem },
    !call && friendItem,
    !call && mention && { label: t('Mention'), icon: 'mention', onSelect: mention },
    { kind: 'sep' },
    ...(call ? callItems.moderate : serverModeration),
    { kind: 'sep' },
    !lookingIn && { label: t('Report {{name}}…', { name }), icon: 'report', onSelect: go('report') },
    blocked
      ? { label: t('Unblock {{name}}', { name }), icon: 'block', onSelect: () => act(() => store.unblock(person.id)) }
      // A block needs a link (0.9.18), which an Admin looking in on a server doesn't have
      : !lookingIn && { label: t('Block {{name}}…', { name }), icon: 'block', danger: true, onSelect: go('block') },
  ]
  const head = <SheetHead picture={<Avatar id={person.id} name={name} image={member?.image ?? person.image} size={44} />} name={name}
    sub={call ? t('In {{channel}}', { channel: call.channel.name }) : member ? (demo ? t('Demo account in {{server}}', { server: serverName }) : member.isOwner ? ownerOf(titled, serverName) : t('{{role}} in {{server}}', { role: member.role?.name ?? t('Member'), server: serverName })) : demo ? t('Demo account') : undefined} />
  return <ContextMenu label={name} at={at} sheet={sheet} head={head} items={items} onClose={done} />
}

/**
 * What you may do to them in this server, as their card works it out (MemberCard): below your highest role (the Principal
 * over everyone, nobody over the Principal), and the permission for each.
 */
function useModeration(serverId: string, member: Member | undefined, isMe: boolean, gone: boolean) {
  const access = useServerStore((s) => s.access[serverId])
  const outranks = !!access && !!member && !isMe && !member.isOwner && (access.isOwner || (member.role?.position ?? 0) < (access.rank ?? 0))
  const kick = useCan(serverId, Permissions.KICK_MEMBERS) && outranks
  const timeout = useCan(serverId, Permissions.TIMEOUT_MEMBERS) && outranks
  const ban = useCan(serverId, Permissions.BAN_MEMBERS) && outranks
  const nick = useCan(serverId, Permissions.MANAGE_NICKNAMES) && outranks
  const moderatesSome = useServerStore((st) => !!st.channels[serverId]?.some((c) => c.moderator))
  // Someone no longer a member (left, removed, banned) is nobody's superior: what they left behind can go too, as the
  // server allows (a ban whose deleting failed points here). Someone whose record hasn't arrived isn't offered it
  const clean = (useCan(serverId, Permissions.MANAGE_MESSAGES) || moderatesSome) && !isMe && (member ? !member.isOwner && (outranks || !member.role) : gone)
  const active = useServerStore((s) => (s.activeChannel?.serverId === serverId ? s.channels[serverId]?.find((c) => c.id === s.activeChannel?.channelId) : undefined))
  const managesHere = useCan(serverId, Permissions.MANAGE_MESSAGES)
  const hereChannel = active && active.type !== 'category' && (managesHere || active.moderator) ? { id: active.id, name: active.name } : null
  return { kick, timeout, ban, nick, clean, hereChannel, any: kick || timeout || ban || nick || clean }
}

/**
 * Someone in a call (0.9.9's card, board 18.30's fourth state): their volume and Mute for me (only for you, kept on this
 * device), their share's too while they share; and for whoever may, the call's moderation, as the card had it.
 */
function useCallItems(serverId: string, call: { channel: Channel; participant: VoiceParticipant | undefined } | undefined, member: Member | undefined, name: string, run: (work: () => Promise<unknown>) => void) {
  const { t } = useTranslation()
  const userId = call?.participant?.userId ?? ''
  const saved = useVoiceSettings((s) => s.volumes[userId])
  const setPerson = useVoiceSettings((s) => s.setPerson)
  const savedShare = useVoiceSettings((s) => s.shares[userId])
  const setShare = useVoiceSettings((s) => s.setShare)
  const me = useAuthStore((s) => s.user?.id)
  const access = useServerStore((s) => s.access[serverId])
  const canMute = useCan(serverId, Permissions.MUTE_MEMBERS)
  const canDeafen = useCan(serverId, Permissions.DEAFEN_MEMBERS)
  const canMove = useCan(serverId, Permissions.MOVE_MEMBERS)
  const channels = useServerStore((s) => s.channels[serverId])
  const counts = useVoiceStore((s) => s.participants)
  const toast = useVoiceStore((s) => s.say)
  const callId = call?.channel.id
  const others = useMemo(() => channels?.filter((c) => c.type === 'voice' && c.id !== callId) ?? [], [channels, callId])
  if (!call?.participant) return { mine: [] as MenuEntries, moderate: [] as MenuEntries }
  const p = call.participant
  const volume = saved?.volume ?? 100, muted = !!saved?.muted
  const shareVolume = savedShare?.volume ?? 100, shareMuted = !!savedShare?.muted
  // Nothing on yourself, on the Principal, or on someone not loaded yet (as the card had it): then by rank, or moderating the channel
  const actable = !!access && !!member && member.id !== me && !member.isOwner
  const outranks = actable && (access.isOwner || (member.role?.position ?? 0) < (access.rank ?? 0))
  const mod = actable && !!call.channel.moderator
  const can = { mute: (canMute && outranks) || mod, deafen: (canDeafen && outranks) || mod, move: (canMove && outranks) || mod }
  const act = (body: VoiceModerationInput, said: string) => {
    run(() => api.post(`/api/servers/${serverId}/voice/members/${p.userId}`, body).then(() => toast(said)))
  }
  const mutedForAll = p.serverMuted || p.serverDeafened
  const mine: MenuEntries = [
    { kind: 'slider', label: t('Volume'), value: volume, min: 0, max: 200, step: 5, text: muted ? t('Muted') : t('{{percent}}%', { percent: volume }), disabled: muted, onChange: (v) => setPerson(p.userId, name, { volume: v }) },
    { kind: 'toggle', label: t('Mute for me'), icon: 'mute', sub: t('Others still hear {{name}}.', { name }), checked: muted, onSelect: () => setPerson(p.userId, name, { muted: !muted }) },
    p.screen && { kind: 'slider', label: t('Share’s volume'), value: shareVolume, min: 0, max: 200, step: 5, text: shareMuted ? t('Muted') : t('{{percent}}%', { percent: shareVolume }), disabled: shareMuted, onChange: (v) => setShare(p.userId, { volume: v }) },
    p.screen && { kind: 'toggle', label: t('Mute their share for me'), icon: 'speakerOff', checked: shareMuted, onSelect: () => setShare(p.userId, { muted: !shareMuted }) },
    (volume !== 100 || muted) && { label: t('Back to normal'), stay: true, onSelect: () => useVoiceSettings.getState().resetPerson(p.userId) },
  ]
  const moderate: MenuEntries = (can.mute || can.deafen || can.move) ? [
    { kind: 'head', label: t('Moderate') },
    can.mute && { label: mutedForAll ? t('Unmute for everyone') : t('Mute for everyone'), icon: 'micOff', onSelect: () => act({ action: mutedForAll ? 'unmute' : 'mute' }, mutedForAll ? t('Unmuted {{name}} for everyone', { name }) : t('Muted {{name}} for everyone', { name })) },
    can.mute && { label: p.serverVideoOff ? t('Allow video again') : t('Stop video'), icon: 'eye', onSelect: () => act({ action: p.serverVideoOff ? 'allow-video' : 'stop-video' }, p.serverVideoOff ? t("Allowed {{name}}'s video again", { name }) : t("Stopped {{name}}'s video", { name })) },
    can.mute && (p.screen || p.serverScreenOff) && { label: p.serverScreenOff ? t('Allow screen sharing again') : t('Stop screen share'), icon: 'screenOff', onSelect: () => act({ action: p.serverScreenOff ? 'allow-screen' : 'stop-screen' }, p.serverScreenOff ? t('Allowed {{name}} to share again', { name }) : t("Stopped {{name}}'s screen share", { name })) },
    can.mute && ((p.screen && !p.serverScreenOff) || p.serverScreenSoundOff) && { label: p.serverScreenSoundOff ? t('Allow share’s sound') : t('Turn off share’s sound'), icon: 'speakerOff', onSelect: () => act({ action: p.serverScreenSoundOff ? 'allow-screen-sound' : 'stop-screen-sound' }, p.serverScreenSoundOff ? t("Allowed {{name}}'s share's sound again", { name }) : t("Turned off {{name}}'s share's sound", { name })) },
    can.deafen && { label: p.serverDeafened ? t('Undeafen for everyone') : t('Deafen for everyone'), icon: 'deaf', onSelect: () => act({ action: p.serverDeafened ? 'undeafen' : 'deafen' }, p.serverDeafened ? t('Undeafened {{name}} for everyone', { name }) : t('Deafened {{name}} for everyone', { name })) },
    can.move && others.length > 0 && { kind: 'submenu', label: t('Move to…'), icon: 'move', items: others.map((c) => {
      const n = counts[c.id]?.length ?? 0
      return { label: c.name, hint: c.memberLimit ? `${n}/${c.memberLimit}` : n ? String(n) : undefined, onSelect: () => act({ action: 'move', channelId: c.id }, t('Moved {{name}} to {{channel}}', { name, channel: c.name })) }
    }) },
    can.move && { label: t('Disconnect from {{channel}}', { channel: call.channel.name }), icon: 'leave', danger: true, onSelect: () => act({ action: 'disconnect' }, t('Disconnected {{name}} from {{channel}}', { name, channel: call.channel.name })) },
  ] : []
  return { mine, moderate }
}
