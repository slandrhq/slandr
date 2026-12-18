import type { ComponentType } from 'react'
import i18n from 'i18next'
import type { HomeCards, InstanceAccess } from '@slandr/shared'

/**
 * Home's cards as a list (0.9.13): what Home draws under its headline, in
 * order. Slandr's own are registered in cards.ts the way any other would be,
 * so a module's client code can add one with registerHomeCard() before the
 * app renders (from an import in main.tsx, as lib/registry.ts's admin pages
 * are). The seam is Slandr's own for now: not a published plugin API.
 *
 * 0.9.14: a card says who it is ever for (`for`), and may lend the headline
 * a phrase (`useNews`, Slandr's own cards only for now). Its place is a
 * default order, ties settled by id, so two modules asking for the same
 * place both get one; a person's own order (Appearance → Home's cards, kept
 * on the account) wins over it, and the cards they pushed away aren't drawn.
 * A 'news' card says whether it has something to show (`useShowing`), and
 * only the cards that show are laid out (columnsOf), so one with nothing to
 * show takes no room.
 */
export interface HomeCard {
  /** Its id: the section's data-card, lower case, letters, digits and dashes, 40 at most (HomeCardIdSchema). */
  id: string
  /**
   * The card's title, as its heading says it, or a function giving it when it's read (0.9.19: for a title that names
   * what isn't known yet when the card is registered, such as the instance's name). Read it with cardTitle(). A string is
   * a phrase marked for the catalog (tk), translated as it's read (0.9.20); a function gives it translated.
   */
  title: string | (() => string)
  /**
   * Its place in Slandr's order: lower comes first, ties by id. Slandr's step by 10 (Live now 0, Waiting for
   * moderators 10, Instance health 20, Direct messages 30, Mentions 40, Threads 50, Friends 60, Your servers 70,
   * Front page 75, Coming up 80, Themes 90), so a module's can sit between two.
   */
  place: number
  /** What it reads (a store, a request): for whoever reads this list. */
  reads: string
  /** 'always': there on every Home, saying `empty` when it has nothing. 'news': only while it has something new. */
  shows: 'always' | 'news'
  /**
   * A 'news' card's hook (required there; left out: always showing): whether it has something to show now, from the
   * same stores its Card reads, so Home lays out only the cards that show. Called on every Home for every registered
   * card, in the registry's order, whether or not the card is drawn; while `wanted` (it's for you and not pushed
   * away) it also asks for what it reads, and while it isn't it asks for nothing.
   */
  useShowing?: (wanted: boolean) => boolean
  /** When it shows, in a line, for Appearance → Home's cards: "Always", "Only while there is one" (marked with tk, translated where it's drawn). */
  when: string
  /** The one line an empty card says. */
  empty: string | null
  /** Where its foot link leads, if it has one. */
  foot: string | null
  /**
   * Whether the card is ever for this person (left out: everyone's). A card that isn't is never drawn, its data never
   * asked for, and Appearance doesn't list it: the moderators' card for someone who can moderate somewhere, Instance
   * health for someone with an instance admin permission.
   */
  for?: (me: HomeViewer) => boolean
  /**
   * A hook giving the card's phrase for Home's headline ("Priya and 3 others are in a call"), or null while it has
   * none. Called on every Home, whether or not the card is drawn, so it reads its stores and asks for nothing.
   */
  useNews?: () => HomeNews | null
  /** Its phrase only when nothing else is new (Waiting for moderators). */
  newsAlone?: boolean
  /** The card itself, drawn with components/home/Card.tsx. A 'news' card returns null while it has no news (as `useShowing` says). */
  Card: ComponentType
}

/**
 * A card's phrase for the headline, translated (0.9.20): one string when it reads the same wherever it falls in the
 * sentence, or its two forms where the first word changes, as it starts the sentence and further in ("The front page
 * was updated", "…, and the front page was updated"). The headline never capitalizes a translated phrase itself.
 */
export type HomeNews = string | { first: string; inside: string }

/** Who is looking, for a card's `for`. */
export interface HomeViewer {
  /** Their instance role's permissions (null while signed out) */
  instance: InstanceAccess | null
  /** Any server's Reports page is theirs (GET /api/users/me/held) */
  moderates: boolean
}

export const homeCards: HomeCard[] = []

/** A card's title as it reads now, in the app's language. */
export const cardTitle = (card: Pick<HomeCard, 'title'>): string => (typeof card.title === 'function' ? card.title() : i18n.t(card.title))

const byPlace = (a: HomeCard, b: HomeCard) => a.place - b.place || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function registerHomeCard(card: HomeCard) {
  if (!/^[a-z][a-z0-9-]*$/.test(card.id) || card.id.length > 40) throw new Error(`A Home card's id is lower-case letters, digits and dashes, 40 at most: ${card.id}`)
  if (homeCards.some((c) => c.id === card.id)) throw new Error(`A Home card is already registered as ${card.id}`)
  if (card.shows === 'news' && !card.useShowing) throw new Error(`A Home card that shows only with news says when it has some (useShowing): ${card.id}`)
  homeCards.push(card)
  homeCards.sort(byPlace)
}

