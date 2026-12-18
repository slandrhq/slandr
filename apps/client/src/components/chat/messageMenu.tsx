import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { customReaction } from '@slandr/shared'
import type { ChatMessage } from '../../lib/types'
import { emojiNow, recentEmoji } from '../../lib/emoji'
import { overlayLayer } from '../../lib/overlays'
import { useMessageStore } from '../../stores/messageStore'
import { useServerStore } from '../../stores/serverStore'
import type { MenuClick, MenuEntries } from '../ui/ContextMenu'
import { EmojiPicker } from './EmojiPicker'

/** What a message's menu can do there: each is left out where it isn't offered (boards 18.29). */
export interface MessageActions {
  react?: { onReact: (emoji: string) => void; onMore: () => void } | null
  // One "Reply in a thread"; "Open the thread" once there is one (asks 31)
  thread?: { open: boolean; run: () => void } | null
  edit?: (() => void) | null
  forward?: (() => void) | null
  copyText?: string | null
  copyLink: () => void
  pin?: { pinned: boolean; run: () => void } | null
  markUnread?: (() => void) | null
  // Its pictures marked Sensitive, or not (0.9.18): Manage threads or Manage messages
  sensitive?: { on: boolean; run: () => void } | null
  report?: (() => void) | null
  remove?: (() => void) | null
  // A link inside the instance opens here, not in a new tab
  go: (path: string) => void
}

const short = (text: string) => (text.length > 24 ? `${text.slice(0, 23)}…` : text)
const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => {}) }

/**
 * A message's menu, in the boards' order: reactions | Reply in a thread, Edit, Forward | Copy text, Copy link to message
 * | Pin, Mark unread | Report, Delete. On a link, a picture or selected words it leads with those (Copy the selection,
 * Open link, Copy link address; Copy image, Save image for the instance's own pictures), since the desktop app's own
 * menu stays out wherever the page draws one.
 */
export function messageMenu(a: MessageActions, click: MenuClick): MenuEntries {
  const t = i18n.t.bind(i18n)
  const own = click.image && sameOrigin(click.image) ? click.image : null
  const lead: MenuEntries = [
    click.selection && { label: t('Copy “{{words}}”', { words: short(click.selection) }), icon: 'copy', hint: shortcut('C'), name: t('Copy the selected words'), onSelect: () => copy(click.selection!) },
    click.link && { label: t('Open link'), icon: 'open', onSelect: () => openLink(click.link!, a.go) },
    click.link && { label: t('Copy link address'), icon: 'link', onSelect: () => copy(click.link!) },
    own && canCopyImage() && { label: t('Copy image'), icon: 'image', onSelect: () => void copyImage(own) },
    own && { label: t('Save image'), icon: 'download', onSelect: () => saveImage(own) },
  ]
  const recent = recentEmoji().slice(0, 6).map((e): [string, string] => [e, emojiNow()?.byEmoji.get(e)?.name ?? e])
  return [
    ...lead,
    lead.some(Boolean) && { kind: 'sep' },
    a.react && { kind: 'react', emoji: recent, onReact: a.react.onReact, onMore: a.react.onMore },
    a.thread && { label: a.thread.open ? t('Open the thread') : t('Reply in a thread'), icon: 'thread', onSelect: a.thread.run },
    a.edit && { label: t('Edit'), icon: 'edit', onSelect: a.edit },
    a.forward && { label: t('Forward'), icon: 'forward', onSelect: a.forward },
    { kind: 'sep' },
    a.copyText && { label: t('Copy text'), icon: 'copy', onSelect: () => copy(a.copyText!) },
    { label: t('Copy link to message'), icon: 'link', onSelect: a.copyLink },
    { kind: 'sep' },
    a.pin && { label: a.pin.pinned ? t('Unpin') : t('Pin'), icon: 'pin', onSelect: a.pin.run },
    a.markUnread && { label: t('Mark unread'), icon: 'unread', onSelect: a.markUnread },
    a.sensitive && { label: a.sensitive.on ? t('Not sensitive') : t('Mark sensitive'), icon: 'eyeOff', onSelect: a.sensitive.run },
    { kind: 'sep' },
    a.report && { label: t('Report message…'), icon: 'report', onSelect: a.report },
    a.remove && { label: t('Delete message…'), icon: 'trash', danger: true, onSelect: a.remove },
  ]
}

