// The Plugin API's registrations (0.9.21, index.tsx re-exports them): a plugin's admin page, Server settings section and
// Home card in their public shapes, put into Slandr's own registries. Apart from the components, so the client's unit
// tests can load them.
import { lockedBits } from '@slandr/shared'
import type * as Api from '@slandr/plugin/client'
import { registerAdminPage as registerAdmin, registerServerSettingsSection as registerSection } from '../lib/registry'
import { registerHomeCard as registerCard } from '../components/home/registry'
import type { ServerAccess } from '../lib/types'

export const registerAdminPage: typeof Api.registerAdminPage = (page) => {
  registerAdmin({ to: page.to, label: page.label, permission: page.permission, icon: page.icon, element: page.element, group: page.group })
}

/** A server access as a plugin's section is told it: no rank, no lock values, the locked bits as a decimal string. */
export const accessView = (access: ServerAccess): Api.ServerAccessView => ({
  isOwner: access.isOwner,
  permissions: access.permissions,
  withheld: String(access.locks ? lockedBits(access.locks) : 0n),
  adminView: access.adminView ?? null,
})

export const registerServerSettingsSection: typeof Api.registerServerSettingsSection = (section) => {
  registerSection({
    id: section.id,
    label: section.label,
    icon: section.icon,
    visible: (access) => section.visible(accessView(access)),
    render: ({ serverId, serverName, access }) => section.render({ serverId, serverName, access: accessView(access) }),
    wide: section.wide,
  })
}

export const registerHomeCard: typeof Api.registerHomeCard = (card) => {
  // A plugin's title is in the reader's language already: never looked up in Slandr's catalog
  const title = card.title
  registerCard({
    id: card.id, title: typeof title === 'function' ? title : () => title, place: card.place, reads: card.reads, shows: card.shows,
    useShowing: card.useShowing, when: card.when, empty: card.empty, foot: card.foot, for: card.for, Card: card.Card,
  })
}
