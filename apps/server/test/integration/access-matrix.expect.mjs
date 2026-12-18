// What the access matrix expects (0.10.0, K3 A3), as plain data: access-matrix.test.mjs reads it, and
// scripts/check-bit-coverage.mjs reads BIT_CASES. No server, no import of the server's code.
//
// The matrix asks every route in test/routes.json as every member of its cast and holds each answer to what the route's
// guards (their names in routes.json, in the order they run) say: requireAuth refuses a deactivated account, requirePerson
// a bot, requireNotDemo a demo account, requireMember someone neither in the server nor looking in (404),
// requireMembership a look too, requirePermission(B) a member without B (403; B withheld by a lock is refused to
// everyone), requireOwner everyone but the Principal, the instance guards by the instance's bits. What a handler checks
// itself is GATES below, each with why; what neither says is EXCEPTIONS, each with why; a disagreement that is a bug is
// KNOWN, a lead, reported as TODO until its fix.
//
// Adding a route: nothing, if its guards say who may ask. A new path parameter: a line in PARAMS (the suite fails
// naming it). A handler-level check: a line in GATES. Read CONTRIBUTING.md § Checks and tests.

/**
 * Each path parameter, by name, to what of the fixture it takes (`fixture` keys in access-matrix.test.mjs): `read` for
 * GETs, `write` for the rest (a sacrificial one where a write that got through would harm the fixture), `foreign` the
 * same kind of id from server T (rule 2), or `null` with why when there's no fixture of it (asked with a made-up id, so
 * a refusal there proves less: said in the run's summary).
 */