const shortcut = (key: string) => (/Mac|iPhone|iPad/.test(navigator.platform) ? `⌘${key}` : `Ctrl+${key}`)
const sameOrigin = (url: string) => { try { return new URL(url, location.href).origin === location.origin } catch { return false } }

// What a link may be: web and mail addresses only (the desktop app checks the same, and drops anything else)
const SCHEMES = new Set(['http:', 'https:', 'mailto:'])
// The instance's own paths that aren't pages of the app: its API, sign-in, files and the socket
const NOT_PAGES = /^\/(api|auth|media|uploads|attachments|socket\.io|livekit|desktop|health)(\/|$)|^\/(robots\.txt|sitemap\.xml)$/

/**
 * A link in a message, opened from its menu as a click on it would open it: a page of the app here; anything else (the
 * instance's files, another site) in a new tab, which the desktop app hands to the system.
 */
function openLink(href: string, go: (path: string) => void) {
  let url: URL
  try { url = new URL(href, location.href) } catch { return }
  if (!SCHEMES.has(url.protocol)) return
  if (url.origin === location.origin && !NOT_PAGES.test(url.pathname)) go(`${url.pathname}${url.search}${url.hash}`)
  else window.open(url.href, '_blank', 'noopener,noreferrer')
}

const canCopyImage = () => typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write

/** A picture to the clipboard, as PNG (what every browser takes), drawn from the instance's own copy. */
async function copyImage(src: string) {
  try {
    const blob = await fetch(src, { credentials: 'include' }).then((r) => r.blob())
    const png = blob.type === 'image/png' ? blob : await toPng(blob)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  } catch { /* the browser said no: nothing copied */ }
}
async function toPng(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  return new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error('no image'))), 'image/png'))
}
function saveImage(src: string) {
  const a = document.createElement('a')
  a.href = src
  a.download = decodeURIComponent(new URL(src, location.href).pathname.split('/').pop() || 'image')
  document.body.append(a)
  a.click()
  a.remove()
}

/**
 * The reaction picker, opened from a message's menu (More reactions): where the menu was, kept on screen, closed by a
 * pick, a click outside or Escape (the keyboard back on the message).
 */
export function ReactionPickerAt({ message, at, onClose }: { message: ChatMessage; at: { x: number; y: number; opener: HTMLElement | null }; onClose: () => void }) {
  const { t } = useTranslation()
  const react = useMessageStore((s) => s.react)
  const serverId = useServerStore((s) => s.activeChannel?.serverId)
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - w - 8)), top: Math.max(8, Math.min(at.y, window.innerHeight - h - 8)) })
  }, [at.x, at.y])
  useEffect(() => {
    const done = () => { onClose(); at.opener?.focus({ preventScroll: true }) }
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); done() } }
    document.addEventListener('mousedown', down, true)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', down, true); document.removeEventListener('keydown', key, true) }
  }, [onClose, at.opener])
  const picked = () => { onClose(); at.opener?.focus({ preventScroll: true }) }
  return createPortal(
    <div ref={box} data-context-menu onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}
      style={pos ?? { left: -9999, top: 0 }} className="fixed z-[70] animate-fade">
      <EmojiPicker label={t('Add a reaction')} serverId={serverId} onPick={(e) => { picked(); void react(message, e, true).catch(() => {}) }}
        onPickCustom={(e) => { picked(); void react(message, customReaction(e.id), true).catch(() => {}) }} />
    </div>,
    overlayLayer(),
  )
}
