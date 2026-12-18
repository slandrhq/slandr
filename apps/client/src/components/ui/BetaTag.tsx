import { useTranslation } from 'react-i18next'

/**
 * The Beta tag (0.9.20) beside a language that was translated by machine and hasn't yet been read by someone fluent
 * (shared's LANGUAGES, status 'beta'): in Account settings → Language and on Instance admin → Front page. Drawn as the
 * Demo tag is, in the muted ink, so it reads as a note and not as a warning.
 */
export function BetaTag({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={`inline-flex h-5 shrink-0 items-center rounded-[5px] border border-edge bg-panel px-[7px] align-middle font-sans text-[10.5px] font-bold uppercase not-italic leading-none tracking-[.08em] text-ink-soft ${className}`}>
      {t('Beta')}
    </span>
  )
}
