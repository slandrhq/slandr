import i18n from 'i18next'
import type { Badge, TakenBadge } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { badgesChanged } from '../../lib/badges'
import { showUndo } from './UndoToast'

/** Where a list of badges lives: the instance's (null) or a server's */
export const badgeBase = (serverId: string | null) => (serverId ? `/api/servers/${serverId}/badges` : '/api/instance/badges')

type Person = { id: string; name: string }
const errorWords = (err: unknown) => (err instanceof ApiError ? err.message : i18n.t('That didn’t work. Try again.'))

/**
 * Give a badge to people, at once (0.9.19, part nine): nothing asked first, the toast says it with Undo, and each is
 * in the Audit log. Answers the ids given (someone who had it already isn't given it again), or throws with the
 * server's words.
 */
export async function giveBadge(serverId: string | null, badge: Pick<Badge, 'id' | 'name'>, people: Person[]): Promise<string[]> {
  const { given } = await api.post<{ given: string[]; already: string[] }>(`${badgeBase(serverId)}/${badge.id}/give`, { userIds: people.map((p) => p.id) })
  if (!given.length) {
    showUndo(people.length === 1 ? i18n.t('{{name}} has {{badge}} already.', { name: people[0].name, badge: badge.name }) : i18n.t('They have {{badge}} already.', { badge: badge.name }))
    return given
  }
  const one = given.length === 1 ? people.find((p) => p.id === given[0]) : null
  // What this page shows of them loads again at once (the socket tells the people given, not whoever gave)
  badgesChanged({ serverId, userIds: given })
  showUndo(one ? i18n.t('Gave {{name}} {{badge}}.', { name: one.name, badge: badge.name }) : i18n.t('Gave {{badge}} to {{count}} people.', { badge: badge.name, count: given.length }),
    () => api.post(`${badgeBase(serverId)}/${badge.id}/take`, { userIds: given }).then(() => badgesChanged({ serverId, userIds: given })))
  return given
}

/** Take a badge away from people, at once; Undo gives it back as it was given (when, and by whom). */
export async function takeBadge(serverId: string | null, badge: Pick<Badge, 'id' | 'name'>, people: Person[]): Promise<TakenBadge[]> {
  const { taken } = await api.post<{ taken: TakenBadge[] }>(`${badgeBase(serverId)}/${badge.id}/take`, { userIds: people.map((p) => p.id) })
  if (!taken.length) return taken
  const one = taken.length === 1 ? people.find((p) => p.id === taken[0].userId) : null
  const ids = taken.map((one) => one.userId)
  badgesChanged({ serverId, userIds: ids })
  showUndo(one ? i18n.t('Took {{badge}} from {{name}}.', { badge: badge.name, name: one.name }) : i18n.t('Took {{badge}} from {{count}} people.', { badge: badge.name, count: taken.length }),
    () => api.post(`${badgeBase(serverId)}/${badge.id}/give`, { userIds: ids, restore: taken }).then(() => badgesChanged({ serverId, userIds: ids })))
  return taken
}

/** A give or a take that the server refused: its words in the toast, with nothing to undo */
export const refused = (err: unknown) => showUndo(errorWords(err))
