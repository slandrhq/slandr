import { FILLED_IN_LATER, tk } from '../i18n/index.js'

// Server permissions are 64-bit (0.7.5): bigints here and in the database,
// decimal strings in JSON (BigInt.prototype.toJSON on the server). The bits and hasPermission are the Interface
// Definitions' since 0.9.21 (MIT, packages/interface/src/permissions.ts), the same objects re-exported here.
import { Permissions } from '@slandr/interface'
export { Permissions, hasPermission, toBits } from '@slandr/interface'
export type { Permission, PermissionBits } from '@slandr/interface'

export const DEFAULT_PERMISSIONS =
  Permissions.VIEW_CHANNEL |
  Permissions.SEND_MESSAGES |
  Permissions.READ_HISTORY |
  Permissions.ATTACH_FILES |
  Permissions.CONNECT_VOICE |
  Permissions.SPEAK |
  Permissions.VIDEO |
  Permissions.CREATE_INVITE |
  Permissions.CREATE_POLLS |
  Permissions.CHANGE_NICKNAME |
  Permissions.ADD_REACTIONS |
  Permissions.SEND_IN_THREADS |
  Permissions.REQUEST_TO_SPEAK |
  Permissions.USE_SOUNDBOARD

// Every defined bit. What the server's Principal (owner) and ADMINISTRATOR
// holders effectively have.
export const ALL_PERMISSIONS: bigint = Object.values(Permissions).reduce((acc, bit) => acc | bit, 0n)

export const MODERATOR_PERMISSIONS =
  Permissions.MANAGE_MESSAGES |
  Permissions.PIN_MESSAGES |
  Permissions.MUTE_MEMBERS |
  Permissions.DEAFEN_MEMBERS |
  Permissions.MOVE_MEMBERS |
  Permissions.KICK_MEMBERS |
  Permissions.MANAGE_NICKNAMES |
  Permissions.TIMEOUT_MEMBERS |
  Permissions.MANAGE_THREADS |
  Permissions.MANAGE_STAGE

export const MINISTRATOR_PERMISSIONS =
  MODERATOR_PERMISSIONS |
  Permissions.MENTION_EVERYONE |
  Permissions.BAN_MEMBERS |
  Permissions.MANAGE_CHANNELS |
  Permissions.MANAGE_ROLES |
  Permissions.MANAGE_INVITES |
  Permissions.EDIT_PAGES |
  Permissions.MANAGE_EMOJI |
  Permissions.CREATE_EVENTS |
  Permissions.MANAGE_EVENTS

// Roles every new server starts with besides @everyone, highest first.
// Positions: @everyone is always 0; roles above it count up from 1.
// The collegiate names (0.9.21): Provost (the Ministrator until then) and
// Proctor (the Moderator). Each is marked with what it is (`seeded`), so
// Slandr finds it whatever a server renames it to.
export const DEFAULT_ROLES = [
  { name: 'Provost', color: '#5b47b0', permissions: MINISTRATOR_PERMISSIONS, position: 2, seeded: 'provost' },
  { name: 'Proctor', color: '#2f7d70', permissions: MODERATOR_PERMISSIONS, position: 1, seeded: 'proctor' },
] as const

// What each permission means, grouped the way the roles editor shows them
// (design 4.2). Phrases for the catalog (0.9.20), translated where they're
// drawn: `t(p.label)`, `t(p.description)`. The five that name the server
// ("this server") have a second form with its name, `descriptionNamed`, for a
// place that knows it (Server settings → Roles):
// `t(p.descriptionNamed ?? p.description, { server: name })`.
// A group's English is also its id.
export const PERMISSION_GROUPS = [tk('General'), tk('Messages'), tk('Voice'), tk('Moderation'), tk('Events'), tk('Server'), tk('Dangerous')] as const

