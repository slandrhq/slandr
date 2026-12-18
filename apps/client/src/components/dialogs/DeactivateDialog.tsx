import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { Checkbox } from '../ui/Checkbox'
import { Modal, dangerButton, labelClass, secondaryButton } from '../ui/Modal'
import { Textarea } from '../ui/Textarea'

/**
 * Deactivate someone's account from Instance admin (6.1): from the Users page, or (0.9.18, part four) from a flagged
 * account in Reports. For abuse: their email address and sign-in accounts can't make a new account here, and a new
 * account on one of their devices is flagged to the Admins, until the account is restored.
 */
export function DeactivateDialog({ account, abuseFirst = false, onDone, onClose }: { account: { id: string; name: string }; abuseFirst?: boolean; onDone: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [abuse, setAbuse] = useState(abuseFirst)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Once the request is on its way the question stays until it is answered (0.9.18, 5d); with no answer after 30
  // seconds it can be closed again, saying the change may still be made
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) { setSlow(false); return }
    const timer = setTimeout(() => setSlow(true), 30_000)
    return () => clearTimeout(timer)
  }, [busy])
  const close = () => { if (!busy || slow) onClose() }
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/instance/users/${account.id}/deactivate`, { forAbuse: abuse, ...(abuse && reason.trim() && { reason: reason.trim() }) })
      onDone()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  return (
    <Modal title={t("Deactivate {{name}}'s account?", { name: account.name })} onClose={close}>
      <p className="text-[15px] text-muted">{t("They're signed out everywhere and hidden from member lists; their messages stay, marked Deactivated. Only an Admin can bring the account back (Restore account). This is recorded in the Audit log.")}</p>
      <div className="mt-4">
        <Checkbox id="deactivate-abuse" checked={abuse} onChange={setAbuse}
          hint={t('Their email address and sign-in accounts can’t make a new account here, and a new account on one of their devices is flagged to the Admins. Restoring the account lifts it.')}>
          <span className="font-semibold">{t('For abuse: keep them from signing up again')}</span>
        </Checkbox>
      </div>
      {abuse && (
        <>
          <label htmlFor="deactivate-reason" className={`${labelClass} mt-4`}>{t('Reason (optional, for the Admins)')}</label>
          <Textarea id="deactivate-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {busy && slow && <p role="status" className="mt-3 text-sm text-muted">{t('No answer yet. You can close this, but the change may still be made: the list shows it once it is.')}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} disabled={busy && !slow} onClick={close}>{busy && slow ? t('Close') : t('Cancel')}</button>
        <button className={dangerButton} disabled={busy} onClick={() => void go()}>{t('Deactivate')}</button>
      </div>
    </Modal>
  )
}
