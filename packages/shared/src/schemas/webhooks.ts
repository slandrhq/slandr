import { z } from 'zod'
import { WEBHOOK_EVENT_NAMES, type WebhookEventName } from '@slandr/interface'
import { tk } from '../i18n/index.js'

/**
 * Incoming webhooks (0.8.0): a URL per channel that any program can post
 * to. Made from Channel settings → Webhooks (Manage channels); each posts
 * as its own named author, with a Bot tag.
 */
export const WebhookNameSchema = z.string().trim().min(1, tk('Give it a name')).max(64)

export const CreateWebhookSchema = z.object({ name: WebhookNameSchema })
export const UpdateWebhookSchema = z.object({ name: WebhookNameSchema.optional() })

// What a program posts is WebhookPostSchema, in @slandr/interface.

// How many webhooks one channel may have.
export const WEBHOOKS_PER_CHANNEL = 10

export type CreateWebhookInput = z.infer<typeof CreateWebhookSchema>
export type UpdateWebhookInput = z.infer<typeof UpdateWebhookSchema>

/**
 * Outgoing webhooks (0.9.2): the instance calls an address when something
 * happens in a server. Made from Server settings → Webhooks (Manage
 * server). Message text leaves only from the channels ticked here; a
 * private one can be ticked only by someone who can see it.
 */
export const OutgoingWebhookUrlSchema = z.string().trim().max(2048).refine((u) => {
  try { return ['https:', 'http:'].includes(new URL(u).protocol) } catch { return false }
}, tk('Enter an address that starts with https://'))

export const CreateOutgoingWebhookSchema = z.object({
  name: WebhookNameSchema,
  url: OutgoingWebhookUrlSchema,
  events: z.array(z.enum(WEBHOOK_EVENT_NAMES)).min(1, tk('Pick at least one event')).max(WEBHOOK_EVENT_NAMES.length),
  channelIds: z.array(z.string().uuid()).max(500).default([]),
})
export const UpdateOutgoingWebhookSchema = CreateOutgoingWebhookSchema.partial().extend({ enabled: z.boolean().optional() })

export const OUTGOING_WEBHOOKS_PER_SERVER = 10
/** How many past deliveries a webhook keeps (never their bodies). */
export const WEBHOOK_DELIVERIES_KEPT = 50
/** Waits before each retry, in seconds; then hourly. */
export const WEBHOOK_RETRY_SECONDS = [60, 300, 1800] as const
/** Failing this long turns a webhook off. */
export const WEBHOOK_GIVE_UP_HOURS = 24

export type CreateOutgoingWebhookInput = z.infer<typeof CreateOutgoingWebhookSchema>
export type UpdateOutgoingWebhookInput = z.infer<typeof UpdateOutgoingWebhookSchema>

/** A webhook as Server settings lists it: never its secret. */
export interface OutgoingWebhookView {
  id: string
  name: string
  url: string
  events: WebhookEventName[]
  channelIds: string[]
  enabled: boolean
  /** Why it's off, when the instance turned it off */
  disabledReason: string | null
  disabledAt: string | null
  failingSince: string | null
  lastDeliveryAt: string | null
  createdAt: string
  createdBy: string | null
}
export interface WebhookDeliveryView {
  id: string
  event: string
  /** The HTTP status, or null when there was no answer */
  status: number | null
  error: string | null
  ms: number | null
  tries: number
  ok: boolean
  createdAt: string
  lastTriedAt: string
}
