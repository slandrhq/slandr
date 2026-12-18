import i18n from 'i18next'
import { canOpenInstanceAdmin, hasInstanceAccess, type InstanceAccess, type InstancePermission } from '@slandr/shared'
import { useAuthStore } from '../stores/authStore'

/** Whether you hold an instance permission (the Creator holds all). */
export function useInstancePermission(permission: InstancePermission) {
  return useAuthStore((s) => hasInstanceAccess(s.instance, permission))
}

/** Whether instance admin opens for you at all. */
export function useCanOpenInstanceAdmin() {
  return useAuthStore((s) => canOpenInstanceAdmin(s.instance))
}

/** Whether to offer Instance admin: it opens for you, or it would once you set a password (0.9.13: it says so). */
export function useOffersInstanceAdmin() {
  return useAuthStore((s) => canOpenInstanceAdmin(s.instance) || !!s.instance?.passwordFirst)
}

/**
 * Your rank's name: "Creator", or your instance role's. Creator is the app's word (decided for 0.9.20: rank
 * names translated, one fixed word per language); a role's name is the instance's own, as its Admins wrote it.
 */
export function rankName(access: InstanceAccess | null | undefined) {
  if (!access) return ''
  return access.isCreator ? i18n.t('Creator') : access.role?.name ?? i18n.t('User')
}