export const PARAMS = {
  serverId: { read: 'serverId', foreign: 'foreign.serverId' },
  channelId: {
    read: 'general', foreign: 'foreign.channelId',
    // the kind of channel the route is for
    where: [[/^\/api\/(dms|e2ee\/channels)\//, 'dm'], [/^\/api\/channels\/:channelId\/pages/, 'pages'], [/\/channels\/:channelId\/(posts|tags|gallery-view)/, 'forum'],
      [/\/channels\/:channelId\/stage/, 'stage'], [/\/channels\/:channelId\/(voice|compact)/, 'voice'], [/\/channels\/:channelId\/fold/, 'openCategory']],
  },
  messageId: { read: 'message', foreign: 'foreign.messageId', where: [[/^\/api\/dms\//, 'dmMessage'], [/\/posts\/:messageId/, 'forumPost'], [/\/channels\/:channelId\/messages\/:messageId$/, 'plainMessage']] },
  roleId: { read: 'picker', write: 'sacrificialRole', foreign: 'foreign.roleId' },
  userId: { read: 'target' },
  pageId: { read: 'page' },
  version: { read: 'one' },
  pollId: { read: 'poll' },
  eventId: { read: 'event' },
  heldId: { read: 'held' },
  webhookId: { read: 'webhook', where: [[/outgoing-webhooks/, 'nil']] },
  tagId: { read: 'tag' },
  filterId: { read: 'filter', where: [[/^\/api\/instance\//, 'nil']] },
  inviteId: { read: 'invite' },
  badgeId: { read: 'badge', where: [[/^\/api\/instance\//, 'nil']] },
  reportId: { read: 'report' },
  botId: { read: 'botId' },
  tokenId: { read: 'botTokenId' },
  deviceId: { read: 'device' },
  emoji: { read: 'emoji' },
  kind: { read: 'roleKind' },
  subjectId: { read: 'everyoneId' },
  code: { read: 'inviteCode', where: [[/^\/api\/friends\//, 'friendCode']] },
  name: { read: 'aName', where: [[/^\/api\/(link-previews|attachments)\//, 'nil'], [/^\/api\/reports\//, 'pictureName']] },
  file: { read: 'aName' },
  key: { read: 'aKey', why: 'a lock\'s key (instance routes)' },
  id: { read: 'nil', why: 'an attachment needs an upload (multipart), a job is the instance\'s: no fixture of one' },
  emojiId: { read: 'nil', why: 'an emoji needs an upload: no fixture of one' },
  soundId: { read: 'nil', why: 'a sound needs an upload: no fixture of one' },
  gifId: { read: 'nil', why: 'a GIF needs an upload: no fixture of one' },
  themeId: { read: 'nil', why: 'a server theme needs a theme package: no fixture of one' },
  keptId: { read: 'nil', why: 'a kept ban is made by ban evasion\'s sweep: no fixture of one' },
  matchId: { read: 'nil', why: 'a ban match is made by ban evasion\'s sweep: no fixture of one' },
  importId: { read: 'nil', why: 'a server import needs an archive upload: no fixture of one' },
  requestId: { read: 'nil', why: 'a request to host: no fixture of one (instance routes, refused by their guard before it is read)' },
  providerId: { read: 'nil', why: 'a sign-in provider (instance routes): none made, saving one restarts the server' },
  approvalId: { read: 'nil', why: 'a device approval (0.10.0 E2) lives in Redis for ten minutes, the account\'s own: no fixture of one (1.0.0: every approval route answers 409 E2EE_OFF)' },
}
// A parameter mapped to `nil` (no fixture of it): an asker the guards let through is answered 404, there being no such
// thing; the refusals are asked all the same (a guard refuses before the id is read). Counted in the run's summary.

/** A query string a route needs to be asked at all (a GET that answers 400 without it). */
/**
 * (fix 1) Valid bodies for routes a GATES line covers by a list (GATES' own `body` wins): with `{}` the allowed side was
 * answered 400 and proved only that the guards let it through. Asked on both sides.
 */
export const BODIES = {
  'POST /api/channels/:channelId/pages': { title: 'Matrix page two', content: 'words' },
  'PUT /api/channels/:channelId/pages/:pageId': { title: 'Matrix page', content: 'new words', baseVersion: 1 },
  'PUT /api/servers/:serverId/channels/:channelId/gallery-view': { view: 'grid' },
  'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/thread-lock': { locked: false },
  'PATCH /api/servers/:serverId/channels/:channelId/stage': { topic: 'Matrix stage' },
  'PUT /api/servers/:serverId/channels/:channelId/stage/hand': { up: false },
  'POST /api/servers/:serverId/channels/:channelId/tags': { name: 'Matrix tag two' },
  'PATCH /api/servers/:serverId/channels/:channelId/tags/:tagId': { name: 'Matrix tag' },
  'PUT /api/servers/:serverId/channels/:channelId/voice/line': { in: false },
}
/** Routes that can't be asked with a body that proves more than the guards, each with why (the 400s left are printed). */
export const NO_BODY = {
  'POST /api/channels/:channelId/pages/:pageId/versions/:version/restore': 'restoring version 1 answers 400 while the page is at version 1 and 200 once the allowed side\'s own edit (asked beside it) made a version 2: either is let through, which is all the allowed side asks; which one comes is the order of the two',
  'POST /api/channels/:channelId/pages/:pageId/files': 'a page\'s file is an upload (multipart): JSON is 400 by its parser',
  'POST /api/attachments': 'an upload (multipart): JSON is 400 by its parser once the checks pass',
  'PUT /api/channels/:channelId/pages/order': 'an order names every page of the channel once (400 else), and the allowed side\'s own new pages are made beside it',
}

export const QUERY = {
  'GET /api/servers/:serverId/members/:userId/recent-messages': '?hours=1',
  'GET /api/reports/where': '?messageId={message}',
  // (an upload's channel is in its query: {general} is the fixture's #general)
  'POST /api/attachments': '?channelId={general}',
  // (0.10.0 E3-5: one range, a message to itself, so the conversation check is what answers)
  'GET /api/dms/:channelId/deleted': '?ranges={message}:{message}',
}

/**
 * The routes that ask one of the four bits S's locks withhold (Files, Video, Mentions, invites to nobody), asked on S under
 * the locks (refused, the Principal too, with the status `locked`) and on a plain server U (let through), so a lock that
 * grants nothing and a bit that's never granted can't look alike. Mention everyone is asked by the socket alone
 * (message:send's allowedMentions; socket-leakage and mentions-polls). Video by a call's camera (call-capacity, voice).
 */
export const LOCKED_ROUTES = {
  'POST /api/servers/:serverId/invites': { bit: 'CREATE_INVITE', locked: 409, why: 'routes/invites/index.ts:78: invites locked to nobody say so with the lock\'s own sentence (409), before Create invites is asked' },
  'POST /api/attachments': { bit: 'ATTACH_FILES', locked: 403, why: 'routes/attachments/index.ts:55: can(ATTACH_FILES), which the Files lock withholds from everyone' },
  'POST /api/channels/:channelId/pages/:pageId/files': { bit: 'ATTACH_FILES', locked: 409, why: 'routes/pages/index.ts:372: the Files lock holds for a page\'s files too (refuseLockedBits)' },
}

/**
 * Not asked by the matrix, each with why. Matched against `METHOD path` (a RegExp) in order.
 */
export const SKIP = [
  [/^(GET|POST|PUT|PATCH|DELETE|OPTIONS) (\*|\/api\/auth\*|\/api\/auth\/me)$/, "Better Auth's own (lib/authPaths.ts and its unit test), the session read, and CORS preflights: K2's open routes"],
  [/^[A-Z]+ \/api\/test\//, 'the test-only routes (TEST_ONLY_ROUTES)'],
  [/^[A-Z]+ (?![^ ]*:)\/api\/[^ ]*\/me(\/|$)/, "a person's own (/me, with no one else's id in the path): only signed out → 401 applies, which K2's sweep holds; a /me route that takes a server's or a channel's id is asked"],
  [/^[A-Z]+ \/api\/bots\/me\//, "a bot's own (selfBot), no id in the path: only signed out → 401 applies, K2's sweep"],
  [/^[A-Z]+ \/api\/plugins\//, "plugins' routes are their own scope (the Plugin API: a plugin checks request.viewer itself); one line below asks an unknown plugin's path"],
  // A person's own lists and makings, with no one else's id in the path or the body: what they ask is theirs (the
  // handler's own lookup by request.user). Those that take someone else's id in the body (POST /api/dms, a friend
  // request, a report, a message's files) are asked, with a body naming it (GATES)
  [/^[A-Z]+ \/api\/(friends(?!\/requests$)|gifs\/mine|push|e2ee|server-imports|link-previews|dms\/calls|dms\/people|voice\/invites|bots\/mine|bots\/search|gifs\/search)(\/|$)(?!.*:)/, "a person's own list or making, by request.user: nothing of anyone else's in the path or the body"],
  [/^GET \/api\/friends\/requests$/, "a person's own requests, by request.user"],
  [/^(GET|POST) \/api\/(servers|dms\/groups|bots|problem-reports|voice\/reports|server-imports|server-imports\/discord|themes)$/, "a person's own list or making (their servers, a group of people they name and share with, a new bot, a report on the instance or a call, an import of theirs, the themes): by request.user"],
  [/^GET \/api\/dms$/, "a person's own conversations, by request.user"],
  [/^DELETE \/api\/users\/me\/sessions\/:sessionId$/, "one of the asker's own sessions, looked up with request.user (someone else's id is 404: account.test.mjs)"],
]

/** Routes OPEN_ROUTES lists (signed out or in, anyone): K2's sweep and their own suites; read from lib/openRoutes.ts. */
export const OPEN_TOO = 'OPEN_ROUTES'

/**
 * What a handler checks itself, for routes whose guards stop at requireAuth: `gate` is one of
 *  - `member`: a member of the route's server or someone looking in (getServerAccess), as requireMember;
 *  - `membership`: a member only (looks 404), as requireMembership;
 *  - `bit:NAME`: as requirePermission(NAME), server-wide;
 *  - `channel`: getChannelAccess on the route's channel (View channel), then the handler's own (see why);
 *  - `channel:NAME`: getChannelAccess, then can(NAME) there (403 without it); `channel404:NAME` the same, 404 without it;
 *  - `dm`: the conversation's own people only (an Admin's look, the Creator: 404);
 *  - `owner`: the Principal;
 *  - `anyone`: anyone signed in (what it answers is no one's secret).
 * Keyed by `METHOD path`.
 */
export const GATES = {
  // ---- a channel's routes: getChannelAccess on the route's channel (lib/access.ts), then the bit the handler asks
  ...Object.fromEntries([ 'GET /api/servers/:serverId/channels/:channelId/tags',
    'GET /api/servers/:serverId/channels/:channelId/viewers', 'GET /api/servers/:serverId/channels/:channelId/stage', 'GET /api/servers/:serverId/channels/:channelId/voice/invitable',
    'GET /api/servers/:serverId/channels/:channelId/voice/talk', 'GET /api/channels/:channelId/held',
    'GET /api/channels/:channelId/pages', 'GET /api/channels/:channelId/pages/:pageId', 'GET /api/channels/:channelId/pages/:pageId/versions',
    'GET /api/channels/:channelId/pages/:pageId/versions/:version', 'POST /api/servers/:serverId/channels/:channelId/read',
    'POST /api/servers/:serverId/channels/:channelId/messages/:messageId/unread', 'POST /api/servers/:serverId/channels/:channelId/messages/:messageId/thread/read', 'PUT /api/servers/:serverId/channels/:channelId/gallery-view', 'POST /api/servers/:serverId/channels/:channelId/voice/camera',
    'PUT /api/servers/:serverId/channels/:channelId/voice/line', 'POST /api/servers/:serverId/channels/:channelId/voice/line/pass',
    'POST /api/servers/:serverId/channels/:channelId/voice/screen',
    'POST /api/servers/:serverId/channels/:channelId/voice/talk',
  ].map((k) => [k, { gate: 'channel', why: 'the handler asks getChannelAccess for the route\'s channel first: not in the server (nor looking in) is 404, as for no such channel' }])),
  'GET /api/servers/:serverId/channels/:channelId/messages': { gate: 'channel:READ_HISTORY', why: 'routes/channels/index.ts:308: View channel (404), then Read history (403, K2-1\'s shape)' },
  'GET /api/servers/:serverId/channels/:channelId/pins': { gate: 'channel404:READ_HISTORY', why: 'routes/channels/index.ts:539: View channel and Read history, 404 without either' },
  'GET /api/servers/:serverId/channels/:channelId/messages/:messageId/thread': { gate: 'channel404:READ_HISTORY', why: 'routes/channels/index.ts:449: View channel and Read history, 404 without either' },
  'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/pin': { gate: 'channel:PIN_MESSAGES', why: 'routes/channels/index.ts: can(access, PIN_MESSAGES) after getChannelAccess' },
  'DELETE /api/servers/:serverId/channels/:channelId/messages/:messageId/pin': { gate: 'channel:PIN_MESSAGES', why: 'routes/channels/index.ts: can(access, PIN_MESSAGES)' },
  'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/thread-lock': { gate: 'channel:MANAGE_THREADS', why: 'routes/forums/index.ts: "Locking a thread takes Manage threads."' },
  'PUT /api/messages/:messageId/reactions/:emoji': { gate: 'channel:ADD_REACTIONS', hidden: 'READ_HISTORY', why: 'routes/reactions/index.ts:39-47: the message read (View channel and Read history, else 404), then Add reactions (403)' },
  'DELETE /api/messages/:messageId/reactions/:emoji': { gate: 'channel', hidden: 'READ_HISTORY', lookNeed: 'ADD_REACTIONS', why: 'routes/reactions/index.ts:39-44: the message read (404), a look takes a reaction off only as a moderator (actsBy); your own reaction otherwise' },
  'GET /api/messages/:messageId/reactions/:emoji': { gate: 'channel404:READ_HISTORY', why: 'routes/reactions: who reacted, for whoever can read the message (View channel and Read history), else 404' },
  'GET /api/polls/:pollId': { gate: 'channel404:READ_HISTORY', why: 'routes/polls/index.ts:24: the poll\'s channel with View channel and Read history, else 404' },
  'PUT /api/polls/:pollId/votes': { gate: 'channel', hidden: 'READ_HISTORY', lookNeed: 'ADD_REACTIONS', body: { answerIds: ['{pollAnswer}'] }, why: 'routes/polls/index.ts:44-59: the poll read (View channel and Read history, 404), then the body (400; 0.10.0 F9a, K3-4 until then), a look votes only as one who may react (actsBy); anyone who reads it votes (0.9.12)' },
  'POST /api/polls/:pollId/end': { gate: 'channel', hidden: 'READ_HISTORY', author: 'principal', why: 'routes/polls/index.ts:72-80: the poll read (404), then its author alone (403; the fixture\'s poll is the Principal\'s)' },
  'POST /api/servers/:serverId/channels/:channelId/tags': { gate: 'channel:MANAGE_CHANNELS', why: 'routes/forums/index.ts:214: "A forum\'s tags take Manage channels."' },
  'PATCH /api/servers/:serverId/channels/:channelId/tags/:tagId': { gate: 'channel:MANAGE_CHANNELS', why: 'routes/forums/index.ts:214, as above' },
  'DELETE /api/servers/:serverId/channels/:channelId/tags/:tagId': { gate: 'channel:MANAGE_CHANNELS', why: 'routes/forums/index.ts:214, as above' },
  'PATCH /api/servers/:serverId/channels/:channelId/stage': { gate: 'channel:MANAGE_STAGE', why: 'routes/voice/index.ts:670: "Running a stage takes Manage stage."' },
  'DELETE /api/servers/:serverId/channels/:channelId/stage': { gate: 'channel:MANAGE_STAGE', why: 'routes/voice/index.ts:721, as above' },
  'POST /api/servers/:serverId/channels/:channelId/stage': { gate: 'channel:MANAGE_STAGE', why: 'routes/voice/index.ts:682, as above' },
  'PUT /api/servers/:serverId/channels/:channelId/stage/speakers/:userId': { gate: 'channel:MANAGE_STAGE', why: 'routes/voice/index.ts:750, as above' },
  'DELETE /api/servers/:serverId/channels/:channelId/stage/speakers/:userId': { gate: 'channel:MANAGE_STAGE', why: 'routes/voice/index.ts:765, as above' },
  'DELETE /api/servers/:serverId/channels/:channelId/stage/hands/:userId': { gate: 'channel:MANAGE_STAGE', why: 'routes/voice/index.ts:775, as above' },
  'PUT /api/servers/:serverId/channels/:channelId/stage/hand': { gate: 'channel:REQUEST_TO_SPEAK', why: 'routes/voice/index.ts:739: "Your roles here don\'t include Request to speak."' },
  ...Object.fromEntries(['POST /api/channels/:channelId/pages', 'PUT /api/channels/:channelId/pages/:pageId', 'POST /api/channels/:channelId/pages/:pageId/files',
    'POST /api/channels/:channelId/pages/:pageId/versions/:version/restore', 'PUT /api/channels/:channelId/pages/order', 'DELETE /api/channels/:channelId/pages/:pageId',
    'POST /api/channels/:channelId/pages/:pageId/lock']
    .map((k) => [k, { gate: 'channel:EDIT_PAGES', why: 'routes/pages/index.ts:29: mayWrite asks Edit pages after getChannelAccess' }])),
  'DELETE /api/channels/:channelId/pages/:pageId/lock': { gate: 'channel', looks: 403, why: 'routes/pages/index.ts:342: lets go of the asker\'s own hold only (lockedBy = them), 204 whether there was one; a look holds none' },
  // ---- (0.10.0, K3 fix 1) the channel routes the list above had too loosely, and the ones that had no line
  'GET /api/servers/:serverId/channels/:channelId/posts': { gate: 'channel:READ_HISTORY', why: 'routes/forums/index.ts:40-43: a forum seen (404), then Read history (403)' },
  'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/thread/follow': { gate: 'channel404:READ_HISTORY', lookNeed: 'SEND_IN_THREADS', body: { following: false },
    why: 'routes/channels/index.ts:492-501: View channel and Read history (404), then the body (400; 0.10.0 F9a, K3-4 until then), a look follows only as one who may reply (actsBy, 403)' },
  'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/sensitive': { gate: 'channel:MANAGE_THREADS|MANAGE_MESSAGES', body: { sensitive: false },
    why: 'routes/forums/index.ts:80-91: the channel seen (404), the body (400), the message (404), then Manage threads or Manage messages (403)' },
  'POST /api/servers/:serverId/channels/:channelId/voice/sound': { gate: 'channel:USE_SOUNDBOARD', body: { soundId: '{nil}' },
    why: 'routes/voice/index.ts:624-632: a call channel seen (404), the body (400), Use soundboard (403), then being in the call (409)' },
  'POST /api/servers/:serverId/channels/:channelId/voice': { gate: 'channel:CONNECT_VOICE', why: 'routes/voice/index.ts:102-106 (mayJoin): a voice channel seen (404), Join voice (403)' },
  'GET /api/servers/:serverId/channels/:channelId': { gate: 'channel', why: 'routes/channels/index.ts:262-268: getChannelAccess, View channel and the path\'s server (404)' },
  'PUT /api/servers/:serverId/channels/:channelId/fold': { gate: 'channel', body: { folded: false }, why: 'routes/channels/index.ts:784-790: the body (400), a category seen (404; asked of an open category)' },
  'PUT /api/servers/:serverId/channels/:channelId/compact': { gate: 'channel', body: { compact: false }, why: 'routes/channels/index.ts:804-808: the body (400), a call channel seen (404)' },
  'PATCH /api/servers/:serverId/channels/:channelId/messages/:messageId': { gate: 'channel', author: 'principal', body: { content: 'edited by the matrix' },
    why: 'routes/channels/index.ts:918-947: the body (400), the channel seen (404), the message (404), its author alone (403; the fixture\'s message is the Principal\'s), a look not at all' },
  'DELETE /api/servers/:serverId/channels/:channelId/messages/:messageId': { gate: 'channel', author: 'principal', need: 'MANAGE_MESSAGES',
    why: 'routes/channels/index.ts:982-1004: the channel seen (404), the message (404), its author or Manage messages (403)' },
  'PATCH /api/servers/:serverId/channels/:channelId/posts/:messageId': { gate: 'channel', need: 'MANAGE_THREADS', body: { title: 'Matrix post' },
    why: 'routes/forums/index.ts:111-124: the body (400), a forum seen (404), the post (404), its author or Manage threads (403; the fixture\'s post is the Principal\'s)' },
  'POST /api/messages/:messageId/forward': { gate: 'channel', hidden: 'READ_HISTORY', body: { to: ['{general}'] },
    why: 'routes/forwards (lib/forwards.ts): the body (400), the message read where it is (404), then posting where it goes' },
  'DELETE /api/messages/:messageId/previews': { gate: 'holder:principal', why: 'routes/linkPreviews/index.ts:118-128: its author\'s own message alone (404 to anyone else; the fixture\'s message is the Principal\'s)' },
  'POST /api/servers/:serverId/channels/:channelId/voice/invite': { gate: 'channel', body: { userId: '{target}' }, why: 'routes/voice/index.ts:429-436: the body (400), a call channel seen (404), then being in its call (409); a person who could be invited is refused after these as a direct message would be: a confirmed email (403, :448), About (403, :451), a bot starting a conversation (403, :459), a block or no way to start one (403, :462)' },
  'DELETE /api/servers/:serverId/channels/:channelId/voice/camera': { gate: 'channel', why: 'routes/voice: your own camera in a call channel you see (404)' },
  'DELETE /api/servers/:serverId/channels/:channelId/voice/screen': { gate: 'channel', why: 'routes/voice: your own share in a call channel you see (404)' },
  'DELETE /api/servers/:serverId/channels/:channelId/voice/line/:userId': { gate: 'channel', need: 'MUTE_MEMBERS', why: 'routes/voice/index.ts:365-368: a call channel seen (404), then taking someone else out of the line takes Mute others (403; the target is another member)' },
  // routes whose guard says it all (the bit server-wide; the channel then tied to the path's server)
  ...Object.fromEntries(['DELETE /api/servers/:serverId/channels/:channelId', 'PATCH /api/servers/:serverId/channels/:channelId', 'GET /api/servers/:serverId/channels/:channelId/access',
    'PUT /api/servers/:serverId/channels/:channelId/access', 'DELETE /api/servers/:serverId/channels/:channelId/access/:kind/:subjectId',
    'DELETE /api/servers/:serverId/channels/:channelId/moderators/:userId', 'PUT /api/servers/:serverId/channels/:channelId/moderators/:userId',
    'GET /api/servers/:serverId/channels/:channelId/permissions', 'PUT /api/servers/:serverId/channels/:channelId/permissions/:kind/:subjectId',
    'POST /api/servers/:serverId/channels/:channelId/permissions/sync', 'GET /api/servers/:serverId/channels/:channelId/webhooks', 'POST /api/servers/:serverId/channels/:channelId/webhooks',
    'DELETE /api/servers/:serverId/channels/:channelId/webhooks/:webhookId', 'PATCH /api/servers/:serverId/channels/:channelId/webhooks/:webhookId',
    'DELETE /api/servers/:serverId/channels/:channelId/webhooks/:webhookId/avatar', 'POST /api/servers/:serverId/channels/:channelId/webhooks/:webhookId/avatar',
    'POST /api/servers/:serverId/channels/:channelId/webhooks/:webhookId/reset']
    .map((k) => [k, { gate: 'guards', why: 'requirePermission(MANAGE_CHANNELS) server-wide decides who is refused before the handler; the handler then ties the channel to the path\'s server (404: rule 2\'s T leaf), and refuses by its own rules what the matrix doesn\'t ask: a role or person at or above the asker\'s rank (routes/channelPermissions, routes/channelAccess: "You can only change …below you"), and bits the asker doesn\'t hold (canChangeBits, channel-permissions.test.mjs, access-escalation.test.mjs)' }])),
  // ---- (fix 1) a server's routes whose guards stop at requireAuth or requireMember
  ...Object.fromEntries(['GET /api/servers/:serverId', 'GET /api/servers/:serverId/channels', 'GET /api/servers/:serverId/discord-roles', 'GET /api/servers/:serverId/emoji',
    'GET /api/servers/:serverId/events', 'GET /api/servers/:serverId/events/:eventId', 'GET /api/servers/:serverId/gifs', 'GET /api/servers/:serverId/held', 'GET /api/servers/:serverId/invites',
    'GET /api/servers/:serverId/media', 'GET /api/servers/:serverId/onboarding', 'GET /api/servers/:serverId/profiles/:userId',
    'GET /api/servers/:serverId/roles', 'GET /api/servers/:serverId/roles/:roleId/members', 'GET /api/servers/:serverId/search', 'GET /api/servers/:serverId/sounds',
    'GET /api/servers/:serverId/transfer', 'GET /api/servers/:serverId/voice', 'GET /api/servers/:serverId/badges/members/:userId']
    .map((k) => [k, { gate: 'member', why: 'a member\'s (or a look\'s) read of the server, each answering by the asker\'s own access inside (the channel list and search filter by it); nothing more asked' }])),
  'GET /api/servers/:serverId/members': { gate: 'member', why: 'routes/servers/index.ts:404 (lib/members.ts): a member\'s read of the member list; `?channelId=` of a channel the asker can\'t see answers as a made-up one (0.10.0 F9a; K3-10 until then, the matrix\'s own ask below)' },
  'POST /api/servers/:serverId/invites': { gate: 'member', need: 'CREATE_INVITE', lockFirst: true, why: 'routes/invites/index.ts:71-79: invites locked to nobody first (409, LOCKED_ROUTES), then Create invites (403)' },
  'DELETE /api/servers/:serverId/invites/:inviteId': { gate: 'member', author: 'principal', need: 'MANAGE_INVITES', why: 'routes/invites/index.ts:283-300: its maker or Manage invites (403); the fixture\'s invite is the Principal\'s' },
  'POST /api/servers/:serverId/held/:heldId/post': { gate: 'bit404:MANAGE_MESSAGES', why: 'routes/held (lib/held.ts postHeld): the held message where the asker holds Manage messages, else 404' },
  'POST /api/servers/:serverId/held/:heldId/refuse': { gate: 'bit404:MANAGE_MESSAGES', why: 'routes/held, as post (the body read first: 400)' },
  'GET /api/servers/:serverId/threads': { gate: 'anyone', why: 'routes/threads/index.ts:15-24: the threads the asker follows there, in channels they can read (lib/threads followedThreads): none for someone not in it, 200 {"threads":[]} the same as for a made-up server (rule 2 asks it)' },
  'GET /api/servers/:serverId/my-removal': { gate: 'anyone', why: 'routes/moderation/index.ts:410-416: the asker\'s own removal from it, if any (a member is told none)' },
  'DELETE /api/servers/:serverId/roles/owner': { gate: 'resetTitle', why: 'routes/roles/index.ts:249-262: an instance Admin with Lock settings or a moderating look, never the Principal; refused 403 in the server, 404 outside it' },
  'POST /api/servers/:serverId/voice/members/:userId': { gate: 'none404', body: { action: 'mute' }, why: 'routes/voice/index.ts:518-530: the body (400), then the target in a call here (404: the target is in none)' },
  'POST /api/servers/:serverId/transfer/accept': { gate: 'anyone', why: 'routes/transfers/index.ts:255-270: a pending transfer to the asker, "No pending transfer for you" (404) the same for no such server (0.10.0 F9a, K3-5 until then; EXCEPTIONS: none waits)' },
  'POST /api/servers/:serverId/transfer/decline': { gate: 'anyone', why: 'routes/transfers/index.ts:226-241: a pending transfer to the asker (EXCEPTIONS: none waits)' },
  'POST /api/public-servers/:serverId/join': { gate: 'none404', why: 'routes/publicServers: a public server joined without an invite; S isn\'t public, 404 to everyone' },
  // ---- (fix 1) routes that take someone else's id in the body or a server's id beside /me (they were skipped)
  'POST /api/dms': { gate: 'sharesServer', body: { userId: '{target}' }, why: 'routes/dms/index.ts:205-227: the body (400), then no such person, a deactivated one and a stranger the same 403 (You can message friends and people you share a server with; 0.10.0 F9a, K3-7 until then: 404 for none), a bot not first (403)' },
  'POST /api/friends/requests': { gate: 'sharesServer404', body: { userId: '{target}' }, why: 'routes/friends/index.ts:154-175: the body (400), then who may ask them by their setting (the target\'s: people they share a server with), else hidden (404)' },
  'POST /api/reports': { gate: 'channel', hidden: 'READ_HISTORY', lookNeed: 'MANAGE_MESSAGES|KICK_MEMBERS|BAN_MEMBERS', body: { messageId: '{message}', reason: 'spam' },
    why: 'routes/reports/index.ts:92-110: a message the asker can read (404), a look reports only as one who handles reports (actsBy REPORT_HANDLING, 403), as GET /reports/where' },
  'GET /api/reports/where': { gate: 'channel', hidden: 'READ_HISTORY', lookNeed: 'MANAGE_MESSAGES|KICK_MEMBERS|BAN_MEMBERS', why: 'routes/reports/index.ts:431-442: the message read (404), a look only as one who handles reports (403)' },
  'POST /api/attachments/messages': { gate: 'anyone', body: { messageIds: ['{message}'] }, why: 'routes/attachments/index.ts:258-275: the files of the messages the asker can read, the rest left out (200 whoever asks; the fixture\'s message has none)' },
  'GET /api/servers/:serverId/me': { gate: 'member', why: 'what the asker can do here, by their own access' },
  'GET /api/servers/:serverId/me/limits': { gate: 'member', why: 'the asker\'s own limits here, by their own access' },
  'PUT /api/users/me/notifications/:serverId': { gate: 'membership', why: 'routes/users/index.ts:330-337: a member\'s own row (404 else, a look too)' },
  'PUT /api/users/me/notifications/:serverId/channels/:channelId': { gate: 'channel', why: 'routes/users/index.ts:360-366: a channel the asker can open, of the path\'s server (404)' },
  'POST /api/users/me/discord-communities/:serverId/join': { gate: 'none403', why: 'routes/discordRoles/index.ts:53: only someone the server\'s Discord knows (S came from no Discord: 403 to everyone)' },
  'POST /api/reports/:reportId/resolve': { gate: 'bit404:MANAGE_MESSAGES|KICK_MEMBERS|BAN_MEMBERS', body: { outcome: 'dismissed' }, why: 'routes/reports/index.ts:356-363 handleable: a server report its handlers (handlesServer, REPORT_HANDLING) see, else 404' },
  'POST /api/reports/:reportId/pass-up': { gate: 'bit404:MANAGE_MESSAGES|KICK_MEMBERS|BAN_MEMBERS', why: 'routes/reports/index.ts:487-490, handleable as resolve' },
  'GET /api/reports/:reportId/picture/:name': { gate: 'bit404:MANAGE_MESSAGES|KICK_MEMBERS|BAN_MEMBERS', why: 'routes/reports/index.ts:411-418: a picture of a report its handlers see; asked with a well-formed made-up name (32 hex .webp), so the report check runs and its handlers are answered 404 (no such picture)' },
  'DELETE /api/held/:heldId': { gate: 'holder:member', why: 'lib/held.ts:244-248 deleteHeldMine: its author\'s own held message alone (404; the fixture\'s is the member\'s)' },
  'PUT /api/users/me/badges/:badgeId/hidden': { gate: 'none404', body: { hidden: true }, why: 'routes/badges/me.ts:35-44: a badge the asker holds (404: nobody holds the fixture\'s)' },
  // ---- a conversation's: its own people only (DESIGN-DECISIONS "A DM is its people's alone"): the cast's DM is member's and listed's
  ...Object.fromEntries(['GET /api/dms/:channelId', 'PATCH /api/dms/:channelId', 'GET /api/dms/:channelId/messages', 'GET /api/dms/:channelId/search', 'GET /api/dms/:channelId/deleted',
    'POST /api/dms/:channelId/call/camera', 'DELETE /api/dms/:channelId/call/camera', 'POST /api/dms/:channelId/call/cancel', 'POST /api/dms/:channelId/call/decline',
    'POST /api/dms/:channelId/call/leave', 'POST /api/dms/:channelId/call/screen', 'DELETE /api/dms/:channelId/call/screen', 'POST /api/dms/:channelId/call/ring', 'POST /api/dms/:channelId/call',
    'POST /api/dms/:channelId/close', 'POST /api/dms/:channelId/open', 'POST /api/dms/:channelId/read', 'PUT /api/dms/:channelId/mute', 'POST /api/dms/:channelId/members',
    'DELETE /api/dms/:channelId/members/:userId', 'POST /api/dms/:channelId/messages/:messageId/unread', 'PATCH /api/dms/:channelId/messages/:messageId', 'DELETE /api/dms/:channelId/messages/:messageId',
    'POST /api/dms/:channelId/unencrypted',
  ].map((k) => [k, { gate: 'dm', why: 'the conversation\'s own people only: anyone else, an instance Admin or the Creator included, is answered 404 as for no such conversation' }])),
  // ---- encryption is turned off (1.0.0, no-e2ee S1): routes/e2ee looks up no conversation, so its guards alone decide who
  // gets that far, and EXCEPTIONS gives the 409 E2EE_OFF it then answers everyone
  ...Object.fromEntries(['GET /api/e2ee/channels/:channelId', 'GET /api/e2ee/channels/:channelId/commits', 'POST /api/e2ee/channels/:channelId/commits',
    'POST /api/e2ee/channels/:channelId/encryption', 'POST /api/e2ee/channels/:channelId/restart', 'GET /api/e2ee/channels/:channelId/epoch-keys',
    'PUT /api/e2ee/channels/:channelId/epoch-keys', 'GET /api/e2ee/channels/:channelId/export', 'POST /api/e2ee/channels/:channelId/key-packages',
    'GET /api/e2ee/channels/:channelId/sealed', 'POST /api/e2ee/channels/:channelId/sealed', 'GET /api/e2ee/channels/:channelId/welcome',
  ].map((k) => [k, { gate: 'anyone', why: 'routes/e2ee (no-e2ee S1): no lookup of the conversation; 409 E2EE_OFF to anyone past the guards (EXCEPTIONS)' }])),
  // ---- someone's own thing, by id: its owner only (404 to anyone else)
  'PATCH /api/bots/:botId': { gate: 'holder:principal', why: 'routes/bots: the bot\'s owner (the Principal made the cast\'s bot); anyone else 404' },
  'DELETE /api/bots/:botId': { gate: 'holder:principal', why: 'as PATCH' },
  'POST /api/bots/:botId/avatar': { gate: 'holder:principal', why: 'as PATCH' },
  'DELETE /api/bots/:botId/avatar': { gate: 'holder:principal', why: 'as PATCH' },
  'POST /api/bots/:botId/tokens': { gate: 'holder:principal', why: 'as PATCH' },
  'DELETE /api/bots/:botId/tokens/:tokenId': { gate: 'holder:principal', why: 'as PATCH' },
  // ---- people: a profile of someone you share a server with (the target is in S alone)
  'GET /api/users/:userId': { gate: 'membership', why: 'routes/users: someone you share a server, a conversation or a friendship with; a look shares nothing' },
  'GET /api/users/:userId/badges': { gate: 'membership', why: 'as GET /api/users/:userId' },
  // ---- a server's, by what the handler asks
  'GET /api/servers/:serverId/members/:userId/recent-messages': { gate: 'bit:MANAGE_MESSAGES', why: 'routes/moderation/index.ts reachOf: the channels where the asker holds Manage messages' },
  'POST /api/servers/:serverId/members/:userId/delete-messages': { gate: 'bit:MANAGE_MESSAGES', why: 'as recent-messages' },
  'GET /api/servers/:serverId/reports': { gate: 'bit404:MANAGE_MESSAGES|KICK_MEMBERS|BAN_MEMBERS', why: 'routes/reports/index.ts:302 handlesServer (REPORT_HANDLING): 404 to anyone else' },
  'GET /api/servers/:serverId/safety': { gate: 'bit:MANAGE_MESSAGES|TIMEOUT_MEMBERS|KICK_MEMBERS|BAN_MEMBERS|MANAGE_SERVER', why: 'the rule decided 2026-11-03: a moderator or Manage server reads it (routes/safety/index.ts: isModerator or Manage server; 0.10.0 F9a, K3-8 until then: isModerator alone)' },
  'PATCH /api/servers/:serverId/safety': { gate: 'bit:KICK_MEMBERS|BAN_MEMBERS|MANAGE_SERVER', why: 'routes/safety/index.ts:149 (canLockDown, Manage server for the settings)' },
  'GET /api/servers/:serverId/safety/raid': { gate: 'bit:KICK_MEMBERS|BAN_MEMBERS|MANAGE_SERVER', why: 'routes/safety/index.ts:217 canLockDown' },
  'GET /api/servers/:serverId/safety/raid/voice': { gate: 'bit:MUTE_MEMBERS', why: 'routes/safety/index.ts:228 canMuteRaid' },
  'POST /api/servers/:serverId/safety/raid/voice': { gate: 'bit:MUTE_MEMBERS', why: 'routes/safety/index.ts:241 canMuteRaid' },
  'DELETE /api/servers/:serverId/safety/raid/voice': { gate: 'bit:MUTE_MEMBERS', why: 'routes/safety/index.ts:251 canMuteRaid' },
  'POST /api/servers/:serverId/events': { gate: 'bit:CREATE_EVENTS', why: 'routes/serverEvents/index.ts:56' },
  'PATCH /api/servers/:serverId/events/:eventId': { gate: 'bit:MANAGE_EVENTS', why: 'routes/serverEvents/index.ts:90 canEditEvent (the fixture\'s event is the Principal\'s)' },
  'DELETE /api/servers/:serverId/events/:eventId': { gate: 'bit:MANAGE_EVENTS', why: 'routes/serverEvents/index.ts:120, as PATCH' },
  'POST /api/attachments': { gate: 'channel:SEND_MESSAGES|SEND_IN_THREADS', needAll: ['ATTACH_FILES'], why: 'routes/attachments/index.ts:50-56: the channel in the query (getChannelAccess, 404), then Send messages or Send in threads, and Attach files (403); the file itself is never sent here (400 after)' },
  'PUT /api/servers/:serverId/onboarding': { gate: 'bit:MANAGE_SERVER', looks: 403, why: 'routes/onboarding/index.ts:86: Manage server, and never a look' },
  'PUT /api/servers/:serverId/onboarding/roles': { gate: 'member', looks: 403, why: 'routes/onboarding/index.ts:193: a look picks no roles' },
  'PUT /api/servers/:serverId/profiles/:userId': { gate: 'bit:MANAGE_NICKNAMES', why: 'routes/profiles/index.ts:116 (then the rank rule)' },
  // ---- the instance's, by what the handler asks
  'GET /api/instance/front-page': { gate: 'ibit:EDIT_ABOUT|MANAGE_ACCESS', why: 'routes/instance/index.ts:251 searchReaders' },
  'GET /api/instance/search': { gate: 'ibit:EDIT_ABOUT|MANAGE_ACCESS', why: 'routes/instance/index.ts:251 searchReaders' },
  'GET /api/instance/reports': { gate: 'ibit:HANDLE_REPORTS', why: 'routes/reports/index.ts:326 handlesInstance' },
  'GET /api/instance/hosting': { gate: 'ibit:MANAGE_USERS|MANAGE_ACCESS', why: 'routes/hosting `either`: Manage users answers requests to host, Manage access sees them' },
  'GET /api/instance/hosting/requests': { gate: 'ibit:MANAGE_USERS|MANAGE_ACCESS', why: 'as GET /api/instance/hosting' },
  'POST /api/instance/hosting/requests/:requestId/approve': { gate: 'ibit:MANAGE_USERS', why: 'routes/hosting/index.ts:43 needAnswers' },
  'POST /api/instance/hosting/requests/:requestId/decline': { gate: 'ibit:MANAGE_USERS', why: 'routes/hosting/index.ts:43 needAnswers' },
  'PUT /api/instance/hosting': { gate: 'ibit:MANAGE_ACCESS', why: 'routes/hosting/index.ts:40 needWays' },
  'POST /api/instance/hosting/preview': { gate: 'ibit:MANAGE_ACCESS', why: 'routes/hosting/index.ts:40 needWays' },
}

/**
 * Where a route's answer differs from what its guards and GATES say, by design, per cast member (`who`, or `*`), with
 * the class it gives (`allow`, or a status) and why. Keyed by `METHOD path`.
 */
export const EXCEPTIONS = {
  'POST /api/friends/requests/:userId/accept': { '*': { class: 404, why: 'no friend request from the target waits for anyone: nothing to accept (its own suite, friends, asks the yes)', onlyAllowed: true } },
  'POST /api/servers/:serverId/transfer/accept': { '*': { class: 404, why: 'no transfer of S waits for anyone (ownership asks the yes)', onlyAllowed: true } },
  'POST /api/servers/:serverId/transfer/decline': { '*': { class: 404, why: 'no transfer of S waits for anyone', onlyAllowed: true } },
  'GET /api/servers/:serverId/emoji/zip': { principal: { class: 404, why: 'nothing to zip: S has no emoji (media-zips asks the yes)' }, provost: { class: 404, why: 'as the Principal' } },
  'GET /api/servers/:serverId/gifs/zip': { principal: { class: 404, why: 'nothing to zip: S has no GIFs' }, provost: { class: 404, why: 'as the Principal' } },
  'GET /api/servers/:serverId/sounds/zip': { principal: { class: 404, why: 'nothing to zip: S has no sounds' }, provost: { class: 404, why: 'as the Principal' } },
  'POST /api/servers/:serverId/tour/poster': { principal: { class: 404, why: 'S has no tour video yet: a poster is for one (tour-video asks the yes)' }, serverMgr: { class: 404, why: 'as the Principal' } },
  'GET /api/servers/:serverId/export/download': { principal: { class: 404, why: 'no export made: POST …/export is on DESTRUCTIVE (server-archive asks the yes)' } },
  'POST /api/servers/:serverId/ban-keeps/undo': { '*': { class: 404, why: 'nothing kept to undo (ban-evasion asks the yes)', onlyAllowed: true } },
  'PATCH /api/servers/:serverId/bans/:userId': { '*': { class: 404, why: 'the target isn\'t banned (PUT …/bans is on DESTRUCTIVE): no such ban', onlyAllowed: true } },
  // Encryption is turned off (1.0.0, no-e2ee S1): routes/e2ee answers 409 E2EE_OFF to anyone its guards let through,
  // whatever the conversation, device or approval (no-e2ee asks every route, and that GET /api/e2ee names no device)
  ...Object.fromEntries([
    'DELETE /api/e2ee/approvals/:approvalId', 'GET /api/e2ee/approvals/:approvalId', 'POST /api/e2ee/approvals/:approvalId/answer',
    'POST /api/e2ee/approvals/:approvalId/confirm', 'POST /api/e2ee/approvals/:approvalId/reveal', 'GET /api/e2ee/channels/:channelId',
    'GET /api/e2ee/channels/:channelId/commits', 'POST /api/e2ee/channels/:channelId/commits', 'POST /api/e2ee/channels/:channelId/encryption',
    'GET /api/e2ee/channels/:channelId/epoch-keys', 'PUT /api/e2ee/channels/:channelId/epoch-keys', 'GET /api/e2ee/channels/:channelId/export',
    'POST /api/e2ee/channels/:channelId/key-packages', 'POST /api/e2ee/channels/:channelId/restart', 'GET /api/e2ee/channels/:channelId/sealed',
    'POST /api/e2ee/channels/:channelId/sealed', 'GET /api/e2ee/channels/:channelId/welcome', 'DELETE /api/e2ee/devices/:deviceId',
    'POST /api/e2ee/devices/:deviceId/approval', 'POST /api/e2ee/devices/:deviceId/approve', 'GET /api/e2ee/devices/:deviceId/grant',
    'GET /api/e2ee/devices/:deviceId/key-packages', 'GET /api/e2ee/devices/:deviceId/keys', 'PUT /api/e2ee/devices/:deviceId/mls',
    'POST /api/e2ee/devices/:deviceId/seen',
  ].map((k) => [k, { '*': { class: 409, why: 'routes/e2ee: encryption is turned off, 409 E2EE_OFF to everyone the guards let through (no-e2ee)', onlyAllowed: true } }])),
  'GET /api/instance/front-page': { iAdmin: { class: 404, why: 'no front page written for visitors (landing asks the yes)' }, iCreator: { class: 404, why: 'as iAdmin' } },
  'DELETE /api/server-imports/:importId': { '*': { class: 204, why: 'routes/server-imports: deletes only the asker\'s own import, by request.user, and answers 204 whether there was one or not (asked with a made-up id: none)', onlyAllowed: true } },
}

/**
 * Routes that answer someone not in the server 403 by design, each with why (rule 1 holds everywhere else). Rule 2 still
 * holds for each: the same 403 for a made-up server.
 */
export const RULE1_EXEMPT = {
  'POST /api/users/me/discord-communities/:serverId/join': 'joining a server its Discord says you belong to: the asker is never in it yet; refused 403 the same for a real server as for a made-up one',
}

/**
 * Leads: disagreements that are bugs, reported as TODO with their id until the fix. None left: K3-3, K3-4, K3-5, K3-7,
 * K3-8 and K3-10 were fixed in 0.10.0 F9a (requireOwner's 404 to outsiders, the access checks before the body, the
 * transfer's and the DM's answers, Manage server reading the safety page, the member list's channel).
 */
export const KNOWN = {}

/**
 * Not asked on the allowed side, each with why: a DELETE, or an action whose `{}` would do it (end a transfer, leave,
 * start an import). Their refusals are asked; their success is the feature suites' (and the matrix's success side, planned for
 * 0.10.x, K3-D1).
 */
export const DESTRUCTIVE = {
  'POST /api/invites/:code/accept': 'joins the server: the cast\'s memberships are the fixture',
  'POST /api/public-servers/:serverId/join': 'joins the server',
  'POST /api/friends/links/:code': 'makes the asker and the target friends (who reaches whom changes)',
  'PUT /api/friends/blocks/:userId': 'blocks the target (who reaches whom changes)',
  'PUT /api/servers/:serverId/bans/:userId': 'bans the target: `{}` is a ban with no reason',
  'POST /api/servers/:serverId/held/:heldId/post': 'posts the held message, which is then gone from the queue',
  'POST /api/servers/:serverId/held/:heldId/refuse': 'refuses the held message, which is then gone from the queue',
  'POST /api/polls/:pollId/end': 'ends the poll',
  'POST /api/servers/:serverId/export': 'starts an export of the whole server (a job and a file)',
  'POST /api/bots/:botId/tokens': 'makes the bot another token',
  'POST /api/reports/:reportId/pass-up': 'passes the report up to the instance\'s Admins',
  'POST /api/reports/:reportId/resolve': 'resolves the report',
  'POST /api/channels/:channelId/pages/:pageId/lock': 'holds the page for its editor (others then get 423)',
  'POST /api/dms/:channelId/call': 'starts a call in the conversation (it rings)',
  'POST /api/servers/:serverId/channels/:channelId/voice': 'joins the voice channel\'s call',
  'POST /api/servers/:serverId/channels/:channelId/stage': 'starts the stage',
  'POST /api/friends/requests': 'asks the target to be friends (who reaches whom changes)',
  'POST /api/reports': 'makes a report each time it\'s asked',
}

/**
 * Bits shown both ways by the matrix (scripts/check-bit-coverage.mjs counts them beside its `// bit:` markers): each
 * names a bit, a side, the route that shows it and the cast member who asks. The matrix asserts every entry (granted:
 * let through; refused: 403) and fails on an entry whose route isn't in test/routes.json or wasn't asked as that member;
 * the gate fails on one naming no bit, or a route test/routes.json doesn't have.
 */
export const BIT_CASES = [
  // [kind, bit, side, route, who]: granted = let through (anything but 401, 403 and 404), refused = 403
  ['server', 'MANAGE_ROLES', 'granted', 'POST /api/servers/:serverId/roles', 'provost'],
  ['server', 'MANAGE_ROLES', 'refused', 'POST /api/servers/:serverId/roles', 'member'],
  // (fix 1) refusals only the guard makes: the Proctor holds Kick, so editing @everyone to add it passes canChangeBits; a
  // member sees #general and still may not read its overrides
  ['server', 'MANAGE_ROLES', 'refused', 'PATCH /api/servers/:serverId/roles/:roleId', 'proctor'],
  ['server', 'MANAGE_ROLES', 'granted', 'PATCH /api/servers/:serverId/roles/:roleId', 'provost'],
  ['server', 'MANAGE_CHANNELS', 'refused', 'GET /api/servers/:serverId/channels/:channelId/permissions', 'member'],
  ['server', 'MANAGE_CHANNELS', 'granted', 'GET /api/servers/:serverId/channels/:channelId/permissions', 'provost'],
  ['server', 'MANAGE_SERVER', 'granted', 'GET /api/servers/:serverId/bots', 'principal'],
  ['server', 'MANAGE_SERVER', 'refused', 'GET /api/servers/:serverId/bots', 'provost'],
  ['server', 'MANAGE_CHANNELS', 'granted', 'GET /api/servers/:serverId/channels/:channelId/webhooks', 'provost'],
  ['server', 'MANAGE_CHANNELS', 'refused', 'GET /api/servers/:serverId/channels/:channelId/webhooks', 'proctor'],
  ['server', 'MANAGE_EMOJI', 'granted', 'POST /api/servers/:serverId/emoji', 'provost'],
  ['server', 'MANAGE_EMOJI', 'refused', 'POST /api/servers/:serverId/emoji', 'proctor'],
  ['server', 'BAN_MEMBERS', 'granted', 'GET /api/servers/:serverId/bans', 'provost'],
  ['server', 'BAN_MEMBERS', 'refused', 'GET /api/servers/:serverId/bans', 'proctor'],
  ['server', 'KICK_MEMBERS', 'refused', 'DELETE /api/servers/:serverId/members/:userId', 'member'],
  ['server', 'TIMEOUT_MEMBERS', 'granted', 'POST /api/servers/:serverId/members/:userId/timeout', 'proctor'],
  ['server', 'TIMEOUT_MEMBERS', 'refused', 'POST /api/servers/:serverId/members/:userId/timeout', 'member'],
  ['server', 'PIN_MESSAGES', 'granted', 'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/pin', 'proctor'],
  ['server', 'PIN_MESSAGES', 'refused', 'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/pin', 'member'],
  ['server', 'MANAGE_THREADS', 'granted', 'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/thread-lock', 'proctor'],
  ['server', 'MANAGE_THREADS', 'refused', 'PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/thread-lock', 'member'],
  ['server', 'EDIT_PAGES', 'granted', 'POST /api/channels/:channelId/pages', 'provost'],
  ['server', 'EDIT_PAGES', 'refused', 'POST /api/channels/:channelId/pages', 'member'],
  ['server', 'MANAGE_STAGE', 'granted', 'PATCH /api/servers/:serverId/channels/:channelId/stage', 'proctor'],
  ['server', 'MANAGE_STAGE', 'refused', 'PATCH /api/servers/:serverId/channels/:channelId/stage', 'member'],
  ['server', 'REQUEST_TO_SPEAK', 'granted', 'PUT /api/servers/:serverId/channels/:channelId/stage/hand', 'member'],
  ['server', 'REQUEST_TO_SPEAK', 'refused', 'PUT /api/servers/:serverId/channels/:channelId/stage/hand', 'lookView'],
  ['server', 'ADD_REACTIONS', 'granted', 'PUT /api/messages/:messageId/reactions/:emoji', 'member'],
  ['server', 'ADD_REACTIONS', 'refused', 'PUT /api/messages/:messageId/reactions/:emoji', 'lookView'],
  ['server', 'CREATE_EVENTS', 'granted', 'POST /api/servers/:serverId/events', 'provost'],
  ['server', 'CREATE_EVENTS', 'refused', 'POST /api/servers/:serverId/events', 'member'],
  ['server', 'MANAGE_EVENTS', 'granted', 'PATCH /api/servers/:serverId/events/:eventId', 'provost'],
  ['server', 'MANAGE_EVENTS', 'refused', 'PATCH /api/servers/:serverId/events/:eventId', 'proctor'],
  ['server', 'MANAGE_NICKNAMES', 'granted', 'PUT /api/servers/:serverId/profiles/:userId', 'proctor'],
  ['server', 'MANAGE_NICKNAMES', 'refused', 'PUT /api/servers/:serverId/profiles/:userId', 'member'],
  ['server', 'MUTE_MEMBERS', 'granted', 'GET /api/servers/:serverId/safety/raid/voice', 'proctor'],
  ['server', 'MUTE_MEMBERS', 'refused', 'GET /api/servers/:serverId/safety/raid/voice', 'member'],
  ['server', 'MANAGE_MESSAGES', 'granted', 'GET /api/servers/:serverId/members/:userId/recent-messages', 'proctor'],
  ['server', 'MANAGE_MESSAGES', 'refused', 'GET /api/servers/:serverId/members/:userId/recent-messages', 'member'],
  ['instance', 'VIEW_AUDIT_LOG', 'granted', 'GET /api/instance/audit', 'iNarrow'],
  ['instance', 'VIEW_AUDIT_LOG', 'refused', 'GET /api/instance/audit', 'iHost'],
  ['instance', 'MANAGE_USERS', 'granted', 'GET /api/instance/flagged', 'iAdmin'],
  ['instance', 'MANAGE_USERS', 'refused', 'GET /api/instance/flagged', 'iNarrow'],
  ['instance', 'MANAGE_ACCESS', 'granted', 'GET /api/instance/call-reports', 'iAdmin'],
  ['instance', 'MANAGE_ACCESS', 'refused', 'GET /api/instance/call-reports', 'iUser'],
  ['instance', 'HANDLE_REPORTS', 'granted', 'GET /api/instance/reports', 'iAdmin'],
  ['instance', 'HANDLE_REPORTS', 'refused', 'GET /api/instance/reports', 'iUser'],
  ['instance', 'EDIT_ABOUT', 'granted', 'GET /api/instance/search', 'iAdmin'],
  ['instance', 'EDIT_ABOUT', 'refused', 'GET /api/instance/search', 'iHost'],
]
