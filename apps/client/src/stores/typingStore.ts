import { create } from 'zustand'

// A typing:update with typing=true lasts this long unless refreshed; the
// sender refreshes every few seconds while still typing.
const TTL_MS = 6000

interface TypingState {
  // channelId → userId → when it expires
  typing: Record<string, Record<string, number>>
  setTyping: (channelId: string, userId: string, typing: boolean) => void
  prune: () => void
}

export const useTypingStore = create<TypingState>((set) => ({
  typing: {},

  setTyping: (channelId, userId, typing) =>
    set((s) => {
      const current = { ...(s.typing[channelId] ?? {}) }
      if (typing) current[userId] = Date.now() + TTL_MS
      else delete current[userId]
      return { typing: { ...s.typing, [channelId]: current } }
    }),

  // Drop anyone whose typing expired (their stop event never came).
  prune: () =>
    set((s) => {
      const now = Date.now()
      let changed = false
      const typing: TypingState['typing'] = {}
      for (const [channelId, users] of Object.entries(s.typing)) {
        const kept = Object.fromEntries(Object.entries(users).filter(([, until]) => until > now))
        if (Object.keys(kept).length !== Object.keys(users).length) changed = true
        typing[channelId] = kept
      }
      return changed ? { typing } : s
    }),
}))
