import { useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../lib/api'
import { Modal, dangerButton, primaryButton } from './Modal'

// The app's red button (ui/Modal), on one line, and with 16 px sides in a window under 331 px as Cancel has
const redButton = `${dangerButton} whitespace-nowrap max-[330px]:px-4`
// Cancel, written out too (secondaryButton's own classes): in a window under 331 px Cancel and a long action share the row with 16 px sides
const cancelButton = 'inline-flex h-11 items-center justify-center rounded-pill border border-edge px-5 text-[15px] font-semibold text-ink hover:bg-hover max-[330px]:px-4'

/**
 * A question before something that acts for other people or can't be taken
 * back: what will happen, Cancel, and the action (red with `danger`). The
 * dialog opens with the focus on Close, so Enter never answers yes by itself.
 * `run` does it; the dialog closes when that worked and says so when it didn't.
 * `cancel` names the other button when "Cancel" would be unclear ("Keep editing").
 */
export function ConfirmDialog({ title, body, action, cancel, danger, run, onClose }: { title: string; body: ReactNode; action: string; cancel?: string; danger?: boolean; run: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useTranslation()
  const bodyId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await run()
      onClose()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  return (
    <Modal title={title} onClose={onClose} describedBy={bodyId}>
      <p id={bodyId} className="text-[15px] leading-relaxed text-ink-soft">{body}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onClose} className={cancelButton}>{cancel ?? t('Cancel')}</button>
        <button type="button" disabled={busy} onClick={() => void go()} className={danger ? redButton : `${primaryButton} whitespace-nowrap`}>{action}</button>
      </div>
    </Modal>
  )
}
