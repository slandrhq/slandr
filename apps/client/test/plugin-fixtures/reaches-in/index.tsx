// A client plugin that reaches into Slandr's own code (CI's client step): the build must stop on it, naming this file
// and the import, since a plugin reaches Slandr only through @slandr/plugin/client. Never typechecked or built otherwise.
import { registerAdminPage } from '@/lib/registry'

registerAdminPage({ to: '/admin/reaches-in', label: 'Reaches in', permission: null, icon: null, element: null })
