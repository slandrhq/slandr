import { useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import type { BadgeNews, HeldBadge } from '@slandr/shared'
import { api } from '../../lib/api'
import { BadgeCoin } from '../badges/BadgeCoin'
import { myAvatar } from '../../lib/avatar'
import { useAuthStore } from '../../stores/authStore'
import { useDmStore, waitsForYou } from '../../stores/dmStore'
import { useFollowedThreadsStore } from '../../stores/followedThreadsStore'
import { useFriendStore, useIncomingCount } from '../../stores/friendStore'
import { useServerStore } from '../../stores/serverStore'
import { AccountItems } from '../layout/ChannelSidebar'
import { useMenu } from '../layout/useMenu'
import { Avatar } from '../ui/Avatar'
import { Bone } from '../ui/Bones'
import { useMentionCount } from './MentionsCard'
import { homeCards, type HomeNews } from './registry'
import { SLANDR_CARDS } from './cards'
import { useHomeOrder } from './order'
import type { MyHosting } from '@slandr/shared'
import { useHomeDialog } from './dialogs'
import { ConditionList, useMyHosting } from '../hosting/Hosting'
import { HouseIcon } from '../hosting/HouseIcon'
import { dayWord } from '../../lib/hosting'
import { labelList } from '../../lib/clock'
import { useHostingStore } from '../../stores/hostingStore'
import { useInstanceStore } from '../../stores/instanceStore'

// The cards that lend the headline a phrase (0.9.14): Slandr's own, for now. Fixed once the app has started, so
// their hooks are called in the same order on every Home.
const newsCards = homeCards.filter((c) => c.useNews && SLANDR_CARDS.includes(c.id))

/** "Good morning" by the device's clock: 5:00 to 11:59; afternoon to 17:59; evening to 23:59; "Hello" from midnight to 4:59. */
export function greeting(name: string, hour = new Date().getHours()) {
  const first = name.trim().split(/\s+/)[0]
  if (hour < 5) return i18n.t('Hello, {{name}}', { name: first })
  if (hour < 12) return i18n.t('Good morning, {{name}}', { name: first })
  if (hour < 18) return i18n.t('Good afternoon, {{name}}', { name: first })
  return i18n.t('Good evening, {{name}}', { name: first })
}

/**
 * What is new since you were here, as one line; null until servers, conversations and friends are in. Its own four
 * things, then (0.9.14) the cards' phrases, from cards that are for you and not pushed away: "Since you were here:
 * 2 conversations with new messages. Priya and 3 others are in a call, and Saturday work party is tomorrow at
 * 10:00 AM." A phrase marked to come alone (Waiting for moderators) is said only when nothing else is new.
 * (0.9.20) The cards' sentence is a message for one, two or three phrases, the first phrase in its sentence-start form
 * (HomeNews); the four things are a list in the language's way.
 */
export function useNewsLine(lead?: string | null): string | null {
  const { t } = useTranslation()
  const conversations = useDmStore((s) => s.conversations)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const mentions = useMentionCount()
  const threads = useFollowedThreadsStore((s) => s.home?.unread ?? 0)
  const friends = useFriendStore((s) => s.data)
  const requests = useIncomingCount()
  const { hidden, forMe } = useHomeOrder()
  // Every news card's hook, every time (the list is fixed); then only the phrases of cards you'd see
  const said = newsCards.map((c) => ({ card: c, text: c.useNews!() }))
  if (!conversations || !serversLoaded || !friends) return null
  const unread = conversations.filter(waitsForYou).length
  const parts = [
    // A badge given to you (0.9.19): first, with its coin (HomeHeadline draws it)
    lead ?? '',
    unread ? t('{{count}} conversations with new messages', { count: unread, defaultValue_one: '{{count}} conversation with new messages' }) : '',
    mentions ? t('{{count}} mentions', { count: mentions, defaultValue_one: '{{count}} mention' }) : '',
    threads ? t('{{count}} threads with news', { count: threads, defaultValue_one: '{{count}} thread with news' }) : '',
    requests ? t('{{count}} friend requests', { count: requests, defaultValue_one: '{{count}} friend request' }) : '',
  ].filter(Boolean)
  const shown = said.filter((x) => x.text && !hidden.has(x.card.id) && forMe(x.card))
  const phrases = shown.filter((x) => !x.card.newsAlone).map((x) => x.text!)
  const alone = parts.length || phrases.length ? [] : shown.filter((x) => x.card.newsAlone).map((x) => x.text!)
  // Each phrase as it reads where it falls: the first starts a sentence
  const cards = [...phrases, ...alone].map((x: HomeNews, i) => (typeof x === 'string' ? x : i === 0 ? x.first : x.inside))
  const sentence = cards.length === 0 ? ''
    : cards.length === 1 ? t('{{first}}.', { first: cards[0] })
      : cards.length === 2 ? t('{{first}}, and {{second}}.', { first: cards[0], second: cards[1] })
        // Three (more only from a module's cards: the first ones a list)
        : t('{{first}}, {{second}}, and {{third}}.', { first: labelList(cards.slice(0, -2)), second: cards[cards.length - 2], third: cards[cards.length - 1] })
  // Two whole sentences side by side
  if (parts.length) return `${t('Since you were here: {{news}}.', { news: labelList(parts) })}${sentence ? ` ${sentence}` : ''}`
  return sentence || t('Nothing new since you were here.')
}

/** Your picture and name at the right of the headline (a computer): the account menu, as the channel list has it. */
export function AccountMenuButton() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const button = useRef<HTMLButtonElement>(null)
  // Closed by Escape or a press outside: the keyboard goes back to the button if it was in the menu.
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open) wasOpen.current = true
    else if (wasOpen.current) { wasOpen.current = false; if (ref.current?.contains(document.activeElement) || document.activeElement === document.body) button.current?.focus({ preventScroll: true }) }
  }, [open, ref])
  return (
    <div ref={ref} className="relative shrink-0">
      <button ref={button} aria-haspopup="menu" aria-expanded={open} aria-label={t('Your account: {{name}}', { name: user.name })} onClick={() => setOpen(!open)}
        className={`flex h-11 items-center gap-2.5 rounded-pill border border-edge py-1 pl-1 pr-3.5 ${open ? 'bg-selected' : 'hover:bg-hover'}`}>
        <Avatar id={user.id} name={user.name} image={myAvatar(user)} size={34} />
        <span className="max-w-[140px] truncate text-sm font-semibold">{user.name}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`text-muted transition-transform ${open ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div role="menu" aria-label={t('Your account')} className="absolute right-0 top-full z-40 mt-2 w-[300px] rounded-2xl border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
          <AccountItems onDone={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}

/**
 * A badge given to you since you last looked (0.9.19, part nine, board 19.46-3): no notification, the line on your
 * dashboard says it ("slandr.app gave you the Founder badge"), with the newest one's coin; once it's been shown it's
 * marked seen, so it's said once.
 */
function useBadgeNews() {
  const { t } = useTranslation()
  // What was given (the phrase is said as it's drawn, in the app's language now)
  const [news, setNews] = useState<{ first: BadgeNews; count: number; oneFrom: boolean; coin: HeldBadge | null; ids: string[] } | null>(null)
  useEffect(() => {
    let gone = false
    api.get<{ news: BadgeNews[] }>('/api/users/me/badges/news').then(async ({ news: given }) => {
      if (!given.length || gone) return
      const first = given[0]
      const coin = await api.get<{ badges: HeldBadge[] }>(`/api/users/me/badges${first.serverId ? `?server=${first.serverId}` : ''}`)
        .then((r) => r.badges.find((b) => b.id === first.id) ?? null).catch(() => null)
      const oneFrom = given.every((n) => n.from === first.from)
      if (!gone) setNews({ first, count: given.length, oneFrom, coin, ids: given.map((n) => n.id) })
    }).catch(() => {})
    return () => { gone = true }
  }, [])
  if (!news) return null
  const { first, count } = news
  const phrase = count === 1 ? t('{{from}} gave you the {{badge}} badge', { from: first.from, badge: first.name })
    : news.oneFrom ? t('{{from}} gave you {{count}} badges', { from: first.from, count }) : t('you were given {{count}} badges', { count })
  return { phrase, coin: news.coin, ids: news.ids }
}

/**
 * Hosting's news for the line (0.9.20, boards 20.1-5 and 20.4-3): the phrase, what follows it (Create a server, Why?)
 * and what goes under the line (the Admins' reply, when to ask again). Null when there's nothing, or once it's been said.
 */
function useHostingNews() {
  const { t } = useTranslation()
  const mine = useMyHosting()
  // The instance's name, or null while it isn't known: "this instance" inside the line, whole sentences where it would start one
  const known = useInstanceStore((s) => s.info?.name ?? null)
  const name = known ?? t('this instance')
  const open = useHomeDialog((s) => s.open)
  const [kept, setKept] = useState<MyHosting['news']>(null)
  // Kept while Home is open: marking it seen asks the server again, and the line shouldn't vanish under the reader
  useEffect(() => { if (mine?.news && !kept) setKept(mine.news) }, [mine?.news, kept])
  const news = kept
  if (!news) return null
  const link = 'font-semibold text-accent-ink no-underline hover:underline'
  const create = <button type="button" onClick={() => open('create')} className={`${link} inline-flex min-h-11 items-center md:min-h-0`}>{t('Create a server')}</button>
  const reply = news.reply && (
    <div className="mt-3 max-w-[720px] rounded-12 border border-line bg-surface px-4 py-3 text-sm leading-normal"><span className="text-muted">{t('They wrote:')}</span> {t('“{{reply}}”', { reply: news.reply })}</div>
  )
  if (news.kind === 'approved') return { phrase: t('{{instance}}’s Admins said yes: you can host servers now', { instance: name }), at: news.at, links: <> {create}</>, below: reply }
  if (news.kind === 'earned') return { phrase: t('you’re a Host on {{instance}} now, so you can make servers of your own', { instance: name }), at: news.at, links: <> {create} · <WhyHost news={news} name={known} /></>, below: null }
  return {
    phrase: t('{{instance}}’s Admins said no to hosting for now', { instance: name }), at: news.at,
    links: <> <Link to="/settings/profile" className={link}>{t('See Profile')}</Link></>,
    below: <>{reply}{news.againAt && <p className="mt-2 text-sm text-muted">{t('You can ask again from {{day}}.', { day: dayWord(news.againAt) })}</p>}</>,
  }
}

/** Why? beside "you’re a Host now": the conditions they met, and the day (board 20.4-4). */
function WhyHost({ news, name }: { news: NonNullable<MyHosting['news']>; name: string | null }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  return (
    <span ref={ref} className="relative inline-block">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex min-h-11 items-center font-semibold text-accent-ink hover:underline md:min-h-0">{t('Why?')}</button>
      {open && (
        <span role="dialog" aria-label={t('Why you’re a Host')} className="absolute left-0 top-full z-40 mt-2 block w-[min(400px,calc(100vw-32px))] rounded-2xl border border-edge bg-surface px-4 py-3.5 text-left text-ink shadow-lift-1 animate-from-top max-md:-left-20">
          <strong className="block text-[15px] font-semibold">{t('Why you’re a Host')}</strong>
          <span className="mb-1.5 mt-1 block text-[13px] leading-normal text-muted">{name ? t('{{instance}} makes Users Hosts once these hold. Yours did on {{day}}.', { instance: name, day: dayWord(news.at) }) : t('This instance makes Users Hosts once these hold. Yours did on {{day}}.', { day: dayWord(news.at) })}</span>
          {news.conditions && <ConditionList conditions={news.conditions} hints={false} inline />}
        </span>
      )}
    </span>
  )
}

/**
 * Home's one headline: the greeting (drawn at once: the name is known) and
 * what is new since you were here (a bone until the lists are in); on a
 * computer, your account at its right.
 */
export function HomeHeadline({ first, firstLine, desktop }: { first: boolean; firstLine: string; desktop: boolean }) {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const badge0 = useBadgeNews()
  // Hosting (0.9.20): a request answered, or Host earned, said once here (an email too when the instance sends email);
  // a badge given meanwhile waits for the next visit
  const host = useHostingNews()
  const badge = host ? null : badge0
  const line = useNewsLine(host?.phrase ?? badge?.phrase)
  const hostAt = host && line ? line.indexOf(host.phrase) : -1
  const hostPhrase = host && hostAt >= 0 && line && (
    <>
      {line.slice(0, hostAt)}
      <span className="mx-1 inline-flex align-[-4px] text-accent-ink"><HouseIcon /></span>
      <strong className="font-semibold text-ink">{line.slice(hostAt, hostAt + host.phrase.length)}</strong>
      {line.slice(hostAt + host.phrase.length)}
      {host.links}
    </>
  )
  // The badge's phrase with its coin before it, and See your card after the line
  const at = badge && line ? line.indexOf(badge.phrase) : -1
  const phrase = hostPhrase || badge && at >= 0 && line && (
    <>
      {line.slice(0, at)}
      {badge.coin && <BadgeCoin badge={badge.coin} size={24} className="mx-1 inline-flex align-[-6px]" />}
      <strong className="font-semibold text-ink">{line.slice(at, at + badge.phrase.length)}</strong>
      {line.slice(at + badge.phrase.length)}
      {' '}<Link to="/settings/profile" className="font-semibold text-accent-ink no-underline hover:underline">{t('See your card')}</Link>
    </>
  )
  // Seen once it's on the page (not under a first visit's welcome, which has no line: it waits for the next visit)
  // Only the badges the line named: one given while it was up is said next time
  const shown = !!phrase && !first
  const shownIds = shown && badge ? badge.ids.join(',') : ''
  useEffect(() => { if (shownIds) api.send('/api/users/me/badges/seen', { ids: shownIds.split(',') }) }, [shownIds])
  const hostShown = shown && !!hostPhrase ? host!.at : ''
  useEffect(() => { if (hostShown) useHostingStore.getState().seen() }, [hostShown])
  return (
    <div className="mb-5 flex items-start gap-4 md:mb-7">
      <div className="min-w-0 flex-1">
        <h1 className="font-display text-2xl font-semibold tracking-tight md:text-[32px] md:leading-tight">{first ? firstLine : greeting(user.name)}</h1>
        {first ? null : line
          ? <>
            <p className="mt-1 text-[15px] text-muted md:text-base">{phrase || line}</p>
            {hostPhrase && host!.below}
          </>
          : <span role="status" aria-busy="true" aria-label={t('Loading what is new')} className="mt-2 block"><span className="sr-only">{t('Loading what is new…')}</span><span aria-hidden="true" className="bones block"><Bone className="h-3 w-[280px] max-w-[70%]" /></span></span>}
      </div>
      {desktop && <AccountMenuButton />}
    </div>
  )
}
