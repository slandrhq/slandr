import { create } from 'zustand'

/** Whether "Set a status" (0.7.7) is open: menus close as it opens, so it lives here. */
export const useStatusDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}))
