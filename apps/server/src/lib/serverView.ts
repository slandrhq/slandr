import { servers } from '../db/index.js'

/**
 * The columns of a server every member is given (0.10.0 F9a, S113): what GET /api/servers/:serverId answers a member
 * who doesn't moderate (and GET /api/servers each one). Moderators read where the server stands (a lockdown, a raid,
 * the new-member wait, the spam limits) from GET /api/servers/:serverId and the safety event; nobody else is given
 * more of the row. Kept in one place so the event and the route can't drift apart.
 */
export const memberServerColumns = {
  id: servers.id, name: servers.name, description: servers.description, iconUrl: servers.iconUrl,
  iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
  ownerId: servers.ownerId, ownerTitle: servers.ownerTitle, createdAt: servers.createdAt, requireVerifiedEmail: servers.requireVerifiedEmail,
  bannerUrl: servers.bannerUrl, bannerInApp: servers.bannerInApp, bannerDesign: servers.bannerDesign, demoAt: servers.demoAt, demoHelpChannelId: servers.demoHelpChannelId,
}

type ServerRow = typeof servers.$inferSelect
export type MemberServer = Pick<ServerRow, keyof typeof memberServerColumns>

/**
 * A server row (an update's returning()) cut to what every member is given, for SERVER_UPDATED, which goes to the
 * whole server's room. Until 0.10.0 the whole row went: the safety rules, the channels to start in (which may name a
 * private channel), the lockdown and spam fields and the search settings, to every member.
 */
export function memberServerView(row: ServerRow): MemberServer {
  return Object.fromEntries((Object.keys(memberServerColumns) as (keyof MemberServer)[]).map((k) => [k, row[k]])) as MemberServer
}
