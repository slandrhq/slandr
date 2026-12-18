import { create } from 'zustand'
import type { InstanceInfo } from '@slandr/shared'
import { api } from '../lib/api'

interface InstanceState {
  info: InstanceInfo | null
  failed: boolean
  load: () => Promise<void>
  // Catch up in the background; a failure keeps what's shown
  refresh: () => Promise<void>
  set: (info: InstanceInfo) => void
  // Open forgot-password requests; only the Creator and Admins are told.
  resetRequests: number
  setResetRequests: (n: number) => void
}

/** The instance's public info: name, whether it's set up, open registration. */
export const useInstanceStore = create<InstanceState>((set) => ({
  info: null,
  failed: false,

  load: async () => {
    try {
      const { instance } = await api.get<{ instance: InstanceInfo }>('/api/instance')
      set({ info: instance, failed: false })
    } catch {
      set({ failed: true })
    }
  },

  refresh: async () => {
    const { instance } = await api.get<{ instance: InstanceInfo }>('/api/instance')
    set({ info: instance })
  },

  set: (info) => set({ info }),

  resetRequests: 0,
  setResetRequests: (resetRequests) => set({ resetRequests }),
}))
