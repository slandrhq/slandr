import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
/**
 * The Demo tag (0.9.19) beside a demo server's name: its header, a phone's top bar and channel drawer, the server list,
 * its page and its cards. An instance admin marks a server so (Instance admin → Servers); its conversations are written
 * to show what Slandr does. Drawn apart from the Bot tag (which is solid accent): the accent's soft shade with a thin
 * accent line. The words a screen reader hears are its text, "Demo", after the name.
 */
export const DEMO_SERVER_TITLE = tk('A demo server: its conversations are written to show what Slandr does')

export function DemoTag({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={`inline-flex h-5 shrink-0 items-center rounded-[5px] border border-accent bg-accent-soft px-[7px] align-middle font-sans text-[10.5px] font-bold uppercase not-italic leading-none tracking-[.08em] text-accent-ink ${className}`}
      title={t(DEMO_SERVER_TITLE)}>
      {t('Demo')}
    </span>
  )
}

/** Whether a server is a demo server: marked by an instance admin. */
export const isDemoServer = (s: { demoAt?: string | null } | null | undefined) => !!s?.demoAt
