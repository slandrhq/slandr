import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { setOwnTheme } from '../../lib/serverThemes'

/**
 * "Pixel Pit now shows in your Light." with Undo (0.9.18, part ten, board 18.76): after Use my theme here is turned on
 * in a server's menu, for a few seconds over the page's foot. Undo turns it off again, the server's theme back.
 */
export const useOwnThemeToast = create<{ toast: { serverId: string; text: string; undo: boolean; at: number } | null }>(() => ({ toast: null }))
/** `undo`: offer Undo (false for a save that failed, which says so) */
export const showOwnThemeToast = (serverId: string, text: string, undo = true) => useOwnThemeToast.setState({ toast: { serverId, text, undo, at: Date.now() } })

export function OwnThemeToast() {
  const { t } = useTranslation()
  const toast = useOwnThemeToast((s) => s.toast)
  // It waits while it's pointed at or has the keyboard, and goes 6 s after it's left
  const [heldAt, setHeldAt] = useState<number | null>(null)
  const held = !!toast && heldAt === toast.at
  useEffect(() => {
    if (!toast || held) return
    const timer = setTimeout(() => useOwnThemeToast.setState((s) => (s.toast?.at === toast.at ? { toast: null } : s)), 6000)
    return () => clearTimeout(timer)
  }, [toast, held])
  if (!toast) return null
  return (
    <div role="status" className="pointer-events-none fixed inset-x-4 bottom-24 z-40 flex justify-center md:inset-x-0 md:bottom-28"
      onMouseOver={() => setHeldAt(toast.at)} onMouseOut={() => setHeldAt(null)} onFocus={() => setHeldAt(toast.at)} onBlur={() => setHeldAt(null)}>
      <div className={`pointer-events-auto flex min-h-[48px] max-w-full items-center gap-3 rounded-14 bg-ink py-1.5 pl-4 text-sm text-paper shadow-lift-1 animate-toast ${toast.undo ? 'pr-1.5' : 'pr-4'}`}>
        <span className="min-w-0">{toast.text}</span>
        {toast.undo && (
          <button onClick={() => { useOwnThemeToast.setState({ toast: null }); void setOwnTheme(toast.serverId, false).catch(() => showOwnThemeToast(toast.serverId, t('That didn’t save. Try again.'), false)) }}
            className="h-9 shrink-0 rounded-pill bg-paper px-4 text-sm font-bold text-ink hover:opacity-90">{t('Undo')}</button>
        )}
      </div>
    </div>
  )
}
