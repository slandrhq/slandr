import i18n from 'i18next'
import { useServerStore } from '../stores/serverStore'

/**
 * What a server calls its owner (0.9.20). The owner isn't a role (servers.owner_id), so the Principal (the Master until
 * 0.9.21) was a fixed word; now each server's Principal may choose a title (Server settings → Roles, their own entry):
 * "President", "Captain". Null is the default, "Principal", in your language; a chosen title is drawn as typed, like a
 * role's name.
 */
export const ownerTitle = (title: string | null | undefined) => title || i18n.t('Principal')

/**
 * A sentence that names the owner: the default's own sentence (translated whole, its "Principal" with it, so a language
 * can bend the word to the sentence), or the one that takes the server's title as a value. Only the one drawn is asked for.
 */
export const byTitle = <T>(title: string | null | undefined, plain: () => T, titled: (title: string) => T): T => (title ? titled(title) : plain())

/** "Principal of Workshop", or "President of Workshop" */
export const ownerOf = (title: string | null | undefined, server: string) =>
  byTitle(title, () => i18n.t('Principal of {{server}}', { server }), (own) => i18n.t('{{title}} of {{server}}', { title: own, server }))

/** A server's own title for its owner, from your server list (null: the default) */
export const useOwnerTitle = (serverId: string | null | undefined) =>
  useServerStore((s) => (serverId ? s.servers.find((x) => x.id === serverId)?.ownerTitle ?? null : null))
