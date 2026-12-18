import { create } from 'zustand'
import type { HostRequestView, HostingAdminView, MyHosting, UpdateHostingInput } from '@slandr/shared'
import { api } from '../lib/api'
import { useAuthStore } from './authStore'

/**
 * How the Host role spreads (0.9.20). Instance admin → Hosting: the four ways and the requests to host, with the count
 * beside Hosting (for Manage users or Manage access; asked again when the server says it changed, hosting:changed in
 * hooks/useSocket.ts). And your own side (GET /api/users/me/hosting): Ask to host, Earned's conditions with your
 * progress, your host invites this month, and the Dashboard's line (asked again on hosting:mine).
 */
interface HostingState {
  admin: HostingAdminView | null
  open: number | null
  requests: { open: HostRequestView[]; answered: HostRequestView[] } | null
  mine: MyHosting | null
  loadAdmin: () => Promise<void>
  loadRequests: () => Promise<void>
  /** The count changed (or the connection is back): the count, and whatever is loaded */
  refresh: (open?: number) => Promise<void>
  save: (changes: UpdateHostingInput) => Promise<{ madeHosts: number }>
  answer: (id: string, kind: 'approve' | 'decline', reply: string) => Promise<void>
  loadMine: (check?: boolean) => Promise<MyHosting | null>
  /** Your side changed (hosting:mine): asked again if it's loaded */
  refreshMine: () => Promise<void>
  ask: (note: string) => Promise<void>
  withdraw: () => Promise<void>
  seen: () => void
  reset: () => void
}

/** An answer that arrives after a sign-out (or a sign-in as someone else) is the last person's: dropped. */
const asker = () => { const me = useAuthStore.getState().user?.id; return () => !!me && useAuthStore.getState().user?.id === me }

export const useHostingStore = create<HostingState>((set, get) => ({
  admin: null,
  open: null,
  requests: null,
  mine: null,
  loadAdmin: async () => {
    const still = asker()
    const admin = await api.get<HostingAdminView>('/api/instance/hosting')
    if (still()) set({ admin, open: admin.open })
  },
  loadRequests: async () => {
    const still = asker()
    const requests = await api.get<{ open: HostRequestView[]; answered: HostRequestView[] }>('/api/instance/hosting/requests')
    if (still()) set({ requests, open: requests.open.length })
  },
  refresh: async (open) => {
    if (open !== undefined) set({ open })
    const { admin, requests } = get()
    await Promise.all([
      admin || open === undefined ? get().loadAdmin() : null,
      requests ? get().loadRequests() : null,
    ])
  },
  save: async (changes) => {
    const still = asker()
    const res = await api.put<HostingAdminView & { madeHosts: number }>('/api/instance/hosting', changes)
    if (still()) set({ admin: res, open: res.open })
    return { madeHosts: res.madeHosts }
  },
  answer: async (id, kind, reply) => {
    await api.post(`/api/instance/hosting/requests/${id}/${kind}`, { reply })
    await Promise.all([get().loadRequests(), get().admin ? get().loadAdmin() : null])
  },
  loadMine: async (check) => {
    const still = asker()
    const mine = await api.get<MyHosting>(`/api/users/me/hosting${check ? '?check=1' : ''}`)
    if (!still()) return null
    set({ mine })
    // Earned on the spot (the + pressed): what you may do changed
    if (check && mine.rank === 'host') void useAuthStore.getState().loadInstanceAccess()
    return mine
  },
  refreshMine: async () => { if (get().mine) await get().loadMine() },
  ask: async (note) => {
    const res = await api.post<{ hosting: MyHosting }>('/api/users/me/hosting/request', { note })
    set({ mine: res.hosting })
  },
  withdraw: async () => {
    const res = await api.delete<{ hosting: MyHosting }>('/api/users/me/hosting/request')
    if (res) set({ mine: res.hosting })
  },
  seen: () => {
    api.send('/api/users/me/hosting/seen', {})
  },
  reset: () => set({ admin: null, open: null, requests: null, mine: null }),
}))
