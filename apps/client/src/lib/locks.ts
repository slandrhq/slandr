import type { LockKey, LockValues, ServerLocks, SettingLock } from '@slandr/shared'
import { useServerStore } from '../stores/serverStore'
import { unitWords } from './clock'

/** Settings locked by an instance Admin (0.9.0): a server's locks, from its access. */
export function useServerLocks(serverId: string): ServerLocks {
  return useServerStore((s) => s.access[serverId]?.locks) ?? EMPTY
}
const EMPTY: ServerLocks = {}

/** One lock of a server, if set. */
export function useLock<K extends LockKey>(serverId: string, key: K): (SettingLock & { value: LockValues[K] }) | undefined {
  return useServerStore((s) => s.access[serverId]?.locks?.[key]) as (SettingLock & { value: LockValues[K] }) | undefined
}

/** A slow mode wait as people say it, in the app's language (a slow mode floor's, 0.9.21): 30 seconds, 5 minutes, 1 hour. */
export const waitWords = (seconds: number) => (seconds < 60 ? unitWords(seconds, 'second') : seconds < 3600 ? unitWords(seconds / 60, 'minute') : unitWords(seconds / 3600, 'hour'))

/** A wait in minutes as people say it (the new-member wait kept by Safety settings kept on, 0.9.21): 10 minutes, 1 hour, 1 day. */
export const minutesWords = (minutes: number) => (minutes >= 1440 && minutes % 1440 === 0 ? unitWords(minutes / 1440, 'day') : minutes >= 60 && minutes % 60 === 0 ? unitWords(minutes / 60, 'hour') : unitWords(minutes, 'minute'))
