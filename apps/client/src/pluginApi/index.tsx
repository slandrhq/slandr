/**
 * The Plugin API's browser side (0.9.21, version 1): Slandr's own implementation of `@slandr/plugin/client`. Inside
 * Slandr's build that entry is this file (vite.config.ts's alias), and a plugin's files reach Slandr through it alone:
 * the build refuses any other import of Slandr's code from a plugin's folder (the guard in vite.config.ts). The MIT
 * package's types are the source of truth: each export here is checked against them (`satisfies`, `typeof`), so the two
 * can't drift apart.
 *
 * What's here is thin on purpose: the registrations in their public shapes, `api` and `ApiError`, the viewer, the
 * instance and the language, and three components that pass on only the props the interface names, so Slandr can change
 * its own components' other props freely. The stores, every other component and the `@/` paths stay Slandr's own.
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type * as Api from '@slandr/plugin/client'
import { api as slandrApi, ApiError } from '../lib/api'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { AdminLayout } from '../components/layout/AdminLayout'
import { PageHeader } from '../components/layout/SettingsPage'
import { Card } from '../components/home/Card'

// ---------------------------------------------------------------- registrations (registrations.ts)

export { registerAdminPage, registerServerSettingsSection, registerHomeCard } from './registrations'

// ---------------------------------------------------------------- data

export { ApiError }
// The app's own requests (the same session, the same errors), as the interface names them: no uploads, no keepalive
export const api = {
  get: slandrApi.get,
  post: slandrApi.post,
  put: slandrApi.put,
  patch: slandrApi.patch,
  delete: slandrApi.delete,
} satisfies typeof Api.api
// Slandr's ApiError is the one the interface declares
void (ApiError satisfies typeof Api.ApiError)

// ---------------------------------------------------------------- who and where

export const useViewer: typeof Api.useViewer = () => {
  const id = useAuthStore((s) => s.user?.id)
  const name = useAuthStore((s) => s.user?.name)
  const instance = useAuthStore((s) => s.instance)
  return useMemo(() => (id ? { id, name: name ?? '', instance: instance ?? null } : null), [id, name, instance])
}

const instanceView = (info: { name: string; language?: string } | null): Api.InstanceView | null => (info ? { name: info.name, language: info.language ?? 'en' } : null)

export const useInstance: typeof Api.useInstance = () => {
  const name = useInstanceStore((s) => s.info?.name)
  const language = useInstanceStore((s) => s.info?.language)
  return useMemo(() => (name === undefined ? null : instanceView({ name, language })), [name, language])
}

export const getInstance: typeof Api.getInstance = () => instanceView(useInstanceStore.getState().info)

export const useLanguage: typeof Api.useLanguage = () => useTranslation().i18n.language || 'en'

// ---------------------------------------------------------------- components

export const AdminPage: typeof Api.AdminPage = ({ title, subtitle, wide, action, count, noun, children }) => (
  <AdminLayout title={title} subtitle={subtitle} wide={wide} action={action} count={count} noun={noun}>{children}</AdminLayout>
)

export const SectionHeader: typeof Api.SectionHeader = ({ title, sub, action }) => <PageHeader title={title} sub={sub} action={action} />

export const HomeCardFrame: typeof Api.HomeCardFrame = ({ id, title, count, aside, act, loading, loadingLabel, rows, empty, more, children }) => (
  <Card id={id} title={title} count={count} aside={aside} act={act} loading={loading} loadingLabel={loadingLabel} rows={rows} empty={empty} more={more}>{children}</Card>
)
