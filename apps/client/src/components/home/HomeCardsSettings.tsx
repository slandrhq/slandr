import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD, DASHBOARD_WORD } from '@slandr/shared'
import { inBackground } from '../../lib/api'
import { useHomeCardsStore, useModQueueStore } from '../../stores/homeStore'
import { sectionHeading, sectionLead } from '../layout/SettingsPage'
import { Switch } from '../ui/Switch'
import { cardTitle, packColumns, savedOrder, type HomeCard } from './registry'
import { useHomeOrder } from './order'
import './cards'

const arrow = (d: string) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
const move = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-10 border border-edge text-ink hover:bg-hover disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent md:h-9 md:w-9'

/**
 * Appearance → Home's cards (0.9.14, boards 16.7 and 16.10): each card that is ever for you, in your order, with
 * when it shows, Move up and Move down, and a switch (a card you pushed away is off here); "Put them back as they
 * were"; and beside it on a computer, where they land three columns wide: every card that's on, as if each had
 * something to show, laid out as Home lays out the ones that show (packColumns: the first cards head the columns, the rest
 * where the page stays shortest), each at a typical height (a card that always shows, 64 px; one with news, 48). Kept
 * on the account. Home's foot links here (#home-cards).
 */
export function HomeCardsSettings() {
  const { t } = useTranslation()
  const { prefs, order, hidden, forMe } = useHomeOrder()
  const loaded = useHomeCardsStore((s) => s.loaded)
  const save = useHomeCardsStore((s) => s.save)
  const [said, setSaid] = useState('')
  const [error, setError] = useState('')
  const section = useRef<HTMLElement>(null)
  const location = useLocation()
  useEffect(() => {
    if (!useHomeCardsStore.getState().loaded) inBackground(useHomeCardsStore.getState().load())
    inBackground(useModQueueStore.getState().load())
  }, [])
  // Home's Customize: straight to this section
  useEffect(() => { if (location.hash === '#home-cards' && loaded) section.current?.scrollIntoView({ block: 'start' }) }, [location.hash, loaded])

  const yours = order.filter(forMe)
  const write = async (next: { order: string[]; hidden: string[] }, words: string) => {
    setError('')
    if (await save(next)) setSaid(words)
    else setError(t('That didn’t save. Try again.'))
  }
  // A card moves past the next card that's for you; cards that aren't keep their ranks around it
  const shift = (card: HomeCard, by: -1 | 1) => {
    const i = yours.indexOf(card), other = yours[i + by]
    if (!other) return
    const next = [...order]
    next[order.indexOf(card)] = other
    next[order.indexOf(other)] = card
    const at = yours.indexOf(card) + by + 1
    const said = { card: cardTitle(card), position: at, total: yours.length }
    void write({ order: savedOrder(prefs, next), hidden: [...hidden] }, by < 0 ? t('{{card}} moved up, {{position}} of {{total}}.', said) : t('{{card}} moved down, {{position}} of {{total}}.', said))
  }
  const flip = (card: HomeCard, on: boolean) => {
    const next = new Set(hidden)
    if (on) next.delete(card.id); else next.add(card.id)
    void write({ order: prefs?.order ?? [], hidden: [...next] }, on ? t('{{card}} shows on your {{page}}.', { card: cardTitle(card), page: t(DASHBOARD_WORD) }) : t('{{card}} is off.', { card: cardTitle(card) }))
  }
  const map = packColumns(yours.filter((c) => !hidden.has(c.id)), 3, (c) => (c.shows === 'always' ? 64 : 48), 10)

  return (
    <section ref={section} id="home-cards" aria-labelledby="home-cards-title" className="mt-12 scroll-mt-6 border-t border-line pt-7">
      <div className="flex flex-col gap-10 xl:flex-row xl:items-start">
        <div className="min-w-0 xl:w-[560px] xl:shrink-0">
          <h2 id="home-cards-title" className={sectionHeading}>{t("{{page}}'s cards", { page: t(DASHBOARD) })}</h2>
          <p className={`mt-1 mb-3 ${sectionLead}`}>{t('Which cards the {{page}} shows and in what order. A card you pushed away is switched off here. Kept on your account, so every device shows the same.', { page: t(DASHBOARD_WORD) })}</p>
          {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
          <ul aria-labelledby="home-cards-title">
            {yours.map((card, i) => (
              <li key={card.id} className="flex min-h-[64px] items-center gap-2 border-t border-line py-2 md:gap-3">
                <span className="min-w-0 flex-1">
                  <span id={`home-card-${card.id}`} className="block truncate text-[15px] font-semibold">{cardTitle(card)}</span>
                  <span className="block text-[13px] leading-snug text-muted">{t(card.when)}</span>
                </span>
                <button onClick={() => shift(card, -1)} disabled={i === 0} aria-label={t('Move {{card}} up', { card: cardTitle(card) })} className={move}>{arrow('M6 15l6-6 6 6')}</button>
                <button onClick={() => shift(card, 1)} disabled={i === yours.length - 1} aria-label={t('Move {{card}} down', { card: cardTitle(card) })} className={move}>{arrow('M6 9l6 6 6-6')}</button>
                <span className="pl-1"><Switch labelledBy={`home-card-${card.id}`} on={!hidden.has(card.id)} onChange={(on) => flip(card, on)} /></span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <button onClick={() => void write({ order: [], hidden: [] }, t('{{page}}’s cards are back as they were.', { page: t(DASHBOARD) }))} disabled={!prefs}
              className="flex h-11 items-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-50 md:h-10">{t('Put them back as they were')}</button>
            <span className="text-[13px] text-muted">{t("Every card shown, in Slandr's order.")}</span>
          </div>
          <div className="relative"><p role="status" className="sr-only">{said}</p></div>
        </div>
        <div aria-label={t('Where they land')} role="group" className="hidden min-w-0 flex-1 md:block">
          <h3 className="text-base font-semibold">{t('Where they land, three columns wide')}</h3>
          <p className="mt-1 mb-3.5 text-[13px] text-muted">{t('The first cards head the columns, and each one after goes where the page stays shortest, so no column runs far below the others. Two columns below 1280 px, one on a phone.')}</p>
          <div aria-hidden="true" className="grid grid-cols-3 items-start gap-2.5">
            {map.map((col, i) => (
              <div key={i} className="flex flex-col gap-2.5">
                {col.map((c) => <div key={c.id} className={`rounded-10 border border-line bg-surface px-2.5 py-2 text-xs font-semibold text-ink-soft ${c.shows === 'always' ? 'h-16' : 'h-12'}`}>{cardTitle(c)}</div>)}
              </div>
            ))}
          </div>
          <p className="mt-3.5 text-[13px] text-muted">{t("Shown with every card that's on. A card that only shows when it has something takes no room while it has nothing: the cards after it move up into its place.")}</p>
        </div>
      </div>
    </section>
  )
}
