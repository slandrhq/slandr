import { create } from 'zustand'

/**
 * Editing a message on a touch screen (0.10.2, board 18.50): its Cancel and Save sit where the reply box was, and the
 * reply box steps aside until the edit ends. The edit box says where it is editing (a channel, or a thread in it); the
 * composer there hides and gives the edit box a place to draw its buttons in.
 */
interface EditBarState {
  at: { channelId: string; parentId: string | null; owner: symbol } | null
  slot: HTMLElement | null
  take: (channelId: string, parentId: string | null, owner: symbol) => void
  leave: (owner: symbol) => void
  setSlot: (el: HTMLElement | null) => void
}
export const useEditBar = create<EditBarState>((set, get) => ({
  at: null,
  slot: null,
  take: (channelId, parentId, owner) => set({ at: { channelId, parentId, owner } }),
  leave: (owner) => { if (get().at?.owner === owner) set({ at: null }) },
  setSlot: (slot) => { if (get().slot !== slot) set({ slot }) },
}))

/**
 * Edit asked for from outside the message list (0.10.2, board 18.52): the post's ⋯ and the gallery's viewer ask for
 * a message's Edit opened at its pictures; the list that draws that message opens it, once. An ask nobody takes in
 * 15 seconds (the post didn't load) is forgotten.
 */
interface EditAskState {
  ask: { id: string; at: number } | null
  open: (id: string) => void
  take: (id: string) => boolean
}
export const useEditAsk = create<EditAskState>((set, get) => ({
  ask: null,
  open: (id) => set({ ask: { id, at: Date.now() } }),
  take: (id) => {
    const ask = get().ask
    if (!ask || ask.id !== id) return false
    set({ ask: null })
    return Date.now() - ask.at < 15_000
  },
}))
