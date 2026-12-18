import { z } from 'zod'
import { tk } from '../i18n/index.js'

// Polls (0.7.5): sent with a message (its content is the question).
export const POLL_QUESTION_MAX = 300
export const POLL_ANSWER_MAX = 80
// How long a poll runs, in minutes: the creator's slider, from 5 minutes to
// a week. 5, 15 and 30 minutes; 1, 2, 4, 8 and 12 hours; 1, 2, 3 and 5 days; a week.
export const POLL_MINUTES = [5, 15, 30, 60, 120, 240, 480, 720, 1440, 2880, 4320, 7200, 10080] as const
export const POLL_MINUTES_DEFAULT = 4320
// Through 0.9.5 a poll's length was `hours`, one of these. Still taken, for bots
// and for an app that hasn't loaded the new version yet.
export const POLL_HOURS = [1, 8, 24, 72, 168, 336] as const

/** "5 minutes", "8 hours", "3 days", "1 week" */
export function pollLength(minutes: number) {
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [minutes / 60, 'hour'] : minutes < 10080 ? [minutes / 1440, 'day'] : [minutes / 10080, 'week']
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}

export const CreatePollSchema = z.object({
  question: z.string().trim().min(1, tk('Ask a question')).max(POLL_QUESTION_MAX),
  answers: z.array(z.object({
    text: z.string().trim().min(1, tk('An answer can’t be empty')).max(POLL_ANSWER_MAX),
    // One emoji (or none)
    emoji: z.string().trim().max(16).nullable().optional(),
  })).min(2, tk('Give at least two answers')).max(10, tk('Up to ten answers')),
  multiple: z.boolean().default(false),
  anonymous: z.boolean().default(false),
  minutes: z.number().refine((m) => (POLL_MINUTES as readonly number[]).includes(m), tk('Pick how long it runs')).optional(),
  hours: z.number().refine((h) => (POLL_HOURS as readonly number[]).includes(h), tk('Pick how long it runs')).optional(),
}).refine((p) => (p.minutes === undefined) !== (p.hours === undefined), { message: tk('Pick how long it runs'), path: ['minutes'] })

// Your answers (none takes your vote back)
export const VoteSchema = z.object({ answerIds: z.array(z.string().uuid()).max(10) })

export interface PollVoter { id: string; name: string; image: string | null }

/** A poll as one person sees it: results once they've voted or it's ended. */
export interface Poll {
  id: string
  messageId: string
  channelId: string
  question: string
  multiple: boolean
  anonymous: boolean
  endsAt: string
  ended: boolean
  total: number
  // null until you've voted or it's ended
  results: { answerId: string; votes: number; voters: PollVoter[] | null }[] | null
  answers: { id: string; text: string; emoji: string | null }[]
  myVotes: string[]
  // The person who made it may end it early
  canEnd: boolean
}