export const PERMISSION_INFO: {
  key: keyof typeof Permissions
  group: (typeof PERMISSION_GROUPS)[number]
  label: string
  description: string
  /** The description with the server's name in it ({{server}}), where `description` says "this server" */
  descriptionNamed?: string
}[] = [
  { key: 'VIEW_CHANNEL', group: 'General', label: tk('View channels'), description: tk('See channels and what is posted in them.') },
  { key: 'READ_HISTORY', group: 'General', label: tk('Read message history'), description: tk('Scroll back past the moment they joined.') },
  { key: 'CREATE_INVITE', group: 'General', label: tk('Create invites'), description: tk('Make invite links to this server.'), descriptionNamed: tk('Make invite links to {{server}}.', FILLED_IN_LATER) },
  { key: 'SEND_MESSAGES', group: 'Messages', label: tk('Send messages'), description: tk('Post in text channels, and start posts in a forum.') },
  { key: 'SEND_IN_THREADS', group: 'Messages', label: tk('Send messages in threads'), description: tk('Reply in a thread under a message, and in a forum’s posts.') },
  { key: 'ADD_REACTIONS', group: 'Messages', label: tk('Add reactions'), description: tk('Put a new emoji on a message. Adding to one that’s already there needs only reading the channel.') },
  { key: 'ATTACH_FILES', group: 'Messages', label: tk('Attach files'), description: tk('Upload images and files with a message.') },
  { key: 'MENTION_EVERYONE', group: 'Messages', label: tk('Mention @everyone, @here and all roles'), description: tk('Notify everyone who can see a channel, those online, or any role.') },
  { key: 'CREATE_POLLS', group: 'Messages', label: tk('Create polls'), description: tk('Post polls where they can post.') },
  { key: 'MANAGE_MESSAGES', group: 'Messages', label: tk('Manage messages'), description: tk("Delete anyone's messages.") },
  { key: 'EDIT_PAGES', group: 'Messages', label: tk('Edit pages'), description: tk('Write, edit, reorder and delete pages in pages channels, and restore earlier versions.') },
  { key: 'PIN_MESSAGES', group: 'Messages', label: tk('Pin messages'), description: tk('Pin and unpin messages, and turn replies off on a pinned one.') },
  { key: 'MANAGE_THREADS', group: 'Messages', label: tk('Manage threads'), description: tk('Lock a thread, and lock, close, pin, rename and retag anyone’s post in a forum.') },
  { key: 'CHANGE_NICKNAME', group: 'General', label: tk('Change nickname'), description: tk('Set their own nickname, avatar, banner and About for this server.'), descriptionNamed: tk('Set their own nickname, avatar, banner and About for {{server}}.', FILLED_IN_LATER) },
  { key: 'CONNECT_VOICE', group: 'Voice', label: tk('Join voice'), description: tk('Connect to voice channels.') },
  { key: 'SPEAK', group: 'Voice', label: tk('Speak'), description: tk('Talk in voice channels.') },
  { key: 'VIDEO', group: 'Voice', label: tk('Video'), description: tk('Turn on their camera and share their screen.') },
  { key: 'MUTE_MEMBERS', group: 'Voice', label: tk('Mute others'), description: tk('Silence someone in voice for everyone, and stop their video or screen share.') },
  { key: 'DEAFEN_MEMBERS', group: 'Voice', label: tk('Deafen others'), description: tk('Stop someone hearing a voice channel.') },
  { key: 'MOVE_MEMBERS', group: 'Voice', label: tk('Move members'), description: tk("Move people between voice channels, disconnect them, and join a channel when it's full.") },
  { key: 'USE_SOUNDBOARD', group: 'Voice', label: tk('Use soundboard'), description: tk('Play this server’s sounds into a call.'), descriptionNamed: tk('Play {{server}}’s sounds into a call.', FILLED_IN_LATER) },
  { key: 'REQUEST_TO_SPEAK', group: 'Voice', label: tk('Request to speak'), description: tk('Raise a hand in a stage’s audience.') },
  { key: 'MANAGE_STAGE', group: 'Voice', label: tk('Manage stage'), description: tk('Start and end a stage, set its topic, and bring people up and down.') },
  { key: 'TIMEOUT_MEMBERS', group: 'Moderation', label: tk('Time out members'), description: tk('Reading only, for a while: no posting, reacting, calls or speaking.') },
  { key: 'KICK_MEMBERS', group: 'Moderation', label: tk('Kick members'), description: tk('Remove someone. They can rejoin with an invite.') },
  { key: 'BAN_MEMBERS', group: 'Moderation', label: tk('Ban members'), description: tk('Remove someone and block them from rejoining.') },
  { key: 'MANAGE_NICKNAMES', group: 'Moderation', label: tk('Manage nicknames'), description: tk('Change or clear anyone’s nickname and server profile, for roles below theirs.') },
  { key: 'CREATE_EVENTS', group: 'Events', label: tk('Create events'), description: tk('Make events, and change or cancel their own.') },
  { key: 'MANAGE_EVENTS', group: 'Events', label: tk('Manage events'), description: tk('Change or cancel anyone’s event.') },
  { key: 'MANAGE_CHANNELS', group: 'Server', label: tk('Manage channels'), description: tk('Create, edit and delete channels.') },
  { key: 'MANAGE_ROLES', group: 'Server', label: tk('Manage roles'), description: tk('Edit roles below their own and give them to people, and make and give this server’s badges.'), descriptionNamed: tk('Edit roles below their own and give them to people, and make and give {{server}}’s badges.', FILLED_IN_LATER) },
  { key: 'MANAGE_EMOJI', group: 'Server', label: tk('Manage emoji, GIFs and sounds'), description: tk('Upload, rename and remove this server’s emoji, GIFs and soundboard sounds.'), descriptionNamed: tk('Upload, rename and remove {{server}}’s emoji, GIFs and soundboard sounds.', FILLED_IN_LATER) },
  { key: 'MANAGE_INVITES', group: 'Server', label: tk('Manage invites'), description: tk("See and revoke everyone's invites, not just their own.") },
  { key: 'MANAGE_SERVER', group: 'Server', label: tk('Manage server'), description: tk("Change the server's name and description.") },
  { key: 'ADMINISTRATOR', group: 'Dangerous', label: tk('Administrator'), description: tk('Every permission, including ones added later. Only for people you trust completely.') },
]

