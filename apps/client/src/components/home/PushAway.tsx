import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DASHBOARD } from '@slandr/shared'
import { useMotion } from '../../lib/media'
import { useHomeCardsStore } from '../../stores/homeStore'
import { cardTitle, type HomeCard } from './registry'

// The number of index.css's tile-out (--exit: 200 ms)
const OUT_MS = 200
// How long a phone's notice with Undo stays
const NOTICE_MS = 6000

/** Push a card away, or bring it back: saved to the account (Home's cards), with Slandr's order left alone if it's theirs. */
export async function setHidden(id: string, hide: boolean) {
  const { prefs, save } = useHomeCardsStore.getState()
  const hidden = new Set(prefs?.hidden ?? [])
  if (hide) hidden.add(id); else hidden.delete(id)
  return save({ order: prefs?.order ?? [], hidden: [...hidden] })
}

/**
 * Pushing a card away (0.9.14, boards 16.1 and 16.9). The card slides out to the left (tile-out), then is hidden;
 * the cards after it move to their new places (Home's CardMoves: 240 ms, ease-in-out). Motion on Calm: it fades,
 * and the others fade in where they land; Off: it is simply gone. Focus moves to the heading of the card after it
 * in the order (`next`), and a screen reader hears where to bring it back from. On a phone a notice at the bottom
 * has Undo; on a computer the foot's Customize is enough.
 */
export function usePushAway(phone: boolean) {
  const { t } = useTranslation()
  const motion = useMotion()
  const prefs = useHomeCardsStore((s) => s.prefs)
  const [leaving, setLeaving] = useState<string | null>(null)
  const [said, setSaid] = useState('')
  const [notice, setNotice] = useState<{ id: string; title: string } | null>(null)
  const focusAfter = useRef<{ pushed: string; next: string | null } | null>(null)

  /** `next`: the card after it in the order (else the one before), which takes its place and the focus */
  const push = (card: HomeCard, next: HomeCard | null) => {
    if (leaving) return
    focusAfter.current = { pushed: card.id, next: next?.id ?? null }
    const gone = async () => {
      setLeaving(null)
      const ok = await setHidden(card.id, true)
      if (!ok) { focusAfter.current = null; setSaid(t('Couldn’t push {{card}} away. Try again.', { card: cardTitle(card) })); return }
      setSaid(t("{{card}} pushed away. Bring it back from Appearance, {{page}}'s cards.", { card: cardTitle(card), page: t(DASHBOARD) }))
      if (phone) setNotice({ id: card.id, title: cardTitle(card) })
    }
    if (motion === 'off') { void gone(); return }
    setLeaving(card.id)
    setTimeout(() => void gone(), OUT_MS)
  }

  // The card has gone from the page (the others' move is Home's CardMoves): focus on the one after it. Asked on
  // both changes, its slide ending and the account saying it's hidden, since React may draw them apart, in either order
  useLayoutEffect(() => {
    const after = focusAfter.current
    if (!after || leaving || !prefs?.hidden.includes(after.pushed)) return
    focusAfter.current = null
    if (after.next) document.getElementById(`card-${after.next}`)?.focus({ preventScroll: false })
  }, [prefs, leaving])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])
  const undo = async () => {
    const back = notice
    setNotice(null)
    if (back && await setHidden(back.id, false)) {
      setSaid(t('{{card}} is back.', { card: back.title }))
      setTimeout(() => document.getElementById(`card-${back.id}`)?.focus(), 50)
    }
  }

  const live = (
    <>
      {/* In a box of its own: an unseen line with no positioned parent hangs in the document, which could then scroll away */}
      <div className="relative"><p role="status" className="sr-only">{said}</p></div>
      {notice && (
        <div className="fixed inset-x-4 bottom-5 z-40 flex min-h-[52px] items-center gap-3 rounded-14 bg-ink py-1.5 pl-4 pr-1.5 text-sm text-paper shadow-lift-1 animate-toast md:hidden">
          <span className="min-w-0 flex-1">{t('{{card}} pushed away. Appearance brings it back.', { card: notice.title })}</span>
          <button onClick={() => void undo()} className="h-11 shrink-0 rounded-10 px-4 text-sm font-bold text-paper hover:bg-paper/10">{t('Undo')}</button>
        </div>
      )}
    </>
  )
  return { push, leaving, live }
}
