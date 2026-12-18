import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { ApiError } from '../../lib/api'

/**
 * "Gave Founder to 12 people." with Undo (0.9.19, part nine, boards 19.42-6 and 19.43-4), from OwnThemeToast's pattern:
 * a badge given or taken acts at once, nothing asked first, and for a few seconds over the page's foot the toast
 * offers to put it back. Undo of a give takes it away again; of a take, gives it back as it was (when and by whom).
 */
interface Toast { text: string; undo: (() => Promise<unknown>) | null; at: number }
export const useUndoToast = create<{ toast: Toast | null }>(() => ({ toast: null }))
/** `undo`: what puts it back (none: a toast that only says, as when Undo itself failed) */
export const showUndo = (text: string, undo: (() => Promise<unknown>) | null = null) => useUndoToast.setState({ toast: { text, undo, at: Date.now() } })

export function UndoToast() {
  const { t } = useTranslation()
  const toast = useUndoToast((s) => s.toast)
  // It waits while it's pointed at or has the keyboard, and goes 6 s after it's left
  const [heldAt, setHeldAt] = useState<number | null>(null)
  const held = !!toast && heldAt === toast.at
  useEffect(() => {
    if (!toast || held) return
    const timer = setTimeout(() => useUndoToast.setState((s) => (s.toast?.at === toast.at ? { toast: null } : s)), 6000)
    return () => clearTimeout(timer)
  }, [toast, held])
  if (!toast) return null
  const undo = toast.undo
  return (
    <div role="status" className="pointer-events-none fixed inset-x-4 bottom-24 z-[60] flex justify-center md:inset-x-0 md:bottom-16"
      onMouseOver={() => setHeldAt(toast.at)} onMouseOut={() => setHeldAt(null)} onFocus={() => setHeldAt(toast.at)} onBlur={() => setHeldAt(null)}>
      <div className={`pointer-events-auto flex min-h-[48px] max-w-full items-center gap-3 rounded-14 bg-ink py-1.5 pl-4 text-sm text-paper shadow-lift-1 animate-toast ${undo ? 'pr-1.5' : 'pr-4'}`}>
        <span className="min-w-0">{toast.text}</span>
        {undo && (
          <button onClick={() => { useUndoToast.setState({ toast: null }); undo().catch((err) => showUndo(err instanceof ApiError && err.message ? err.message : t('That didn’t work. Try again.'))) }}
            className="h-11 shrink-0 rounded-pill bg-paper px-4 text-sm font-bold text-ink hover:opacity-90 md:h-9">{t('Undo')}</button>
        )}
      </div>
    </div>
  )
}
