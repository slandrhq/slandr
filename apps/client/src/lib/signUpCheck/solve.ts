import { api, ApiError } from '../api'
import { searcher } from './hash'

/**
 * The sign-up check on this device (0.10.0 k4c3; the server's lib/signUpCheck.ts and routes/signUpCheck). Built in, the
 * server hands out a challenge (ALTCHA's proof of work) and the page finds its number before the form is sent: in up to
 * four workers, or in the page itself, a slice at a time, where workers are missing or refuse to start. The answer goes
 * with the sign-up or the reset request in the X-Slandr-Check header, once: every request takes its own.
 */
export type CheckPurpose = 'sign-up' | 'reset'
export interface Challenge { algorithm: string; challenge: string; maxnumber: number; salt: string; signature: string }
/** The header an answer goes in */
export const CHECK_HEADER = 'X-Slandr-Check'

/** A challenge for this purpose, or null when the instance asks none now (404: turned Off since the page loaded) */
export async function fetchChallenge(purpose: CheckPurpose): Promise<Challenge | null> {
  try {
    const c = await api.get<Challenge>(`/api/sign-up-check/challenge?for=${purpose}`)
    if (!c || typeof c.salt !== 'string' || typeof c.challenge !== 'string' || !/^[0-9a-f]{64}$/.test(c.challenge) || !Number.isSafeInteger(c.maxnumber)) throw new Error('not a challenge')
    return c
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

/**
 * When an answer to this challenge should be found again rather than sent (ms, this device's clock): a minute before its
 * end (9 minutes in, at the server's ten), or a quarter of its life before it when that's shorter (the suites' hook
 * makes it seconds). Its end is the server's clock; the life is read as from now, so a device's clock that's off moves
 * nothing but a solve made once more at the press of the button.
 */
export function staleAt(c: Challenge, now = Date.now()) {
  const expires = Number(new URLSearchParams(c.salt.split('?')[1] ?? '').get('expires'))
  const life = Number.isFinite(expires) && expires > 0 ? Math.min(600_000, Math.max(1_000, expires * 1000 - now)) : 600_000
  return now + life - Math.min(60_000, life / 4)
}

/** The answer the server reads (its answerPasses): base64 of the challenge's fields and the number found */
export const encodeAnswer = (c: Challenge, n: number) =>
  btoa(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: n, salt: c.salt, signature: c.signature }))

/** Thrown when a solve is called off (a newer one started, or the page went) */
export class Cancelled extends Error {}

/** The page itself, a slice at a time, yielding between them so typing stays smooth */
async function onPage(c: Challenge, signal: AbortSignal): Promise<number> {
  const next = searcher({ salt: c.salt, challenge: c.challenge, from: 0, to: c.maxnumber, step: 1 })
  for (;;) {
    if (signal.aborted) throw new Cancelled()
    const found = next(3_000)
    if (found === null) throw new Error('no number in the range answers the challenge')
    if (found !== undefined) return found
    await new Promise((r) => setTimeout(r, 0))
  }
}

/** Up to four workers, each every kth number; null when workers can't be used here (the caller solves on the page) */
function inWorkers(c: Challenge, signal: AbortSignal): Promise<number> | null {
  if (typeof Worker === 'undefined') return null
  const k = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2))
  const workers: Worker[] = []
  try {
    for (let i = 0; i < k; i++) workers.push(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }))
  } catch {
    workers.forEach((w) => w.terminate())
    return null
  }
  return new Promise<number>((resolve, reject) => {
    let empty = 0
    let over = false
    // (once: the first answer, refusal or failure ends every worker)
    const end = () => { if (over) return false; over = true; workers.forEach((w) => w.terminate()); signal.removeEventListener('abort', abort); return true }
    const abort = () => { if (end()) reject(new Cancelled()) }
    signal.addEventListener('abort', abort)
    workers.forEach((w, i) => {
      w.onmessage = (e: MessageEvent<{ n: number | null }>) => {
        if (e.data.n !== null) { if (end()) resolve(e.data.n) }
        else if (++empty === k && end()) reject(new Error('no number in the range answers the challenge'))
      }
      // A worker that won't load (a policy, a blocked file) or fails: the page does it all instead
      w.onerror = (ev) => { ev.preventDefault(); if (end()) onPage(c, signal).then(resolve, reject) }
      w.postMessage({ salt: c.salt, challenge: c.challenge, from: i, to: c.maxnumber, step: k })
    })
  })
}

/** The number that answers the challenge */
export function solve(c: Challenge, signal: AbortSignal): Promise<number> {
  return inWorkers(c, signal) ?? onPage(c, signal)
}
