import { Trans, useTranslation } from 'react-i18next'
import { desktop } from '../../lib/desktop'
import { useE2eeStore } from '../../stores/e2eeStore'
import { encryptedHelp } from './NotShown'

/**
 * Security → Encrypted messages, in this version (1.0.0): a note, shown only to someone with something to keep: a recovery
 * key (the instance keeps the account's backup), or keys an earlier version kept in this browser. Encrypted messages
 * aren't in this version; the note says what to keep for the version that brings them back, and when this browser keeps
 * the only copy of a recovery key that was never saved (it can't be shown here: nothing sealed is opened in this version).
 */
export function EncryptionSection() {
  const { t } = useTranslation()
  const hasBackup = useE2eeStore((s) => !!s.held?.hasBackup)
  const here = useE2eeStore((s) => s.here)
  if (!hasBackup && !here.device) return null
  return (
    <section aria-labelledby="sec-e2ee" className="mb-9" data-encryption-note="">
      <h2 id="sec-e2ee" className="mb-1 font-display text-[22px] font-semibold">{t('Encrypted messages')}</h2>
      <p className="text-sm leading-normal text-muted">
        {hasBackup
          ? t('Encrypted messages aren’t in this version of Slandr. Keep your recovery key: it opens your earlier encrypted messages when they come back.')
          : t('Encrypted messages aren’t in this version of Slandr. This browser keeps the keys to your earlier encrypted messages for when they come back.')}
        {' '}<Trans t={t}><a href={encryptedHelp()} target="_blank" rel="noreferrer" className="font-semibold text-accent">What happens to them</a></Trans>
      </p>
      {here.recovery && (
        <p role="note" className="mt-3 rounded-12 bg-warn/10 px-3.5 py-3 text-sm leading-relaxed text-ink">
          {/* (fix round 1, N10: the desktop app's words in the desktop app, a browser's in a browser) */}
          {desktop
            ? t('This app keeps the only copy of a recovery key that was never saved. Don’t remove this instance from the desktop app: a later version shows the key here, to save.')
            : t('This browser keeps the only copy of a recovery key that was never saved. Don’t clear this browser’s data: a later version shows the key here, to save.')}
        </p>
      )}
    </section>
  )
}
