// Remembers the last channel opened, so returning to / picks up there.
// Browser storage can be unavailable (private windows, blocked storage);
// every access is wrapped so the app works without it.
const KEY = 'slandr:lastChannel'

export function rememberChannel(serverId: string, channelId: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ serverId, channelId }))
  } catch {
    /* storage unavailable */
  }
}

export function lastChannel(): { serverId: string; channelId: string } | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
