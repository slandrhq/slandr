/**
 * The shapes of what an encrypted conversation's messages and events carried (0.9.18 to 0.10.2), kept as types and
 * constants only (1.0.0): encrypted messages aren't in this version of Slandr. Nothing here seals, opens or checks
 * anything; the stored rows stay as they are, for a later version that brings encrypted messages back.
 */

/** The newest format 0.10.2 wrote and read */
export const E2EE_FORMAT = 3

/** A file as a message's body named it */
export interface SealedFileRef { id: string; keyHash: string; name: string; type: string; bytes: number; width?: number; height?: number }
/** What every message's body carried against replays: a random id kept through its edits, its edit, and an edit's message id */
export interface ReplayFields { n: string; e: number; of?: string }
/** What a format-3 body carried beside `from`: the device that sealed it and that device's clock */
export interface SealedV3Fields { d?: string; t?: number }
/** A format-3 message's `seq`: the device that first sent the message and its counter there */
export interface SealedSeqField { seq?: [string, number] }
export interface SealedPollBody extends ReplayFields, SealedV3Fields, SealedSeqField { k: 'poll'; from: string; question: string; answers: { text: string; emoji: string | null }[]; multiple: boolean; endsAt: string }
/** A message's body: words and files, or a poll */
export type SealedMessageBody = ({ k: 'text'; from: string; text: string; files?: SealedFileRef[] } & ReplayFields & SealedV3Fields & SealedSeqField) | SealedPollBody
/** An event's body: a reaction, a vote, a poll's result, or a turn-off */
export type SealedEventBody = SealedV3Fields & (
  | { k: 'react'; from: string; id: string; at: number; target: string; emoji: string; on: boolean }
  | { k: 'vote'; from: string; id: string; at: number; poll: string; answers: number[] }
  | { k: 'close'; from: string; id: string; at: number; poll: string; counts: number[] }
  | { k: 'encryption'; from: string; id: string; at: number; on: false })

/** A poll result's count for one answer, at most */
export const POLL_COUNT_MAX = 99_999

/** One person's latest event for each thing they can change, as the devices counted them */
export interface SealedTally {
  reactions: Map<string, Map<string, Set<string>>>
  votes: Map<string, Map<string, number[]>>
  closes: Map<string, { counts: number[]; createdAt: string }>
}
/** An event as the devices counted it */
export interface SealedEventIn { authorId: string | null; createdAt: string; body: SealedEventBody; local?: boolean; rowId?: string }
/** What a device remembered of a conversation's messages against replays */
export interface ReplayMemory { byId: Map<string, { id: string; at: string }>; edits: Map<string, number> }
