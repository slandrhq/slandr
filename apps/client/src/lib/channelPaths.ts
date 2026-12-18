/**
 * Where a channel's messages live on the API. On the client a direct
 * message (2.3) is a channel with an empty serverId.
 */
export const channelBase = (serverId: string, channelId: string) =>
  serverId ? `/api/servers/${serverId}/channels/${channelId}` : `/api/dms/${channelId}`
