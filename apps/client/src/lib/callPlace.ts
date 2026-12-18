import i18n from 'i18next'
import { createContext, useContext, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useServerStore } from '../stores/serverStore'
import { useDmStore } from '../stores/dmStore'
import { useAuthStore } from '../stores/authStore'
import { useVoiceStore } from '../stores/voiceStore'
import { groupTitle } from './groups'
import { useMembers } from './people'
import type { Channel, Member } from './types'

/**
 * The people of a call in a DM or a group (0.9.18), as a server's call has its members: its page provides them, so the
 * call's tiles, faces and cards (components/voice) name them without a server to ask.
 */
export const CallPeople = createContext<Map<string, Member> | null>(null)

const asMember = (p: { id: string; name: string; image: string | null; online?: boolean }): Member =>
  ({ id: p.id, name: p.name, image: p.image, joinedAt: '', online: !!p.online, isOwner: false, role: null, color: null })

/** A conversation's people, you included, as members (for its call). */
export function useConversationPeople(channelId: string | null | undefined): Map<string, Member> {
  const c = useDmStore((s) => (channelId ? s.conversations?.find((x) => x.channelId === channelId) : undefined))
  const me = useAuthStore((s) => s.user)
  return useMemo(() => {
    const out = new Map<string, Member>()
    for (const p of c?.group?.people ?? (c?.person ? [c.person] : [])) out.set(p.id, asMember(p))
    if (me) out.set(me.id, asMember({ id: me.id, name: me.name, image: me.image ?? null, online: true }))
    return out
  }, [c, me])
}

/** The people in a call by id: a server's members, or (serverId null) the conversation's people. */
export function useCallMembers(serverId: string | null, ids: readonly string[], channelId?: string | null): Map<string, Member> {
  const provided = useContext(CallPeople)
  const members = useMembers(provided || !serverId ? '' : serverId, ids)
  const conversation = useConversationPeople(!provided && !serverId ? channelId ?? useVoiceStore.getState().connection?.channelId : null)
  return provided ?? (serverId ? members : conversation)
}

/** Someone in a conversation, by name (a call there says who joined and left aloud). */
export function dmPersonName(channelId: string, userId: string) {
  const c = useDmStore.getState().conversations?.find((x) => x.channelId === channelId)
  return (c?.group?.people ?? (c?.person ? [c.person] : [])).find((p) => p.id === userId)?.name
}

/** What a call in a conversation is called (0.9.18): the other person's name, or the group's. */
export function conversationTitle(channelId: string) {
  const c = useDmStore.getState().conversations?.find((x) => x.channelId === channelId)
  return c ? (c.group ? groupTitle(c.group) : c.person?.name ?? i18n.t('a conversation')) : i18n.t('a conversation')
}

/**
 * Where your call is, as the voice bar, a phone's banner, Home's strip and the desktop app's tray say it: its name,
 * the line under it ("lounge · Workshop", or "Call · Mara" for a call in a DM or a group, 0.9.18), where its page is,
 * and the channel (a server's call). Null with no call.
 */
export function useCallPlace() {
  // (its words drawn again when the language changes)
  const { t } = useTranslation()
  const connection = useVoiceStore((s) => s.connection)
  const channel = useServerStore((s) => (connection?.serverId ? s.channels[connection.serverId]?.find((c) => c.id === connection.channelId) : undefined))
  const server = useServerStore((s) => (connection?.serverId ? s.servers.find((x) => x.id === connection.serverId) : undefined))
  const conversation = useDmStore((s) => (connection && !connection.serverId ? s.conversations?.find((c) => c.channelId === connection.channelId) : undefined))
  if (!connection) return null
  if (!connection.serverId) {
    const title = conversation ? (conversation.group ? groupTitle(conversation.group) : conversation.person?.name ?? t('a conversation')) : t('a conversation')
    return { dm: true as const, name: title, place: t('Call · {{name}}', { name: title }), link: `/dms/${connection.channelId}/call`, channel: undefined as Channel | undefined, serverName: undefined as string | undefined }
  }
  const name = channel?.name ?? t('voice')
  return { dm: false as const, name, place: server?.name ? `${name} · ${server.name}` : name, link: `/channels/${connection.serverId}/${connection.channelId}`, channel, serverName: server?.name }
}
