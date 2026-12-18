import { reasonInSentence, type SettingLock } from '@slandr/shared'
import { useTranslation } from 'react-i18next'

export const LockIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
)

/** "Locked by an instance Admin" beside a control a lock holds (0.9.0). */
export function LockedNote({ lock, className = '' }: { lock: SettingLock | undefined; className?: string }) {
  const { t } = useTranslation()
  if (!lock) return null
  return (
    <p role="note" className={`flex items-start gap-1.5 text-[13px] text-muted ${className}`}>
      <span className="mt-0.5 shrink-0"><LockIcon /></span>
      {/* (the shared package's lockedBy() says it in English for its other callers; here each way is a whole sentence) */}
      <span>{reasonInSentence(lock.reason) ? t('Locked by an instance Admin: {{reason}}.', { reason: reasonInSentence(lock.reason) }) : t('Locked by an instance Admin.')}</span>
    </p>
  )
}
