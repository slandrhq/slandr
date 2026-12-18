import i18n from 'i18next'
import { create } from 'zustand'
import { notificationPrefs, onDevice } from './devicePrefs'
import { authClient } from './auth-client'
import { dismissTip } from './tips'
import { desktop, severalInstances } from './desktop'
import { isWatching } from './readState'
import { useAuthStore } from '../stores/authStore'
import { useServerStore } from '../stores/serverStore'
import { say } from './spoken'

const serverNameOf = (serverId: string | null | undefined) => (serverId ? useServerStore.getState().servers.find((s) => s.id === serverId)?.name ?? null : null)
import { useMessageStore } from '../stores/messageStore'
import { useDmStore } from '../stores/dmStore'
import { useMentionsStore } from '../stores/mentionsStore'
import { playSound } from './soundSets'

export interface IncomingNotification {
  serverId: string
  serverName: string
  channelId: string
  // A direct message (2.3): serverId is null, channelName is who wrote
  dm?: boolean
  // A thread reply (3.2): the message whose thread it's in
  parentId?: string | null
  channelName: string
  messageId: string
  author: { id: string; name: string; image: string | null }
  preview: string
  mentionsYou: boolean
  // A missed call in a DM or a group (0.9.18): "Missed call from Mara"
  missedCall?: boolean
}

/** Whether this browser lets us show desktop notifications. */
export const desktopPermission = (): NotificationPermission | 'unsupported' =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission

// Whether this browser has been asked to show notifications, by the note below or by Settings: asked once, never again.
const ASKED = 'slandr:notifications-asked'
const wasAsked = () => { try { return localStorage.getItem(ASKED) === '1' } catch { return true } }
export const browserWasAsked = () => { try { localStorage.setItem(ASKED, '1') } catch { /* private window: the note may come back */ } }
// A phone's browser can't show these (new Notification() isn't allowed there): push, in Settings, is the way.
const onAPhone = () => /Android|iPhone|iPad|iPod/.test(navigator.userAgent)

/**
 * The note that asks this browser to show notifications: what just happened
 * ("Mara mentioned you in #general"), or null. A browser shows nothing until
 * it's allowed and only asks after a click, so the first time something
 * would have notified, the note's button is that click.
 */
export const useNotifyOffer = create<{ offer: string | null }>(() => ({ offer: null }))

const offered = (user: { tipsSeen?: string } | null) => (user?.tipsSeen ?? '').split(',').includes('notifications')

/** Show notifications: asks the browser, and turns both on for an account from before they started on. */
export async function acceptNotifyOffer() {
  const { user, updateUser } = useAuthStore.getState()
  useNotifyOffer.setState({ offer: null })
  browserWasAsked()
  // First, while the click still counts as one
  await Notification.requestPermission().catch(() => undefined)
  if (user && !offered(user) && !(user.notifyDesktop && user.notifySound)) {
    const before = { notifyDesktop: user.notifyDesktop, notifySound: user.notifySound }
    const on = { notifyDesktop: true, notifySound: true }
    updateUser(on)
    const res = await authClient.updateUser(on as Parameters<typeof authClient.updateUser>[0]).catch(() => ({ error: true }))
    if (res.error) updateUser(before)
  }
  dismissTip('notifications')
}

/** Not now: this browser isn't asked again, and an account from before isn't offered it again anywhere. */
export function declineNotifyOffer() {
  useNotifyOffer.setState({ offer: null })
  browserWasAsked()
  dismissTip('notifications')
}

/** The mention sound in your sound set (Voice settings), made on the spot. */
export function chime() {
  playSound('mention')
}

/**
 * A notification from the server (5.6). Nothing if you're looking at that
 * channel already. A mention marks the channel with "@"; then, unless you
 * turned them off (both start on), a desktop notification (clicking it
 * opens the channel) and, for mentions, a sound. A browser that hasn't been
 * asked yet gets the note that asks, once.
 */
export function handleNotification(n: IncomingNotification, open: (path: string) => void) {
  // A direct message: nothing if it's on screen; otherwise its dot.
  if (n.dm) {
    if (isWatching('', n.channelId)) return
    useDmStore.getState().setUnread(n.channelId, true)
  } else if (n.parentId) {
    if (useMessageStore.getState().openThread?.parentId === n.parentId && document.hasFocus()) return
  } else if (isWatching(n.serverId, n.channelId)) return
  const user = useAuthStore.getState().user
  const wants = notificationPrefs(user)
  if (n.mentionsYou && !n.parentId) {
    useServerStore.getState().setMentioned(n.serverId, n.channelId, true)
    useServerStore.getState().setUnread(n.serverId, n.channelId, true)
    useServerStore.getState().noteNews(n.serverId, true)
    // Home's Mentions card (0.9.13): the row, without a request
    useMentionsStore.getState().add({ messageId: n.messageId, serverId: n.serverId, serverName: n.serverName, channelId: n.channelId, channelName: n.channelName, author: n.author, preview: n.preview, createdAt: new Date().toISOString() })
  }
  // Said aloud (lib/spoken.tsx): a mention or a direct message, who and where
  const t = i18n.t.bind(i18n)
  const name = n.author.name
  const channel = `#${n.channelName}`
  if (n.missedCall) say(t('Missed call from {{name}}', { name }))
  else if (n.dm) say(t('{{name}} sent you a direct message', { name }))
  else if (n.mentionsYou && !n.parentId) {
    const server = serverNameOf(n.serverId)
    say(server ? t('{{name}} mentioned you in {{channel}}, {{server}}', { name, channel, server }) : t('{{name}} mentioned you in {{channel}}', { name, channel }))
  }
  const title = n.missedCall ? t('Missed call from {{name}}', { name }) : n.dm ? name : n.parentId
    ? t('{{name}} replied in a thread in {{channel}}', { name, channel })
    : n.mentionsYou ? t('{{name}} mentioned you in {{channel}}', { name, channel }) : t('{{name}} in {{channel}}', { name, channel })
  if (wants.desktop && desktopPermission() === 'granted') {
    try {
      const shown = new Notification(desktop && severalInstances() ? `${title} · ${window.location.host}` : title, {
        body: n.missedCall ? (n.channelName !== n.author.name ? n.channelName : i18n.t('Direct message')) : n.preview,
        tag: n.channelId, // one per channel, replaced by the next
        icon: n.author.image ?? undefined,
      })
      shown.onclick = () => { window.focus(); desktop?.window.show(); open(n.dm ? `/dms/${n.channelId}` : `/channels/${n.serverId}/${n.channelId}${n.parentId ? `?thread=${n.parentId}` : ''}`); shown.close() }
    } catch {
      // A phone's browser allows notifications only from its service worker (push does that).
    }
  } else if (!onDevice && user && desktopPermission() === 'default' && !wasAsked() && !onAPhone() && (wants.desktop || !offered(user))) {
    // On for the account and this browser hasn't been asked, or an account from before notifications started on: offer, once.
    useNotifyOffer.setState({ offer: n.missedCall ? title : n.dm ? t('{{name}} sent you a message', { name }) : title })
  }
  // A mention has its own sound; anything else you're told about (a direct message, a reply, a server set to All)
  // the set's softer message sound
  if (wants.sound) playSound(n.mentionsYou ? 'mention' : 'message')
}
