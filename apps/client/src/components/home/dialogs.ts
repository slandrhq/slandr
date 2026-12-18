import { create } from 'zustand'

/** The dialogs Home's cards open (Home.tsx draws them): a card asks, Home shows. */
// 'ask': Ask to host a server (0.9.20)
export type HomeDialog = 'create' | 'join' | 'message' | 'add' | 'friend' | 'communities' | 'ask' | null
export const useHomeDialog = create<{ dialog: HomeDialog; open: (dialog: HomeDialog) => void }>((set) => ({
  dialog: null,
  open: (dialog) => set({ dialog }),
}))
