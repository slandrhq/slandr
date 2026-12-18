import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { desktop } from '../../lib/desktop'
import { offeredDevices, shareRoute } from '../../lib/capture'
import { heldDevices, refreshDevices, useMediaDevices } from '../../lib/mediaDevices'
import { callDevices, useVoiceStore } from '../../stores/voiceStore'
import { ScreenIcon } from './icons'

/** A capture device (0.10.2): a card with a picture and a cable going in. */
export const CaptureIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="6" y="6" width="15" height="12" rx="2" /><path d="M10.5 9.5v5l4-2.5z" /><path d="M2 12h4M3 10v4" />
  </svg>
)

/**
 * How Share offers a capture device here (0.10.2; lib/capture's shareRoute): the desktop app's own picker with its
 * Devices row, the small menu (a browser, Wayland's portal, an older app, while any camera is listed), or the picker
 * alone. The devices are listed again as the call's microphone and camera are allowed: their names come with that.
 */
export function useShareRoute() {
  const status = useVoiceStore((s) => s.connection?.status)
  // Listed only while there's a call (the bar is mounted on every page)
  const devices = useMediaDevices(!!status)
  const camera = useVoiceStore((s) => s.camera)
  useEffect(() => { if (status === 'connected') void refreshDevices() }, [status, camera])
  return shareRoute({ hasDevicesBridge: !!desktop?.share.devices, videoInputs: devices.filter((d) => d.kind === 'videoinput').length })
}

/**
 * Share in the desktop app with its own picker: the page's cameras offered to its Devices row from the click itself
 * (never awaited: the picker is asked for straight after), then the picker as before.
 */
export function shareWithDevices() {
  const s = useVoiceStore.getState()
  const offer = desktop?.share.devices?.offer
  if (offer && !s.sharing && s.connection?.status === 'connected') {
    const list = offeredDevices(heldDevices(), callDevices()?.camera ?? '')
    if (list.length) try { offer(list) } catch { /* an app that can't take it: the picker without the row */ }
  }
  void s.toggleSharing()
}

/**
 * On Share's menu, as it's drawn: its first item takes the keyboard, opened from the keyboard as from a press. A second
 * guard beside useMenu's own focus (an effect): that once left the keyboard on Share when Enter opened the menu in a call
 * with a camera on, seen once in browser-capture-dialog while this was built and not reproduced at the read (4 of 4
 * without this). It runs as the menu is attached; when useMenu's focus lands first, it changes nothing.
 */
export const firstItem = (el: HTMLElement | null) => { el?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }) }

const item = 'flex h-12 w-full items-center gap-3 rounded-10 px-2.5 text-left text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none'

/** Share's menu where the picker isn't the app's own (0.10.2): a screen or window, or a capture device. */
export function ShareMenuItems({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  return (
    <>
      <button type="button" role="menuitem" className={item} onClick={() => { onDone(); void useVoiceStore.getState().toggleSharing() }}>
        <span className="flex shrink-0 text-ink-soft"><ScreenIcon size={20} /></span>
        <span className="whitespace-nowrap text-[15px] font-medium">{t('Screen or window')}</span>
      </button>
      <button type="button" role="menuitem" className={item} onClick={() => { onDone(); useVoiceStore.getState().askCapture() }}>
        <span className="flex shrink-0 text-ink-soft"><CaptureIcon size={20} /></span>
        <span className="whitespace-nowrap text-[15px] font-medium">{t('Capture device')}</span>
      </button>
    </>
  )
}