/**
 * Every registered card in this person's order: theirs first as they set it, and a card their order doesn't name
 * (one registered since) right after the card it follows in Slandr's order. Ids they named that nobody registers
 * now are left out here and kept on the account.
 */
export function orderedCards(prefs: HomeCards | null, cards: HomeCard[] = homeCards): HomeCard[] {
  if (!prefs?.order.length) return cards
  const byId = new Map(cards.map((c) => [c.id, c]))
  const out = prefs.order.flatMap((id) => byId.get(id) ?? [])
  for (const [i, card] of cards.entries()) {
    if (out.includes(card)) continue
    const before = cards.slice(0, i).reverse().find((c) => out.includes(c))
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, card)
  }
  return out
}

/**
 * Home's columns from the cards that show, in order: across, then down (the first card left, the second beside it,
 * and so on). Give it only the cards drawn now, not those pushed away, not for you or with nothing to show: then no
 * column holds two cards more than another, and none stands empty while another has two. What Home uses until it
 * knows the cards' heights; with them, packColumns.
 */
export function columnsOf(order: HomeCard[], columns: number): HomeCard[][] {
  const out: HomeCard[][] = Array.from({ length: columns }, () => [])
  order.forEach((card, i) => out[i % columns].push(card))
  return out
}

/** How tall a layout stands: its tallest column, cards and the gaps between them. */
export function tallestOf(columns: HomeCard[][], height: (c: HomeCard) => number, gap: number) {
  return Math.max(0, ...columns.map((col) => col.reduce((sum, c, i) => sum + height(c) + (i ? gap : 0), 0)))
}

// Past this many cards after the columns' heads, the exact search gives way to the quick one (3^10 ways is the most)
const EXACT_UP_TO = 10

/**
 * Home's columns by the cards' heights (decided 2026-10-29: the shortest page possible rather than stacking one tall
 * column next to short ones). The first cards still head the columns, left to right, so what is happening now leads;
 * each card after goes to a column in your order, and of every way to do that the one whose tallest column is the
 * shortest is taken. Where several are as short (within a pixel), the one that keeps the earlier cards higher. A card
 * stays below the cards before it in its column, so each column still reads in your order. With many cards (a module's
 * among them) it fills the shortest column each time instead. A card that comes or goes moves the others to their new
 * places (Home plays the move: components/home/moves.ts).
 */
export function packColumns(order: HomeCard[], columns: number, height: (c: HomeCard) => number, gap: number): HomeCard[][] {
  if (columns <= 1 || order.length <= columns) return columnsOf(order, columns)
  const h = order.map(height), n = order.length
  const tops = h.slice(0, columns), pick = order.map((_, i) => (i < columns ? i : 0))
  if (n - columns > EXACT_UP_TO) {
    for (let i = columns; i < n; i++) {
      const c = tops.indexOf(Math.min(...tops))
      pick[i] = c; tops[c] += gap + h[i]
    }
  } else {
    let best: { tall: number; score: number; pick: number[] } | null = null
    // score: each card's top, weighted so the earlier ones count more (the smaller, the higher they sit)
    const place = (i: number, tall: number, score: number) => {
      if (best && tall > best.tall + 1) return
      if (i === n) {
        if (!best || tall < best.tall - 1 || score < best.score) best = { tall, score, pick: [...pick] }
        return
      }
      for (let c = 0; c < columns; c++) {
        const top = tops[c] + gap
        pick[i] = c; tops[c] = top + h[i]
        place(i + 1, Math.max(tall, tops[c]), score + (n - i) * top)
        tops[c] = top - gap
      }
    }
    place(columns, Math.max(...tops), 0)
    if (best) pick.splice(0, n, ...(best as { pick: number[] }).pick)
  }
  const out: HomeCard[][] = Array.from({ length: columns }, () => [])
  order.forEach((card, i) => out[pick[i]].push(card))
  return out
}

/** The order as it's saved: the ids the account named that aren't registered now, kept where they were. */
export function savedOrder(prefs: HomeCards | null, order: HomeCard[]): string[] {
  const ids = order.map((c) => c.id)
  const unknown = (prefs?.order ?? []).filter((id) => !ids.includes(id))
  if (!unknown.length) return ids
  // Each unknown id goes back after the known one it followed
  const out = [...ids]
  for (const id of unknown) {
    const at = prefs!.order.indexOf(id)
    const after = prefs!.order.slice(0, at).reverse().find((x) => out.includes(x))
    out.splice(after ? out.indexOf(after) + 1 : 0, 0, id)
  }
  return out
}
