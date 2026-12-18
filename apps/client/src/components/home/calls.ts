import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { StageState, VoiceParticipant } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { useFriendStore } from '../../stores/friendStore'
import { useLiveNowStore } from '../../stores/homeStore'
import { useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import type { ServerSummary } from '../../lib/types'

/** A call going on in one of your servers, in a channel you can see: a voice channel with someone in it, or a live stage. */
export interface LiveCall {
  channelId: string
  server: ServerSummary
  name: string
  type: 'voice' | 'stage'
  people: VoiceParticipant[]
  stage: StageState | null
  /** How many of its people are your friends */
  friends: number
  /** You're in it */
  mine: boolean
}

/**
 * The calls going on across your servers (0.9.14): who is in them from voiceStore (seeded for every server by
 * GET /api/users/me/voice, kept live by voice:join, voice:leave and stage:updated), where they are from that answer
 * or a channel list already loaded. Friends' calls first, then the most people. Null until Home has asked.
 */
export function useLiveCalls(): LiveCall[] | null {
  const places = useLiveNowStore((s) => s.places)
  const participants = useVoiceStore((s) => s.participants)
  const stages = useVoiceStore((s) => s.stages)
  const servers = useServerStore((s) => s.servers)
  const lists = useServerStore((s) => s.channels)
  const friendList = useFriendStore((s) => s.data?.friends)
  const me = useAuthStore((s) => s.user?.id)
  return useMemo(() => {
    if (!places) return null
    const yours = new Map(servers.filter((s) => !s.adminView).map((s) => [s.id, s]))
    const friends = new Set((friendList ?? []).map((f) => f.id))
    // Where each channel is: Home's answer first, then the channel lists this tab has loaded
    const where = new Map<string, { serverId: string; name: string; type: 'voice' | 'stage' }>()
    for (const [serverId, list] of Object.entries(lists)) for (const c of list) if (c.type === 'voice' || c.type === 'stage') where.set(c.id, { serverId, name: c.name, type: c.type })
    for (const [id, p] of Object.entries(places)) where.set(id, p)
    const out: LiveCall[] = []
    for (const channelId of new Set([...Object.keys(participants), ...Object.keys(stages)])) {
      const place = where.get(channelId)
      const server = place && yours.get(place.serverId)
      if (!place || !server) continue
      const people = participants[channelId] ?? []
      const stage = stages[channelId]?.live ? stages[channelId] : null
      if (!people.length && !stage) continue
      out.push({ channelId, server, name: place.name, type: place.type, people, stage, friends: people.filter((p) => friends.has(p.userId)).length, mine: people.some((p) => p.userId === me) })
    }
    return out.sort((a, b) => Number(b.friends > 0) - Number(a.friends > 0) || b.people.length - a.people.length || a.name.localeCompare(b.name))
  }, [places, participants, stages, servers, lists, friendList, me])
}

/** Where a friend is in a call you can see, for the Friends card's line (decision 2), or null. */
export function useFriendCall(friendId: string, calls: LiveCall[] | null) {
  const { t } = useTranslation()
  return useMemo(() => {
    const call = calls?.find((c) => c.people.some((p) => p.userId === friendId))
    if (!call) return null
    const speaking = !!call.stage?.speakers.includes(friendId)
    const values = { channel: call.type === 'stage' ? call.name : `#${call.name}`, server: call.server.name }
    return { line: speaking ? t('Speaking in {{channel}} · {{server}}', values) : t('In {{channel}} · {{server}}', values) }
  }, [friendId, calls, t])
}
