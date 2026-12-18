import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { Modal, secondaryButton } from '../ui/Modal'

/**
 * Renaming a group (2.8), for whoever manages it: from the pencil beside its name in the conversation's header, and from
 * Rename… in its menu on a list of conversations (0.9.18). Empty shows everyone's names instead.
 */
export function RenameGroupDialog({ channelId, name, onClose }: { channelId: string; name: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [value, setValue] = useState(name)
  const [error, setError] = useState('')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await api.patch(`/api/dms/${channelId}`, { name: value.trim() })
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not rename it.'))
    }
  }
  return (
    <Modal title={t('Rename the group')} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        <label htmlFor="group-rename" className="mb-1.5 block text-[13px] font-semibold text-muted">{t('Name')}</label>
        <input id="group-rename" maxLength={100} value={value} onChange={(e) => setValue(e.target.value)} placeholder={t('Leave empty to show everyone’s names')}
          className="h-12 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] outline-none focus:border-accent" />
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className="inline-flex h-11 items-center rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent hover:bg-accent-dark">{t('Save')}</button>
        </div>
      </form>
    </Modal>
  )
}
