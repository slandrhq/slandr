import { create } from 'zustand'
import type { ProblemReportView } from '@slandr/shared'
import { api } from '../lib/api'
import { useAuthStore } from './authStore'

/**
 * Instance admin → Problem reports (0.9.19, part eleven), as Call reports' store (0.9.16): the problems people
 * reported from anywhere in the app, newest first, and how many no Admin has opened yet (the count beside the page).
 * For Manage access; null until asked for, and asked again when the server says they changed
 * (problem-reports:changed, hooks/useSocket.ts).
 */
interface ProblemReportsState {
  reports: ProblemReportView[] | null
  unread: number | null
  load: () => Promise<void>
  /** The count alone: for the number beside Call reports, without the list */
  loadUnread: () => Promise<void>
  /** Asked again (the server says they changed, or the connection is back): the list if it's loaded, else the count */
  refresh: () => Promise<void>
  /** The page was opened with these on it: read, up to the newest it shows */
  markRead: (before: string) => Promise<void>
  remove: (id: string) => Promise<void>
  reset: () => void
}

/** An answer that arrives after a sign-out (or a sign-in as someone else) is the last person's: dropped. */
const asker = () => { const me = useAuthStore.getState().user?.id; return () => !!me && useAuthStore.getState().user?.id === me }

export const useProblemReportsStore = create<ProblemReportsState>((set, get) => ({
  reports: null,
  unread: null,
  load: async () => {
    const still = asker()
    const res = await api.get<{ reports: ProblemReportView[]; unread: number }>('/api/instance/problem-reports')
    if (still()) set({ reports: res.reports, unread: res.unread })
  },
  loadUnread: async () => {
    const still = asker()
    const res = await api.get<{ unread: number }>('/api/instance/problem-reports?only=unread')
    if (still()) set({ unread: res.unread })
  },
  refresh: async () => {
    const { reports, unread, load, loadUnread } = get()
    if (reports) await load()
    else if (unread !== null) await loadUnread()
  },
  markRead: async (before) => {
    const still = asker()
    const res = await api.post<{ unread: number }>('/api/instance/problem-reports/read', { before })
    if (still()) set({ unread: res.unread })
  },
  remove: async (id) => {
    await api.delete(`/api/instance/problem-reports/${id}`)
    set((s) => ({ reports: s.reports?.filter((r) => r.id !== id) ?? null }))
  },
  reset: () => set({ reports: null, unread: null }),
}))
