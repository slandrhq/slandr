import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { unlessArrived } from '../../lib/leaveGuard'

// Accepts a full link (https://host/i/abcde-fghij) or just the code.
const CODE = /([a-z2-7]{5}-[a-z2-7]{5})/
// What a link looks like, on this instance
const exampleLink = () => `${window.location.origin}/i/abcde-fghij` // i18n-english: an invite link's shape, not words

export function JoinInviteDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const navigate = useNavigate()
  // Continue (0103-first-hour-2): the dialog stays until the invite's page is the one drawn (closing it first drew the
  // page it was opened on, at the invite's address, while the invite page's code arrived), then closes itself, from
  // wherever it was opened
  const location = useLocation()
  const [leaving, setLeaving] = useState<string | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => { if (leaving !== null && location.pathname !== leaving) close.current() }, [leaving, location.pathname])
  // (fix 1) If the step isn't taken (unsaved changes, and Keep editing), Continue is ready again, the link still in its box
  const watching = useRef<(() => void) | null>(null)
  useEffect(() => () => watching.current?.(), [])

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const code = value.trim().toLowerCase().match(CODE)?.[1]
    if (!code) return setError(t("That doesn't look like an invite link."))
    const from = location.pathname
    setLeaving(from)
    navigate(`/i/${code}`)
    watching.current = unlessArrived(() => window.location.pathname !== from, () => setLeaving(null))
  }

  return (
    <Modal title={t('Join with an invite')} onClose={onClose}>
      <form onSubmit={submit}>
        <label htmlFor="invite-link" className={labelClass}>{t('Invite link')}</label>
        <input id="invite-link" className={inputClass} placeholder={exampleLink()}
          value={value} onChange={(e) => { setValue(e.target.value); setError('') }} required />
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={leaving !== null}>{t('Continue')}</button>
        </div>
      </form>
    </Modal>
  )
}
