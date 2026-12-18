import { z } from 'zod'
import { tk } from '../i18n/index.js'

// Scheduled events (0.9.11): something happening in a server at a time, in a
// stage, a voice channel or a place outside Slandr. One-off; Duplicate makes
// the next one. Create events makes them (and changes or cancels your own);
// Manage events does that to anyone's.
export const EVENT_NAME_MAX = 100
export const EVENT_DESCRIPTION_MAX = 1000
export const EVENT_PLACE_MAX = 200
/** How many events a server keeps upcoming at once. */
export const EVENTS_PER_SERVER = 100
/** An event with no end counts as happening for this long after it starts. */
export const EVENT_DEFAULT_HOURS = 2
/** Hours after it ends that an event stays on the list. */
export const EVENT_LINGER_HOURS = 24

const when = z.string().datetime({ offset: true })
const Base = z.object({
  name: z.string().trim().min(1, tk('An event needs a name')).max(EVENT_NAME_MAX),
  description: z.string().trim().max(EVENT_DESCRIPTION_MAX).default(''),
  startsAt: when,
  endsAt: when.nullable().optional(),
  kind: z.enum(['stage', 'voice', 'place']),
  // A stage or a voice channel of this server
  channelId: z.string().uuid().nullable().optional(),
  // An address, a link or a few words
  place: z.string().trim().max(EVENT_PLACE_MAX).nullable().optional(),
})
const fits = (e: { kind?: string; channelId?: string | null; place?: string | null; startsAt?: string; endsAt?: string | null }, ctx: z.RefinementCtx) => {
  if (e.kind === 'place' && !e.place) ctx.addIssue({ code: 'custom', message: tk('Say where it is'), path: ['place'] })
  if ((e.kind === 'stage' || e.kind === 'voice') && !e.channelId) ctx.addIssue({ code: 'custom', message: tk('Choose the channel'), path: ['channelId'] })
  if (e.startsAt && e.endsAt && new Date(e.endsAt) <= new Date(e.startsAt)) ctx.addIssue({ code: 'custom', message: tk('It ends before it starts'), path: ['endsAt'] })
}
export const CreateEventSchema = Base.superRefine(fits)
export const UpdateEventSchema = Base.partial().refine((b) => Object.keys(b).length > 0, tk('Nothing to change'))
export type CreateEventInput = z.infer<typeof CreateEventSchema>

/** An event as its list and its own view show it. */
export interface ServerEvent {
  id: string
  serverId: string
  name: string
  description: string
  startsAt: string
  endsAt: string | null
  kind: 'stage' | 'voice' | 'place'
  /** Its channel, when you can see it */
  channel: { id: string; name: string; type: string } | null
  place: string | null
  createdBy: { id: string; name: string } | null
  interested: number
  /** You marked it Interested */
  mine: boolean
  /** It's happening now: its stage is live as this event, or its time has come and not gone */
  live: boolean
  /** You may change or cancel it */
  canEdit: boolean
  /** A few of the people interested, for its own view */
  people?: { id: string; name: string; image: string | null }[]
}
