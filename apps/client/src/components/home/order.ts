import { useMemo } from 'react'
import { useAuthStore } from '../../stores/authStore'
import { useHomeCardsStore, useModQueueStore } from '../../stores/homeStore'
import { homeCards, orderedCards, type HomeCard, type HomeViewer } from './registry'

/** Who is looking, for the cards' `for`. */
export function useHomeViewer(): HomeViewer {
  const instance = useAuthStore((s) => s.instance)
  const moderates = useModQueueStore((s) => s.moderates)
  return useMemo(() => ({ instance, moderates }), [instance, moderates])
}

/**
 * Home's cards as this person has them (0.9.14): every registered card in their order (Appearance → Home's cards,
 * kept on the account), which they pushed away, and which are ever for them.
 */
export function useHomeOrder() {
  const prefs = useHomeCardsStore((s) => s.prefs)
  const viewer = useHomeViewer()
  return useMemo(() => {
    const order = orderedCards(prefs, homeCards)
    const hidden = new Set(prefs?.hidden ?? [])
    const forMe = (c: HomeCard) => !c.for || c.for(viewer)
    return { prefs, order, hidden, forMe, viewer }
  }, [prefs, viewer])
}
