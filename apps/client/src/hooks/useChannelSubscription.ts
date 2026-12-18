import { useEffect, useState } from 'react'
import { joinChannel, leaveChannel, onReturn } from '../lib/socket'
import { useMessageStore } from '../stores/messageStore'

type Status = 'loading' | 'ready' | 'error'
/** How many times a channel's newest page that failed (or its join, refused) is asked for again before it waits for a reconnect */
const NEWEST_TRIES = 8

/**
 * Open a channel: join its socket room first, then load the latest history,
 * so nothing sent in between is missed. After a reconnect the socket has lost
 * its rooms, so join again and refetch to fill the gap. `since` is where
 * you'd read up to (0.9.13): the first load opens the channel there.
 */
export function useChannelSubscription(serverId: string, channelId: string, since?: string) {
  const loadLatest = useMessageStore((s) => s.loadLatest)
  const [status, setStatus] = useState<Status>('loading')

  useEffect(() => {
    let cancelled = false
    // A reconnect can start a new attempt while an older one is still
    // waiting; only the latest one decides what the page shows.
    let latest = 0
    // The first load opens the channel; a reconnect's only fills the gap.
    let opened = false
    // (0.10.0 E3-5 fix round 3, R3-S3) A newest page that failed is asked for again: 2 seconds later, then twice as long
    // each time, up to a minute apart, NEWEST_TRIES times; a reconnect starts over
    let retry: ReturnType<typeof setTimeout> | undefined
    const open = async (tries = 0) => {
      clearTimeout(retry)
      const attempt = ++latest
      const stale = () => cancelled || attempt !== latest
      const joined = await joinChannel(channelId)
      if (stale()) return
      // (fix round 4, Codex's round 4 S2: a refused join, the join limit's, is asked again as a failed page is; before, the
      // page stayed out of the room until the next reconnect)
      if (!joined) {
        setStatus('error')
        if (tries < NEWEST_TRIES) retry = setTimeout(() => void open(tries + 1), Math.min(60_000, 2000 * 2 ** tries))
        return
      }
      try {
        await loadLatest(serverId, channelId, opened ? undefined : { since, stale })
        // An answer that was dropped (a reconnect began meanwhile) opened nothing: the next load is still the opening one
        if (stale()) return
        opened = true
        setStatus('ready')
      } catch {
        if (stale()) return
        setStatus('error')
        if (tries < NEWEST_TRIES) retry = setTimeout(() => void open(tries + 1), Math.min(60_000, 2000 * 2 ** tries))
      }
    }

    setStatus('loading')
    void open()
    const stop = onReturn(() => void open())
    return () => {
      cancelled = true
      clearTimeout(retry)
      stop()
      leaveChannel(channelId)
    }
  }, [serverId, channelId, loadLatest, since])

  return status
}
