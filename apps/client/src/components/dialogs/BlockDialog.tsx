import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../lib/api'
import { useFriendStore } from '../../stores/friendStore'
import { Modal, dangerButton, secondaryButton } from '../ui/Modal'

/** Block someone (2.10): what it does, then Block. They aren't told. */
export function BlockDialog({ userId, name, serverName, onClose, onBlocked }: {
  userId: string
  name: string
  // Where you met them, for "doesn't remove them from Workshop"
  serverName?: string
  onClose: () => void
  onBlocked?: () => void
}) {
  const { t } = useTranslation()
  const block = useFriendStore((s) => s.block)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const confirm = async () => {
    setBusy(true)
    try {
      await block(userId)
      onBlocked?.()
      onClose()
    } catch (err) {
      setBusy(false)
      // Refused with no link left (0.9.18): the same answer as for an account that doesn't exist
      setError(err instanceof ApiError && err.status === 404 ? t('You no longer share anything with {{name}}, so there’s nothing to block.', { name }) : err instanceof ApiError ? err.message : t('Could not block them.'))
    }
  }
  return (
    <Modal title={t('Block {{name}}?', { name })} onClose={onClose} width={500}>
      <ul className="list-disc space-y-1 pl-5 text-[15px] leading-relaxed text-ink-soft">
        <li>{t('They can’t message you, send you a friend request or add you to a group.')}</li>
        <li>{t('If you’re friends, that ends. Your old messages stay.')}</li>
        <li>{t('Their messages in servers and groups you share are collapsed for you. You can still show one.')}</li>
        <li>{t('They aren’t told. You can unblock them from Friends or Privacy settings.')}</li>
      </ul>
      <p className="mt-3.5 text-[13px] leading-normal text-muted">
        {serverName
          ? t('Blocking hides them from you; it doesn’t remove them from {{server}}. If something needs a moderator, tell one.', { server: serverName })
          : t('Blocking hides them from you; it doesn’t remove them from your servers. If something needs a moderator, tell one.')}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={dangerButton} disabled={busy} onClick={() => void confirm()}>{busy ? t('Blocking…') : t('Block')}</button>
      </div>
    </Modal>
  )
}
