import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { Underneath, overlayLayer, useOverlay, useSteppedOut } from '../../lib/overlays'
import { menuArrows } from '../layout/useMenu'
import type { DrawerPull } from './useDrawerSwipe'

// A sheet and the drawer are overlays as a dialog is (lib/overlays): Escape closes the newest alone, Tab stays inside, the
// keyboard goes back where it was. And one at a time: while a sheet or dialog opened from inside one of them is up it steps
// out (`data-aside`, index.css), still mounted, and is back when that closes.

/**
 * A sheet that rises from the bottom of a phone screen (menus, the member
 * list, message actions). Tap outside or press Escape to close.
 * `flush`: the content runs to the sheet's edges and corners, under the handle (a profile's band).
 */
export function Sheet({ label, role = 'dialog', flush, onClose, children }: { label: string; role?: 'dialog' | 'menu'; flush?: boolean; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  const root = useRef<HTMLDivElement>(null)
  useOverlay(root, onClose)
  const [out, cover] = useSteppedOut(root)
  const panel = useRef<HTMLDivElement>(null)
  // Focus moves into the sheet (the sheet itself, so no item looks picked).
  useEffect(() => { panel.current?.focus({ preventScroll: true }) }, [])
  return createPortal(
    <div ref={root} data-sheet data-leave data-aside={out ? '' : undefined} aria-hidden={out || undefined} className="fixed inset-0 z-50">
      <button aria-label={t('Close')} tabIndex={-1} onClick={onClose} className="absolute inset-0 h-full w-full cursor-default bg-black/35 animate-scrim" />
      {/* A sheet that is a menu answers the arrow keys as a menu does (K06), for a narrow window with a keyboard */}
      <div ref={panel} role={role} aria-label={label} aria-modal={role === 'dialog' ? true : undefined} tabIndex={-1} onKeyDown={role === 'menu' ? menuArrows : undefined}
        className={`absolute outline-none inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto overscroll-contain rounded-t-22 bg-surface pb-[max(16px,env(safe-area-inset-bottom))] shadow-lift-2 animate-sheet ${flush ? '' : 'px-2 pt-2'}`}>
        <div aria-hidden="true" className={flush ? 'pointer-events-none absolute left-1/2 top-2 z-10 h-1 w-10 -translate-x-1/2 rounded-full bg-white/70' : 'mx-auto mb-2 h-1 w-10 rounded-full bg-track'} />
        <Underneath.Provider value={cover}>{children}</Underneath.Provider>
      </div>
    </div>,
    overlayLayer(),
  )
}

/**
 * A panel that slides in from the left (the channel list on a phone).
 * `pull`: a drag can bring it out and take it away (components/ui/useDrawerSwipe.ts).
 */
export function Drawer({ label, onClose, pull, children }: { label: string; onClose: () => void; pull?: DrawerPull; children: ReactNode }) {
  const { t } = useTranslation()
  const root = useRef<HTMLDivElement>(null)
  useOverlay(root, onClose)
  const [out, cover] = useSteppedOut(root)
  const panel = useRef<HTMLDivElement>(null)
  // Brought out by a drag: it came under the finger, so it has no way in to play (index.css), now or once it is open
  const [pulled] = useState(() => !!pull?.pulling)
  const pulling = !!pull?.pulling
  // Focus moves into the drawer (the drawer itself), as into a sheet; left on the button behind the scrim it would be nowhere (K09).
  // Under a finger, once it has ended open
  useEffect(() => { if (!pulling) panel.current?.focus({ preventScroll: true }) }, [pulling])
  // Before it is first drawn, so a drawer under a finger is where the finger is from its first frame
  const attach = pull?.attach
  useLayoutEffect(() => {
    attach?.(root.current)
    return () => attach?.(null)
  }, [attach])
  return createPortal(
    <div ref={root} data-sheet data-drawer data-leave data-pulled={pulled ? '' : undefined} data-aside={out ? '' : undefined} aria-hidden={out || undefined} className="fixed inset-0 z-50">
      <button aria-label={t('Close')} tabIndex={-1} onClick={onClose} className="absolute inset-0 h-full w-full cursor-default bg-black/35 animate-scrim" />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
        className="absolute inset-y-0 left-0 flex w-[86%] max-w-[340px] flex-col bg-sidebar shadow-lift-2 outline-none animate-drawer">
        <Underneath.Provider value={cover}>{children}</Underneath.Provider>
      </div>
    </div>,
    overlayLayer(),
  )
}
