import { hkdfSync, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'

// First-run setup asks for this code, so whoever reaches a fresh instance
// first can't claim it: only someone who can see the server (deploy/setup.sh
// prints it, and so does the server's log until setup is done) knows it.
// Derived from BETTER_AUTH_SECRET, so it's stable across restarts and there's
// nothing to store. 12 characters from 32 easy-to-read ones: 60 bits.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export function setupCode() {
  const bytes = Buffer.from(hkdfSync('sha256', config.BETTER_AUTH_SECRET, 'slandr', 'setup-code', 12))
  const chars = [...bytes].map((b) => ALPHABET[b % 32]).join('')
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`
}

/** Whether a typed code matches, ignoring case, spaces and dashes. */
export function isSetupCode(typed: unknown) {
  if (typeof typed !== 'string') return false
  const normalize = (code: string) => Buffer.from(code.toUpperCase().replace(/[\s-]/g, ''))
  const given = normalize(typed)
  const expected = normalize(setupCode())
  return given.length === expected.length && timingSafeEqual(given, expected)
}
