import { useTranslation } from 'react-i18next'
/** The BOT tag (0.8.0) beside a bot's name, wherever people's names show. */
export function BotTag({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={`inline-flex h-[18px] shrink-0 items-center rounded bg-accent px-1.5 align-middle text-[10px] font-bold uppercase tracking-[.08em] leading-none text-on-accent ${className}`} title={t('A bot: a program, run by the account that made it')}>
      {t('Bot')}
    </span>
  )
}
