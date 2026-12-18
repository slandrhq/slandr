// Mention from someone's menu (0.9.18): "@Name " goes into the message box of the channel (or thread) being written in,
// where the cursor is, as a mention picked from the list would. Each box says while it's on the page and can be written
// in, so the menu offers Mention only where there's one to write into.
import { useSyncExternalStore } from 'react'

const EVENT = 'slandr:mention'
export interface MentionAsk { channelId: string; parentId: string | null; id: string; name: string }

export const mentionInComposer = (ask: MentionAsk) => window.dispatchEvent(new CustomEvent<MentionAsk>(EVENT, { detail: ask }))
export function onMentionAsk(handler: (ask: MentionAsk) => void) {
  const on = (e: Event) => handler((e as CustomEvent<MentionAsk>).detail)
  window.addEventListener(EVENT, on)
  return () => window.removeEventListener(EVENT, on)
}

// The boxes on the page that can be written in now, by channel and thread
const open = new Map<string, number>()
const watchers = new Set<() => void>()
const keyOf = (channelId: string, parentId: string | null) => `${channelId}:${parentId ?? ''}`
/** A message box that can be written in: on the page from now until the function it returns is called. */
export function composerOpen(channelId: string, parentId: string | null) {
  const key = keyOf(channelId, parentId)
  open.set(key, (open.get(key) ?? 0) + 1)
  watchers.forEach((w) => w())
  return () => {
    const n = (open.get(key) ?? 1) - 1
    if (n > 0) open.set(key, n)
    else open.delete(key)
    watchers.forEach((w) => w())
  }
}
/** Whether there's a box to write a mention into there. */
export function useComposerOpen(channelId: string | null | undefined, parentId: string | null) {
  return useSyncExternalStore((w) => { watchers.add(w); return () => { watchers.delete(w) } }, () => !!channelId && open.has(keyOf(channelId, parentId)))
}
