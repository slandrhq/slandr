import { sha256 } from '@noble/hashes/sha2.js'

/**
 * The sign-up check's work (0.10.0 k4c3; the server's lib/signUpCheck.ts): find the number n, from 0 to the challenge's
 * maxnumber, whose SHA-256 of `salt + n` is the challenge. Shared by the worker and the main-thread fallback. With
 * @noble/hashes, not crypto.subtle: Web Crypto is only there on https and localhost, and a campus can run Slandr on a
 * plain-http address on its own network.
 */
export interface Work { salt: string; challenge: string; from: number; to: number; step: number }

/** A search over one share of the range, `count` numbers at a time: next() answers the number, null when its share has
 * none, or undefined when there's more to try */
export function searcher({ salt, challenge, from, to, step }: Work) {
  const target = new Uint8Array(32)
  for (let i = 0; i < 32; i++) target[i] = parseInt(challenge.slice(i * 2, i * 2 + 2), 16)
  const head = new TextEncoder().encode(salt)
  // salt + the number's digits (at most 16 of them), in one buffer written in place
  const buf = new Uint8Array(head.length + 16)
  buf.set(head)
  const digits = new Uint8Array(16)
  let n = from
  return (count: number): number | null | undefined => {
    for (let k = 0; k < count; k++, n += step) {
      if (n > to) return null
      let len = 0
      let v = n
      do { digits[len++] = 48 + (v % 10); v = Math.floor(v / 10) } while (v > 0)
      for (let i = 0; i < len; i++) buf[head.length + i] = digits[len - 1 - i]
      const h = sha256(buf.subarray(0, head.length + len))
      let same = true
      for (let i = 0; i < 32; i++) if (h[i] !== target[i]) { same = false; break }
      if (same) return n
    }
    return undefined
  }
}
