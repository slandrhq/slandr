import i18n from 'i18next'
import { tk } from '@slandr/shared'
import { useServerStore } from '../../stores/serverStore'
import { useDmStore } from '../../stores/dmStore'

/**
 * One send gate (0.10.0 E3-4 fix round 5). Every path that sends something into a direct conversation asks here first: a
 * message (the box, a GIF, Retry, a forward by the device), an upload, an edit, a reaction, a forward by the instance, a
 * plain poll, a vote or a poll's end, a call, and alt text on a picture.
 *
 * Encrypted messages aren't in this version (1.0.0), so nothing is sealed and nothing waits for a check. The rules:
 * 1. A server's channel: plain.
 * 2. A conversation the instance's list has as encrypted (`on`): held, with the words the instance gives when it refuses
 *    one (ENCRYPTED_ONLY), but an edit of a message that isn't encrypted and a vote, which the instance takes there.
 * 3. Otherwise plain: an unencrypted conversation, one waiting to be encrypted (nothing was ever encrypted there), and one
 *    the list doesn't have yet. The instance refuses what can't go (ENCRYPTED_ONLY), and the send says so.
 * The gate never answers `sealed` or `ask` in this version; their names stay for the callers that still read them.
 * apps/client/test/unit/send-gate-census.test.mjs fails when a new sender doesn't come through here.
 */
export type SendKind = 'message' | 'upload' | 'edit' | 'react' | 'forward' | 'poll' | 'vote' | 'call'
export type GateWhy = 'checking' | 'unchecked' | 'cantEncrypt' | 'setup' | 'state' | 'off'
export type GateAnswer = { go: 'sealed' } | { go: 'plain' } | { go: 'ask' } | { go: 'hold'; why: GateWhy; words: string }
/** An answer that lets a send go (what UploadTray's `start` takes, so an upload starts only on the gate's word) */
export type GoAnswer = Extract<GateAnswer, { go: 'sealed' } | { go: 'plain' }>

/** The instance's own words for these refusals (ENCRYPTED_ONLY and the call's 'encrypted'), so a send held here reads the same */
export const ENCRYPTED_ONLY_SEND = tk('This conversation is encrypted, and this version of Slandr can’t send encrypted messages. To send here, continue without encryption.')
export const ENCRYPTED_ONLY_CALL = tk('This conversation is encrypted, and this version of Slandr can’t call in it. To call here, continue without encryption.')

const serverChannel = (channelId: string) => Object.values(useServerStore.getState().channels).some((list) => list.some((c) => c.id === channelId))
/** A direct conversation the instance's list has as encrypted */
export const encryptedHere = (channelId: string) => useDmStore.getState().conversations?.find((c) => c.channelId === channelId)?.encryption === 'on'

/** The gate's answer now: for the box, the call buttons, a menu. `sealedMessage`: an edit's message is encrypted */
export function gateNow(channelId: string, kind: SendKind, { sealedMessage = false }: { sealedMessage?: boolean } = {}): GateAnswer {
  if (serverChannel(channelId)) return { go: 'plain' }
  if (!encryptedHere(channelId)) return { go: 'plain' }
  if (kind === 'edit' && !sealedMessage) return { go: 'plain' }
  if (kind === 'vote') return { go: 'plain' }
  return { go: 'hold', why: 'state', words: i18n.t(kind === 'call' ? ENCRYPTED_ONLY_CALL : ENCRYPTED_ONLY_SEND) }
}

/** The same answer, for the callers that waited for a check before: nothing is checked in this version, so it's at once */
export async function gate(channelId: string, kind: SendKind, opts: { sealedMessage?: boolean } = {}): Promise<GateAnswer> {
  return gateNow(channelId, kind, opts)
}

/**
 * The box of a direct conversation (DirectMessage, and the call page's chat beside a call): `locked`, the words it shows
 * instead of taking what's typed; `textOnly`, no plain poll; `draftIn`, where what's typed and not sent is kept
 * (lib/drafts.ts: on this device once it's known not to be encrypted. One waiting to be is plain in this version, 1.0.0
 * fix round 1, N6: its messages go to the instance readable, so its drafts are kept as an unencrypted one's)
 */
export function useDmSendGate(channelId: string): { locked?: string; textOnly: boolean; draftIn: 'device' | 'memory' | 'unknown' } {
  const listed = useDmStore((s) => s.conversations?.find((c) => c.channelId === channelId)?.encryption)
  const answer = gateNow(channelId, 'message')
  return {
    locked: answer.go === 'hold' ? answer.words : undefined,
    textOnly: listed === 'on',
    draftIn: listed === 'off' || listed === 'waiting' ? 'device' : listed ? 'memory' : 'unknown',
  }
}
