import { z } from 'zod'

// Ownership transfer requests expire after this long without an answer.
export const TRANSFER_EXPIRY_DAYS = 7

/** What the Principal types to hand a server over (design 4.4). */
export const relinquishPhrase = (recipientName: string) => `I relinquish the server unto ${recipientName}`

// Case and extra spaces don't matter.
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()
export const phraseMatches = (typed: string, recipientName: string) => normalize(typed) === normalize(relinquishPhrase(recipientName))

export const RequestTransferSchema = z.object({
  toUserId: z.string().min(1),
  phrase: z.string().max(200),
  password: z.string().min(1).max(128),
  // The role the outgoing Principal keeps (0.9.21): a role of the server's, or 'none'. Left out: the Provost (the role
  // the server was seeded with, by its mark), else the highest role
  keepRoleId: z.union([z.string().uuid(), z.literal('none')]).optional(),
})

export type RequestTransferInput = z.infer<typeof RequestTransferSchema>
