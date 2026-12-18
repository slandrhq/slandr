import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { encryptedHelp } from './NotShown'
import { api, ApiError } from '../../lib/api'
import { useDmStore } from '../../stores/dmStore'
import { Modal, dangerButton, secondaryButton } from '../ui/Modal'

/**
 * An encrypted conversation in this version (1.0.0), in its message box's place: encrypted messages aren't in this
 * version, so nothing can be sent or called here while the conversation is encrypted (the instance refuses it too,
 * ENCRYPTED_ONLY). It says so, and that the earlier messages stay stored. A conversation waiting to be encrypted, or not
 * encrypted, has its box as any other.
 *
 * Whoever may switch its encryption (either person in a DM, whoever started a group) can continue it without encryption
 * (POST /api/dms/:channelId/unencrypted): after a question, the instance switches it off, everyone in it sees a line
 * saying so, and the list says it's off (here at once; everyone else's apps hear `e2ee:conversation`), so the box comes
 * back. Nothing sealed is touched. A group's other members are told who can; nothing suggests leaving, which gives up
 * their copy of its encrypted messages.
 */
export function EncryptionControl({ channelId, name, group, mayFlip, starter }: {
  channelId: string
  /** Who it's with: "Mara", or the group's name */
  name: string
  group: boolean
  /** Whoever may switch its encryption: either person in a DM, the group's starter (anyone in it once the starter isn't) */
  mayFlip: boolean
  /** A group's starter, by name, for its other members (none when they've gone) */
  starter?: string
}) {
  const { t } = useTranslation()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/dms/${channelId}/unencrypted`)
    } catch (err) {
      // (someone else in it continued first: it's off, which is what was asked)
      if (!(err instanceof ApiError && err.body?.code === 'NOT_ENCRYPTED')) {
        setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
        setBusy(false)
        return
      }
    }
    // The list says off now, so the message box comes back (the announcement can come after this)
    await useDmStore.getState().load().catch(() => {})
    setBusy(false)
    setAsking(false)
  }
  return (
    <div role="note" aria-labelledby={`e2ee-notice-${channelId}`} data-encrypted-notice="" className="mx-2.5 mb-3 rounded-14 border border-line bg-surface px-4 py-3.5 roomy:mx-12">
      <p id={`e2ee-notice-${channelId}`} className="text-[15px] font-semibold">{t('This conversation is encrypted')}</p>
      <p className="mt-1 text-sm leading-normal text-ink-soft">
        <Trans t={t}>Encrypted messages aren’t in this version of Slandr, so it can’t open or send them here. They come back in a later version, and the messages sent here before stay stored until then. <a href={encryptedHelp()} target="_blank" rel="noreferrer" className="font-semibold text-accent">Learn more</a></Trans>
      </p>
      {mayFlip
        ? <button type="button" onClick={() => { setError(''); setAsking(true) }} className={`${secondaryButton} mt-3`}>{t('Continue without encryption…')}</button>
        : <p data-not-starter="" className="mt-2 text-sm leading-normal text-muted">{starter
          ? t('{{name}} started this group, so they can continue it without encryption.', { name: starter })
          : t('Whoever started this group can continue it without encryption.')}</p>}
      {asking && (
        <Modal title={t('Continue without encryption?')} onClose={() => !busy && setAsking(false)}>
          <p className="text-[15px] leading-relaxed text-ink-soft">{group
            ? t('New messages and files in {{name}} won’t be end-to-end encrypted and are stored readable by this instance, like any other DM; calls won’t be end-to-end encrypted either. The encrypted messages sent here before stay stored as they are, for a later version of Slandr to open. Everyone here sees a line saying you continued without encryption.', { name })
            : t('New messages and files with {{name}} won’t be end-to-end encrypted and are stored readable by this instance, like any other DM; calls won’t be end-to-end encrypted either. The encrypted messages sent here before stay stored as they are, for a later version of Slandr to open. {{name}} sees a line saying you continued without encryption.', { name })}</p>
          <p className="mt-3 text-[15px] leading-relaxed text-ink-soft">{t('This version of Slandr can’t turn encryption back on.')}</p>
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" onClick={() => setAsking(false)} disabled={busy} className={secondaryButton}>{t('Cancel')}</button>
            <button type="button" onClick={() => void go()} disabled={busy} className={dangerButton}>{t('Continue without encryption')}</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
