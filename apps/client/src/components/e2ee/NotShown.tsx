import { Trans, useTranslation } from 'react-i18next'

/** Where the app sends someone who asks why an encrypted message isn't shown (a function: check-docs reads an exported
 * constant only in its own file) */
export const encryptedHelp = () => 'https://docs.slandr.dev/using-slandr/encrypted-messages'

const LOCK = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>

/**
 * An encrypted message, file or poll in this version (1.0.0): encrypted messages aren't in it, so nothing sealed is
 * opened, and each shows as this placeholder, with a link to the help page. What's stored stays as it was.
 */
export function SealedPlaceholder({ kind = 'message' }: { kind?: 'message' | 'file' | 'poll' }) {
  const { t } = useTranslation()
  const what = kind === 'file' ? t('Encrypted file.') : kind === 'poll' ? t('Encrypted poll.') : t('Encrypted.')
  return (
    <div data-sealed-placeholder={kind} className="flex min-w-0 items-center gap-2 rounded-[18px] border border-dashed border-edge px-4 py-3 text-sm text-muted">
      {LOCK}
      <span>{what} <Trans t={t}>This version of Slandr can’t open it. <a href={encryptedHelp()} target="_blank" rel="noreferrer" className="font-semibold underline">Why?</a></Trans></span>
    </div>
  )
}

/** An encrypted message an earlier version couldn't show (0.9.18: a newer format, or one that didn't arrive intact): the same placeholder here */
export function NotShown(_props: { why: 'newer' | 'broken' }) {
  return <SealedPlaceholder />
}
