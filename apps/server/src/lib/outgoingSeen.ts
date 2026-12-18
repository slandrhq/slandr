/**
 * What outgoing webhooks remember of who can see what (1.0.0, lib/outgoing.ts): whether a webhook's responsible person
 * can see a channel, and is still in a server, kept SEEN_MS so a busy channel doesn't ask the database per message and
 * webhook. Anything that changes who sees what forgets it all on this node (channelVisibilityChanged, rolesChanged,
 * syncServerRoom), so a ban, a role taken or a channel closed stops what this node sends at once; another node's
 * memory lasts SEEN_MS at most.
 */
export const SEEN_MS = 5000
const kept = new Map<string, { at: number; yes: boolean }>()
// Counts the forgets: an answer asked for before one and given after isn't kept (fix round 3, read 2 N1)
let forgets = 0

export async function remembered(key: string, work: () => Promise<boolean>) {
  const hit = kept.get(key)
  if (hit && Date.now() - hit.at < SEEN_MS) return hit.yes
  // (a bound on what's kept: past it the oldest half goes)
  if (kept.size >= 20_000) for (const k of [...kept.keys()].slice(0, 10_000)) kept.delete(k)
  const asked = forgets
  const yes = await work()
  if (asked === forgets) kept.set(key, { at: Date.now(), yes })
  return yes
}

export const forgetSeen = () => {
  forgets++
  kept.clear()
}
