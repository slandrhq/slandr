import { create } from 'zustand'
import type { ServerEmoji } from '@slandr/shared'
import { api } from '../lib/api'

interface EmojiState {
  // Each server's own emoji (0.7.7), alphabetical, and its limit
  byServer: Record<string, ServerEmoji[]>
  limit: Record<string, number>
  // Every loaded emoji by id, wherever it's drawn (message text has no server)
  byId: Record<string, ServerEmoji>
  load: (serverId: string) => Promise<void>
}

export const useEmojiStore = create<EmojiState>((set) => ({
  byServer: {},
  limit: {},
  byId: {},
  load: async (serverId) => {
    const { emoji, limit } = await api.get<{ emoji: ServerEmoji[]; limit: number }>(`/api/servers/${serverId}/emoji`)
    set((s) => {
      const byId = { ...s.byId }
      for (const e of s.byServer[serverId] ?? []) delete byId[e.id]
      for (const e of emoji) byId[e.id] = e
      return { byServer: { ...s.byServer, [serverId]: emoji }, limit: { ...s.limit, [serverId]: limit }, byId }
    })
  },
}))

/** A server's emoji, loaded once it's open. */
export const useServerEmoji = (serverId: string | undefined) => useEmojiStore((s) => (serverId ? s.byServer[serverId] : undefined))

/** `:name:` → the token, for this server's emoji (0.7.7); the rest stays as typed. */
export function emojiToTokens(text: string, emoji: ServerEmoji[] | undefined) {
  if (!emoji?.length) return text
  const byName = new Map(emoji.map((e) => [e.name, e]))
  // Not inside `code`, nor already a token.
  return text.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(/(?<![<\w]):([a-z0-9_]{2,32}):(?![\w-]*>)/g, (all, name: string) => {
    const e = byName.get(name)
    return e ? `<:${e.name}:${e.id}>` : all
  }))).join('')
}

/** The token back to `:name:` for editing (a deleted emoji keeps its name). */
export const tokensToEmoji = (text: string) => text.replace(/<:([a-z0-9_]{2,32}):[0-9a-f-]{36}>/g, ':$1:')
