/**
 * A share's sound from the desktop app's Windows 10 helper (0.10.2). Chromium can't keep the call out of the computer's
 * sound on Windows 10 (restrictOwnAudio needs Windows 11), so there the app runs a small helper of its own that takes
 * the computer's sound with Slandr's left out, and hands the page a port carrying it (apps/desktop/src/share.js). The
 * page passes that port into an audio worklet (public/share-sound.worklet.js), whose output becomes the share's sound:
 * a track the page publishes itself. Nothing of it plays on this computer.
 *
 * The page says it takes that sound once, as it starts (`listenForAppSound`): the app offers its helper only to a page
 * that has, so an older page gets Windows 10's box as before.
 */
import { desktop } from './desktop'

const MODULE = `${import.meta.env.BASE_URL}share-sound.worklet.js`
// How long a share waits for its port (it comes a moment after the picture, as a window message)
const PORT_WAIT = 2000
// A port no share asked for within this long is closed and its sound stopped
const UNCLAIMED = 5000

export interface WorkletStats { waiting: number; playing: boolean; underruns: number; dropped: number; frames: number; refused: number; port: boolean }

/** The helper's sound for one share: `track` goes out as its sound; `close` ends all of it, the helper included. */
export interface AppSound { id: number; track: MediaStreamTrack; close: () => void; stats: () => Promise<WorkletStats | null> }

// Ports the app sent, by share id, until a share takes one; and the shares waiting for theirs
const arrived = new Map<number, MessagePort>()
const waiting = new Map<number, (port: MessagePort | null) => void>()
// What's open now (for the tests: none is left after a share)
const open = new Set<AppSound>()
let listening = false
// Shares whose helper sound ended before the page had it going (the last few): not started after all
const endedEarly: number[] = []

const stopHelper = (id: number) => { try { desktop?.share.stopSound?.(id) } catch { /* an app without it */ } }

/** Whether this page can take the app's helper sound (the app is 0.10.2 or later). */
export const appSoundOffered = () => !!desktop?.share.onSound

/** Says to the app, once as the page starts, that this page takes its helper's sound; `ended` hears a share's sound end by itself. */
export function listenForAppSound(ended: (id: number, reason: string) => void) {
  if (listening || !desktop?.share.onSound) return
  listening = true
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== window.location.origin) return
    const data = e.data as { slandrShareSound?: unknown; id?: unknown } | null
    const port = e.ports[0]
    if (!data || data.slandrShareSound !== 1 || typeof data.id !== 'number' || !Number.isSafeInteger(data.id) || !port) return
    const id = data.id
    const take = waiting.get(id)
    if (take) { waiting.delete(id); take(port); return }
    arrived.get(id)?.close()
    arrived.set(id, port)
    setTimeout(() => { if (arrived.get(id) === port) { arrived.delete(id); port.close(); stopHelper(id) } }, UNCLAIMED)
  })
  desktop.share.onSound((info) => {
    if (!info || !info.ended || typeof info.id !== 'number') return
    endedEarly.push(info.id)
    if (endedEarly.length > 20) endedEarly.shift()
    ended(info.id, typeof info.reason === 'string' ? info.reason : '')
  })
}

function portFor(id: number, ms = PORT_WAIT): Promise<MessagePort | null> {
  const there = arrived.get(id)
  if (there) { arrived.delete(id); return Promise.resolve(there) }
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (waiting.get(id) === done) { waiting.delete(id); resolve(null) } }, ms)
    const done = (port: MessagePort | null) => { clearTimeout(timer); resolve(port) }
    waiting.set(id, done)
  })
}

/**
 * The helper's sound for share `id` as a track: its port waited for (2 s at most), passed into the worklet, the
 * worklet's two channels into a stream. Null when the port didn't come or the worklet wouldn't load; the helper is then
 * stopped, and the share goes out without sound.
 */
export async function openAppSound(id: number): Promise<AppSound | null> {
  const port = await portFor(id)
  if (!port || endedEarly.includes(id)) { port?.close(); stopHelper(id); return null }
  let context: AudioContext | null = null
  try {
    context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
    await context.audioWorklet.addModule(MODULE)
    if (endedEarly.includes(id)) throw new Error('ended')
    const node = new AudioWorkletNode(context, 'slandr-share-sound', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
    const out = new MediaStreamAudioDestinationNode(context, { channelCount: 2, channelCountMode: 'explicit' })
    node.connect(out)
    node.port.postMessage({ port }, [port])
    void context.resume().catch(() => {})
    const track = out.stream.getAudioTracks()[0]
    if (!track) throw new Error('no track')
    const ctx = context
    let closed = false
    const sound: AppSound = {
      id,
      track,
      close: () => {
        if (closed) return
        closed = true
        open.delete(sound)
        try { node.port.postMessage({ close: true }) } catch { /* already gone */ }
        node.disconnect()
        track.stop()
        void ctx.close().catch(() => {})
        stopHelper(id)
      },
      stats: () => (closed ? Promise.resolve(null) : new Promise((resolve) => {
        const timer = setTimeout(() => { node.port.removeEventListener('message', got); resolve(null) }, 1000)
        const got = (e: MessageEvent) => {
          if (!e.data?.stats) return
          clearTimeout(timer)
          node.port.removeEventListener('message', got)
          resolve(e.data.stats as WorkletStats)
        }
        node.port.addEventListener('message', got)
        node.port.start()
        node.port.postMessage({ stats: true })
      })),
    }
    open.add(sound)
    return sound
  } catch {
    port.close()
    void context?.close().catch(() => {})
    stopHelper(id)
    return null
  }
}

/** A share that won't take its helper sound after all (the page's share failed before it): its port let go, the helper stopped. */
export function dropUnclaimed(id: number) {
  arrived.get(id)?.close()
  arrived.delete(id)
  waiting.get(id)?.(null)
  waiting.delete(id)
  stopHelper(id)
}

/** For the tests: how many helper sounds are open, and the ports waiting for a share. */
export const appSoundsOpen = () => ({ open: open.size, unclaimed: arrived.size, waiting: waiting.size })
export const appSoundStats = () => Promise.all([...open].map((s) => s.stats()))

// Development only: the browser tests look at what's open (none left after a share) and at the worklet's counts.
if (import.meta.env.DEV) (window as unknown as { slandrShareSound?: unknown }).slandrShareSound = { open: appSoundsOpen, stats: appSoundStats }
