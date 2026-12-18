import { EventEmitter } from 'node:events'

/**
 * Account changes made inside Better Auth, which can't reach Socket.IO:
 * - profileChanged: name or bio edited (others' views update live);
 * - sessionsChanged: password changed or sessions revoked (sockets of
 *   sessions that no longer exist are dropped at once);
 * - sessionEnded: one session signed out (0.10.0 F9a): its sockets close at once, on every node, with nothing to look up;
 * - resetRequestsChanged: a forgot-password request was made or answered
 *   (Admins' and the Creator's views update live);
 * - emailVerified: someone confirmed their email (their open tabs can post);
 * - accountDeleted: an account is gone: its live connections close and its call ends, and (0.10.0) its bots', which go
 *   with it; the servers each was in hear them leave;
 * - serverThemesChanged: Use servers' themes turned on or off (their other devices follow at once);
 * - languageChanged: the app's language chosen (0.9.20; their other tabs and devices change at once).
 * socket/index.ts listens.
 */
export const authEvents = new EventEmitter<{
  profileChanged: [{ userId: string }]
  sessionsChanged: [{ userId: string }]
  sessionEnded: [{ sessionId: string }]
  resetRequestsChanged: [Record<string, never>]
  emailVerified: [{ userId: string; email: string }]
  accountDeleted: [{ userId: string; serverIds?: string[]; bots?: { id: string; serverIds: string[] }[] }]
  serverThemesChanged: [{ userId: string }]
  languageChanged: [{ userId: string; language: string | null }]
}>()
