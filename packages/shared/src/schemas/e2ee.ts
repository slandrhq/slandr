/**
 * End-to-end encryption for DMs (0.9.2 to 0.10.2), as the app's types (1.0.0): encrypted messages aren't in this
 * version of Slandr. Every /api/e2ee route of 0.10.2's answers 409 E2EE_OFF; GET /api/e2ee/held is 1.0.0's own. These
 * are the shapes the app still names; the stored devices, backups and conversations stay as they are, for a later
 * version that brings encrypted messages back.
 */

/** What `seen` answered when a device's sign-in had ended and it could bind to this one */
export interface DeviceBindChallenge { key: string; nonce: string }
/** What a device read to take a changed backup key */
export interface DeviceKeysView {
  version: number
  list: string | null
  grant: string | null
}

/** An approval as either screen saw it */
export interface ApprovalView {
  id: string
  deviceId: string
  commitment: string
  expiresAt: string
  answer: { deviceId: string; key: string } | null
  reveal: string | null
  confirmed: string | null
  grant: string | null
}

export type DeviceStatus = 'active' | 'pending' | 'limited' | 'revoked'
/** How long Security marked a device as new (0.10.0 E2) */
export const NEW_DEVICE_DAYS = 7

export interface DeviceView {
  id: string
  name: string
  publicKey: string
  status: DeviceStatus
  createdAt: string
  lastSeenAt: string
  revokedAt: string | null
  revokedBy: string | null
}

/**
 * GET /api/e2ee/held (1.0.0): whether the account has a recovery key (it used encryption, so a backup key is stored),
 * and since when. Never an account or a device list: an app of 0.10.2 that read one without its own device would delete
 * its keys, so GET /api/e2ee answers 409 E2EE_OFF.
 */
export interface E2eeHeld { hasBackup: boolean; recoveryCreatedAt: string | null }

/** GET /api/e2ee's `account` as 0.9.2 to 0.10.2 answered it (1.0.0 answers 409 E2EE_OFF) */
export interface E2eeAccount {
  /** Whether this instance offered encryption */
  enabled: boolean
  /** Whether the account has used encryption: it has a backup key, and so a recovery key */
  hasBackup: boolean
  recoveryCreatedAt: string | null
  backupVersion: number | null
  devices: DeviceView[]
}

/** A conversation's encryption as stored: `on` and `waiting` stay as they were; 1.0.0 sends and calls only where it's off or waiting */
export type DmEncryption = 'off' | 'waiting' | 'on'

/** How many conversations' stamps a device asked for at once */
export const E2EE_STAMPS_AT_ONCE = 500
export interface E2eeStamps {
  stamps: Record<string, string>
  unstamped: string[]
}

export interface ConversationKeys {
  encryption: DmEncryption
  epoch: number
  format: number
  devices: { id: string; userId: string; signatureKey: string }[]
  generation: number
  since: number
  turnOff?: SealedEventView | null
  turnOffGone?: boolean
  starter?: string | null
  newestSealed?: boolean
  offSince?: string | null
  sealedOffSince?: string | null
  onEpoch?: number
  stamp?: string
}

/** A sealed event as stored: a reaction, a vote or a poll's result in an encrypted conversation */
export interface SealedEventView {
  id: string
  channelId: string
  authorId: string | null
  epoch: number
  content: string
  createdAt: string
}
