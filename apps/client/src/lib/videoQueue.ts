import i18n from 'i18next'
import type { AttachmentInfo, HostHealthView } from '@slandr/shared'
import { unitWords } from './clock'

/*
 * The words for videos waiting their turn (0.9.19, part twelve): the tray's line, where an upload stands, and Instance
 * admin → Health's line for the queue. Pure, so the unit tests read them (test/unit/video-queue.test.mjs).
 */

/** What the server last said of one of your videos (stores/videoJobsStore.ts). */
export interface VideoJobSeen { state: 'waiting' | 'preparing' | 'ready' | 'failed'; ahead?: number; attachment?: AttachmentInfo }

/** The tray's line for a video waiting its turn: "Waiting its turn · 2 ahead", "Waiting its turn · next", "Preparing…" */
export function queueLine(v: Pick<VideoJobSeen, 'state' | 'ahead'>) {
  if (v.state === 'preparing') return i18n.t('Preparing…')
  const ahead = v.ahead ?? 0
  return ahead > 0 ? i18n.t('Waiting its turn · {{count}} ahead', { count: ahead }) : i18n.t('Waiting its turn · next')
}

/**
 * Where an uploaded file stands, from its upload's answer and anything heard since: 'waiting' (its turn to come, or
 * being prepared), 'failed', or 'ready' (everything that isn't a video waiting).
 */
export function uploadStage(info: AttachmentInfo, seen?: VideoJobSeen): 'waiting' | 'failed' | 'ready' {
  if (seen?.state === 'failed' || info.state === 'failed') return 'failed'
  if (seen?.state === 'ready') return 'ready'
  return info.state === 'preparing' ? 'waiting' : 'ready'
}

/** "12 minutes", "3 hours": how long something has waited. */
export function waitedFor(since: string, now = Date.now()) {
  const mins = Math.max(0, Math.round((now - Date.parse(since)) / 60_000))
  if (mins < 1) return i18n.t('under a minute')
  if (mins < 120) return unitWords(mins, 'minute')
  return unitWords(Math.round(mins / 60), 'hour')
}

/** Health's line for the queue: how many wait and are being prepared, since when, and what failed in the last day. */
export function healthQueueLine(v: HostHealthView['videos'], now = Date.now()) {
  const busy = v.waiting + v.preparing
  const parts = [
    // (two numbers in one phrase: named values, no count)
    busy ? i18n.t('{{waiting}} waiting, {{preparing}} being prepared', { waiting: v.waiting, preparing: v.preparing }) : i18n.t('None waiting'),
    v.oldestAt ? i18n.t('the oldest for {{length}}', { length: waitedFor(v.oldestAt, now) }) : null,
    i18n.t('{{count}} at a time', { count: v.lanes }),
    v.failedToday ? i18n.t('{{count}} couldn’t be prepared in the last day', { count: v.failedToday }) : null,
  ]
  return parts.filter(Boolean).join(' · ')
}
