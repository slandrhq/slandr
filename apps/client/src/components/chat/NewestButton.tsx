import { useTranslation } from 'react-i18next'

/**
 * The way back to the newest message (0.9.13), over the bottom right of a list of messages: there while its
 * reader is more than a screen up or newer messages aren't loaded, with a count of what arrived meanwhile.
 * Its parent is the positioned box around the list. `composer` is the id of the message box under the list.
 * It stands over a hovered row's toolbar (z-10 too, earlier in the page), so a row under the pointer on its way here
 * can't put its tools in the way; tools that hold the keyboard go over it in turn (MessageTools).
 */
export function NewestButton({ count, composer, onClick }: { count: number; composer: string; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button type="button" title={t('Go to the newest message')} aria-label={count ? t('Go to the newest message, {{count}} new', { count }) : t('Go to the newest message')}
      onClick={(e) => {
        // Pressed from the keyboard: the button goes once you're there, so the message box takes the keyboard on.
        // The one beside this list: a stage has two chats in the page on a narrow window, one of them not shown.
        if (e.currentTarget.matches(':focus-visible')) (e.currentTarget.parentElement?.parentElement?.querySelector<HTMLElement>(`#${composer}`) ?? document.getElementById(composer))?.focus()
        onClick()
      }}
      className="animate-rise absolute bottom-3 right-4 z-10 flex h-11 w-11 items-center justify-center rounded-pill border border-edge bg-surface text-ink shadow-md hover:bg-hover md:right-[calc(2.25rem+max(var(--chat-margin,0px),var(--panel-w,0px)))]">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
      {count > 0 && (
        <span aria-hidden="true" className="absolute -right-1 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-bold leading-none text-on-accent">{count > 99 ? '99+' : count}</span>
      )}
    </button>
  )
}