// Per-channel permissions (0.7.5): the ones that mean something for each
// kind of channel, which its overrides may allow or deny. A category's are
// every kind's, passed on to its synced channels.
const TEXT_BITS = [Permissions.VIEW_CHANNEL, Permissions.READ_HISTORY, Permissions.SEND_MESSAGES, Permissions.SEND_IN_THREADS, Permissions.ADD_REACTIONS,
  Permissions.ATTACH_FILES, Permissions.CREATE_POLLS, Permissions.MENTION_EVERYONE, Permissions.MANAGE_MESSAGES, Permissions.PIN_MESSAGES,
  Permissions.MANAGE_THREADS, Permissions.CREATE_INVITE]
const VOICE_BITS = [Permissions.VIEW_CHANNEL, Permissions.CONNECT_VOICE, Permissions.SPEAK, Permissions.VIDEO, Permissions.USE_SOUNDBOARD,
  Permissions.MUTE_MEMBERS, Permissions.DEAFEN_MEMBERS, Permissions.MOVE_MEMBERS, Permissions.CREATE_INVITE]
const PAGES_BITS = [Permissions.VIEW_CHANNEL, Permissions.EDIT_PAGES, Permissions.SEND_MESSAGES, Permissions.ADD_REACTIONS, Permissions.ATTACH_FILES,
  Permissions.MENTION_EVERYONE, Permissions.MANAGE_MESSAGES, Permissions.CREATE_INVITE]
const bitsOf = (list: bigint[]) => list.reduce((a, b) => a | b, 0n)
// A forum (0.9.11): Send messages there is starting a post; no pins of its own (a post is pinned with Manage threads).
const FORUM_BITS = TEXT_BITS.filter((b) => b !== Permissions.PIN_MESSAGES)
// A stage: who speaks is the stage's business, so Speak and the soundboard aren't a channel's to give there.
const STAGE_BITS = [Permissions.VIEW_CHANNEL, Permissions.CONNECT_VOICE, Permissions.REQUEST_TO_SPEAK, Permissions.MANAGE_STAGE,
  Permissions.SEND_MESSAGES, Permissions.ADD_REACTIONS, Permissions.MANAGE_MESSAGES, Permissions.MUTE_MEMBERS, Permissions.MOVE_MEMBERS, Permissions.CREATE_INVITE]
export const CHANNEL_PERMISSIONS: Record<'text' | 'voice' | 'video' | 'pages' | 'category' | 'forum' | 'stage', bigint> = {
  text: bitsOf(TEXT_BITS),
  voice: bitsOf(VOICE_BITS),
  video: bitsOf(VOICE_BITS),
  pages: bitsOf(PAGES_BITS),
  forum: bitsOf(FORUM_BITS),
  stage: bitsOf(STAGE_BITS),
  category: bitsOf([...TEXT_BITS, ...VOICE_BITS, ...PAGES_BITS, ...STAGE_BITS]),
}

/**
 * 0.9.11's rule for a permission set written before it, so nothing changes
 * for a server that exists: each new permission goes wherever the one it
 * stood under was held (or, for an override, allowed or denied). Migration
 * 0084 does this to the database; an archive made before 0.9.11 gets it as
 * it's imported. `channel` narrows it to what that kind of channel's
 * overrides may carry; a role's set takes all of it.
 */
export function upgradePermissions(bits: bigint, channel?: keyof typeof CHANNEL_PERMISSIONS): bigint {
  const P = Permissions
  let add = 0n
  if (bits & P.KICK_MEMBERS) add |= P.TIMEOUT_MEMBERS
  if (bits & P.SEND_MESSAGES) add |= P.ADD_REACTIONS | P.SEND_IN_THREADS
  if (bits & P.MANAGE_MESSAGES) add |= P.MANAGE_THREADS
  if (bits & P.SPEAK) add |= P.USE_SOUNDBOARD | P.REQUEST_TO_SPEAK
  if ((bits & P.MUTE_MEMBERS) && (bits & P.MOVE_MEMBERS)) add |= P.MANAGE_STAGE
  if (bits & P.MANAGE_CHANNELS) add |= P.CREATE_EVENTS | P.MANAGE_EVENTS
  return bits | (channel ? add & CHANNEL_PERMISSIONS[channel] : add)
}
