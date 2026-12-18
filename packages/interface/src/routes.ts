/**
 * The public API's routes (0.9.21): every route `docs/api/` names, which with the socket's events, webhooks and themes
 * is Slandr's Public Interface. Each is listed by its method and path as the server registers it, with the release its
 * docs first named it in (`since`), and a `deprecated` note once its removal is announced. Everything else under
 * `/api/` is the app's own. The manifest lists them (scripts/interface/manifest.mjs), and a suite checks that each is
 * on the server and named in the docs (public-interface.test.mjs). A route's answers keep the fields documented; new
 * ones may appear.
 * @since 0.9.21
 */
export interface PublicRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** As the server registers it: `/api/servers/:serverId/channels`. */
  path: string
  /** The release whose docs first named it. */
  since: string
  /** Its removal announced: since when, and what to use instead. */
  deprecated?: string
}

/**
 * Every route of the public API, in the docs' order: what a bot sees, hearing and saying things, forums, stages, events
 * and sounds, the instance's own, incoming webhooks, themes, and the Plugin API's signed events.
 * @since 0.9.21
 */
export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  { method: 'GET', path: '/api/instance', since: '0.8.0' },
  { method: 'GET', path: '/api/instance/interface', since: '0.9.21' },
  { method: 'GET', path: '/api/instance/source', since: '1.0.0' },
  { method: 'GET', path: '/api/users/me', since: '0.8.0' },
  { method: 'GET', path: '/api/bots/me/about', since: '0.9.19' },
  { method: 'PUT', path: '/api/bots/me/about', since: '0.9.19' },
  { method: 'POST', path: '/api/bots/me/usage', since: '0.10.0' },
  { method: 'POST', path: '/api/bots/me/standing', since: '0.10.0' },
  { method: 'GET', path: '/api/servers', since: '0.8.0' },
  { method: 'GET', path: '/api/servers/:serverId', since: '0.9.18' },
  { method: 'GET', path: '/api/servers/:serverId/channels', since: '0.8.0' },
  { method: 'GET', path: '/api/servers/:serverId/members', since: '0.8.0' },
  { method: 'GET', path: '/api/servers/:serverId/channels/:channelId/messages', since: '0.8.0' },
  { method: 'GET', path: '/api/users/:userId', since: '0.8.0' },
  { method: 'GET', path: '/api/dms', since: '0.8.0' },
  { method: 'GET', path: '/api/dms/:channelId/messages', since: '0.8.0' },
  { method: 'GET', path: '/api/users/me/mentions', since: '0.9.13' },
  { method: 'GET', path: '/api/users/me/threads', since: '0.9.13' },
  { method: 'GET', path: '/api/servers/:serverId/threads', since: '0.9.13' },
  { method: 'GET', path: '/api/users/me/voice', since: '0.9.14' },
  { method: 'GET', path: '/api/servers/:serverId/voice', since: '0.9.14' },
  { method: 'GET', path: '/api/voice/me', since: '0.9.16' },
  { method: 'POST', path: '/api/servers/:serverId/channels/:channelId/voice', since: '0.9.16' },
  { method: 'POST', path: '/api/voice/reports', since: '0.9.16' },
  { method: 'GET', path: '/api/instance/call-reports', since: '0.9.16' },
  { method: 'POST', path: '/api/instance/call-reports/read', since: '0.9.16' },
  { method: 'DELETE', path: '/api/instance/call-reports/:reportId', since: '0.9.16' },
  { method: 'POST', path: '/api/problem-reports', since: '0.9.19' },
  { method: 'GET', path: '/api/instance/problem-reports', since: '0.9.19' },
  { method: 'POST', path: '/api/instance/problem-reports/read', since: '0.9.19' },
  { method: 'DELETE', path: '/api/instance/problem-reports/:reportId', since: '0.9.19' },
  { method: 'GET', path: '/api/users/me/events', since: '0.9.14' },
  { method: 'GET', path: '/api/users/me/held', since: '0.9.14' },
  { method: 'GET', path: '/api/users/me/home-cards', since: '0.9.14' },
  { method: 'PUT', path: '/api/users/me/home-cards', since: '0.9.14' },
  { method: 'GET', path: '/api/instance/health', since: '0.9.14' },
  { method: 'GET', path: '/api/instance/jobs/:id', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/jobs/:id/stop', since: '0.9.18' },
  { method: 'GET', path: '/api/instance/storage', since: '0.9.18' },
  { method: 'PUT', path: '/api/instance/storage/thresholds', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/storage/measure', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/storage/cleanup/preview', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/storage/cleanup', since: '0.9.18' },
  { method: 'GET', path: '/api/instance/backups', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/backups', since: '0.9.18' },
  { method: 'PUT', path: '/api/instance/backups/schedule', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/backups/offsite/host-key', since: '0.9.18' },
  { method: 'PUT', path: '/api/instance/backups/offsite', since: '0.9.18' },
  { method: 'DELETE', path: '/api/instance/backups/offsite', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/backups/offsite/test', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/backups/offsite/key-kept', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/backups/offsite/new-key', since: '0.9.18' },
  { method: 'GET', path: '/api/instance/host', since: '0.9.18' },
  { method: 'GET', path: '/api/instance/host/health', since: '0.9.18' },
  { method: 'GET', path: '/api/instance/host/errors', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/host/voice-test-token', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/host/ping', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/host/doctor', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/host/logs', since: '0.9.18' },
  { method: 'POST', path: '/api/instance/host/restart', since: '0.9.18' },
  { method: 'GET', path: '/api/instance/version', since: '0.9.14' },
  { method: 'PATCH', path: '/api/instance', since: '0.9.14' },
  { method: 'GET', path: '/api/instance/klipy', since: '0.9.14' },
  { method: 'PUT', path: '/api/instance/klipy/rating', since: '0.9.14' },
  { method: 'GET', path: '/api/gifs/search', since: '0.9.14' },
  { method: 'GET', path: '/api/instance/twitch', since: '0.9.15' },
  { method: 'PUT', path: '/api/instance/twitch', since: '0.9.15' },
  { method: 'GET', path: '/api/link-previews', since: '0.9.15' },
  { method: 'POST', path: '/api/attachments', since: '0.8.0' },
  { method: 'GET', path: '/api/attachments/:id', since: '0.9.19' },
  { method: 'PUT', path: '/api/attachments/order', since: '0.10.2' },
  { method: 'POST', path: '/api/messages/:messageId/forward', since: '0.9.11' },
  { method: 'PUT', path: '/api/messages/:messageId/reactions/:emoji', since: '0.8.0' },
  { method: 'GET', path: '/api/servers/:serverId/channels/:channelId/posts', since: '0.9.11' },
  { method: 'PATCH', path: '/api/servers/:serverId/channels/:channelId/posts/:messageId', since: '0.9.11' },
  { method: 'GET', path: '/api/servers/:serverId/channels/:channelId/stage', since: '0.9.11' },
  { method: 'GET', path: '/api/servers/:serverId/events', since: '0.9.11' },
  { method: 'POST', path: '/api/servers/:serverId/events', since: '0.9.11' },
  { method: 'PATCH', path: '/api/servers/:serverId/events/:eventId', since: '0.9.11' },
  { method: 'DELETE', path: '/api/servers/:serverId/events/:eventId', since: '0.9.11' },
  { method: 'PUT', path: '/api/servers/:serverId/events/:eventId/interest', since: '0.9.14' },
  { method: 'GET', path: '/api/servers/:serverId/sounds', since: '0.9.11' },
  { method: 'POST', path: '/api/servers/:serverId/sounds', since: '0.9.11' },
  { method: 'POST', path: '/api/webhooks/:id/:token', since: '0.8.0' },
  { method: 'GET', path: '/api/themes', since: '0.9.14' },
  { method: 'GET', path: '/api/instance/themes', since: '0.9.14' },
  { method: 'PUT', path: '/api/instance/themes/order', since: '0.9.14' },
  // The Plugin API's signed events from an outside service (docs/api/plugins.md): Slandr's own route, whatever is loaded
  { method: 'POST', path: '/api/events/:source', since: '0.9.21' },
]
