import { create } from 'zustand'
import { useAuthStore } from '../stores/authStore'

/**
 * Sensitive pictures (0.9.18): a message whose pictures are blurred until someone chooses Show. Show reveals it for
 * this visit, wherever it shows (in chat, a gallery's card and the viewer), and Hide puts the blur back; nothing is
 * kept after the app closes. "Always show sensitive pictures" (Appearance) turns the blur off for this person.
 */
interface Revealed { shown: Set<string>; show: (id: string) => void; hide: (id: string) => void }
export const useRevealed = create<Revealed>((set) => ({
  shown: new Set(),
  show: (id) => set((s) => ({ shown: new Set(s.shown).add(id) })),
  hide: (id) => set((s) => { const shown = new Set(s.shown); shown.delete(id); return { shown } }),
}))

/** Whether a message's pictures show blurred to you now, and whether you chose Show on it. */
export function useBlur(messageId: string | undefined, sensitive: boolean | undefined) {
  const always = useAuthStore((s) => !!s.user?.showSensitive)
  const shown = useRevealed((s) => !!messageId && s.shown.has(messageId))
  return { blurred: !!sensitive && !always && !shown, revealed: !!sensitive && !always && shown }
}
