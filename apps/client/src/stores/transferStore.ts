import { create } from 'zustand'
import { api } from '../lib/api'
import type { Transfer } from '../lib/types'

interface TransferState {
  // Requests waiting for your answer
  incoming: Transfer[]
  // Answers to requests you made, shown until dismissed
  outcomes: Transfer[]
  loadIncoming: () => Promise<void>
  // A transfer:updated event about a request you're part of
  apply: (transfer: Transfer, me: string) => void
  dismiss: (id: string) => void
  reset: () => void
}

export const useTransferStore = create<TransferState>((set) => ({
  incoming: [],
  outcomes: [],

  loadIncoming: async () => {
    const { transfers } = await api.get<{ transfers: Transfer[] }>('/api/users/me/transfers')
    set({ incoming: transfers })
  },

  apply: (transfer, me) =>
    set((s) => {
      const incoming = s.incoming.filter((t) => t.id !== transfer.id)
      if (transfer.to.id === me && transfer.status === 'pending') incoming.push(transfer)
      // The person who asked hears how it ended (not about their own cancel).
      const told = transfer.from.id === me && (transfer.status === 'accepted' || transfer.status === 'declined')
      return { incoming, outcomes: told ? [...s.outcomes.filter((t) => t.id !== transfer.id), transfer] : s.outcomes }
    }),

  dismiss: (id) => set((s) => ({ outcomes: s.outcomes.filter((t) => t.id !== id) })),
  reset: () => set({ incoming: [], outcomes: [] }),
}))
