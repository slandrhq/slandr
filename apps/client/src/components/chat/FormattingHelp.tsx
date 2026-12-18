import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { useMenu } from '../layout/useMenu'
import { useKeptInside } from '../../lib/keepInside'

// What to type, and what it looks like (3.15). The look's word is a phrase (0.9.20), drawn with t().
const CHEATS: { type: string; word: string; get: (word: string) => JSX.Element }[] = [
  { type: '**bold**', word: tk('bold'), get: (w) => <strong className="font-bold">{w}</strong> },
  { type: '*italic*', word: tk('italic'), get: (w) => <em>{w}</em> },
  { type: '~~strike~~', word: tk('strike'), get: (w) => <s>{w}</s> },
  { type: '`code`', word: tk('code'), get: (w) => <code className="rounded bg-hover px-1 py-px font-mono text-[13px]">{w}</code> },
  { type: '```block```', word: tk('code block'), get: (w) => <code className="rounded-md bg-hover px-2 py-0.5 font-mono text-[13px]">{w}</code> },
  { type: '> quote', word: tk('quote'), get: (w) => <span className="border-l-[3px] border-edge pl-2 text-ink-soft">{w}</span> },
  { type: '- item   1. item', word: tk('• lists'), get: (w) => <span>{w}</span> },
  { type: '||spoiler||', word: tk('spoiler'), get: (w) => <span className="rounded bg-ink-soft px-1.5 text-transparent">{w}</span> },
]

/** The composer's "Aa": a card of the formatting you can type, kept inside the message box's width like the pickers. */
export function FormattingHelp({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const popup = useKeptInside<HTMLDivElement>(open, () => ref.current?.closest('form'))
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={t('Formatting help')} aria-expanded={open} title={t('Formatting')} disabled={disabled} onClick={() => setOpen(!open)}
        className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-9 disabled:opacity-50 ${open ? 'bg-selected text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 18l5-12 5 12M4.9 13.5h6.2" /><circle cx="18" cy="14.5" r="3.5" /><path d="M21.5 11v7" /></svg>
      </button>
      {open && (
        <div ref={popup} data-leave className="absolute bottom-[calc(100%+8px)] left-0 z-30">
        <div role="dialog" aria-label={t('Formatting')} className="w-[360px] rounded-2xl border border-edge bg-surface p-4 pb-3 shadow-lift-1 animate-from-bottom">
          <div className="mb-2.5 flex items-baseline">
            <span className="flex-1 text-[15px] font-semibold">{t('Formatting')}</span>
            <span className="text-xs text-muted">{t('Type it; it shows once sent')}</span>
          </div>
          <dl className="grid grid-cols-2 gap-x-3 text-sm">
            {CHEATS.map((c) => (
              <div key={c.type} className="contents">
                <dt className="flex h-8 items-center font-mono text-[13px] text-ink-soft">{c.type}</dt>
                <dd className="flex h-8 items-center">{c.get(t(c.word))}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2.5 border-t border-line pt-2.5 text-xs text-muted">{t('Shift + Enter starts a new line. Links become links.')}</p>
        </div>
        </div>
      )}
    </div>
  )
}
