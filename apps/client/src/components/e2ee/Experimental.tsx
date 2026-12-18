import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

// Encryption is marked experimental wherever it's offered, used or described:
// it hasn't been tested or reviewed enough for Slandr to promise what it's
// built to do. The mark comes off when that work is done (the hardening pass).

/** "Experimental", beside a heading or a label. */
export function ExperimentalTag({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return <span className={`inline-flex h-[22px] shrink-0 items-center rounded-pill bg-warn/15 px-2 text-[11px] font-bold uppercase tracking-[.06em] text-ink ${className}`}>{t('Experimental')}</span>
}

/** The plain statement, where someone decides to use it or to offer it. */
export function ExperimentalNote({ className = '', children }: { className?: string; children?: ReactNode }) {
  const { t } = useTranslation()
  return (
    <p role="note" className={`rounded-12 bg-warn/10 px-3.5 py-3 text-sm leading-relaxed text-ink ${className}`}>
      <strong>{t('Encryption is experimental.')}</strong>{' '}
      {children ?? t('It hasn’t been tested or reviewed enough to promise that nobody else can read what’s sent. Don’t rely on it for anything that would hurt you if it were read.')}
    </p>
  )
}
