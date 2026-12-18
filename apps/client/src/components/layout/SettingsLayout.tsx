import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { PhoneHeader } from './PhoneSettings'
import { PoweredBy } from '../brand/Logo'
import { SaveSlotProvider, columnGutter, columnWidth, useSaveSlot } from './SettingsPage'
import { BackChevron } from '../ui/BackChevron'
import { PageBoundary } from '../ui/ErrorBoundary'
import { usePage } from '../../lib/pageMotion'

export interface SettingsNavItem {
  to: string
  label: string
  icon: ReactNode
  // A count beside it (open reports)
  badge?: number
}

/**
 * The side nav of settings and Instance admin (a computer). Taller than the window (the Creator's Instance admin is
 * some 1,100 px), it scrolls on its own (0.9.19): its rows keep their 44 px rather than being squeezed to fit, and
 * "Powered by Slandr" follows the last of them.
 */
export const sideNav = 'seam hidden w-64 shrink-0 flex-col overflow-y-auto overscroll-contain bg-sidebar px-4 py-5 md:flex [&>*]:shrink-0'

// Where each side nav was scrolled to, by its name: each page draws its own layout, so the nav is drawn anew on every
// click, and it opens where you left it rather than at the top
const navScroll = new Map<string, number>()

/**
 * The side nav's scroll kept across pages (`key`: which nav), then the page you're on scrolled into it only when it's
 * out of view (Reset requests, opened from your account's menu, below the fold).
 */
export function useNavOnPage(key: string) {
  const nav = useRef<HTMLElement>(null)
  const { pathname } = useLocation()
  useLayoutEffect(() => {
    const box = nav.current
    if (!box) return
    box.scrollTop = navScroll.get(key) ?? 0
    const keep = () => { navScroll.set(key, box.scrollTop) }
    box.addEventListener('scroll', keep, { passive: true })
    return () => box.removeEventListener('scroll', keep)
  }, [key])
  useLayoutEffect(() => {
    const box = nav.current, on = box?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!box || !on || box.scrollHeight <= box.clientHeight) return
    const r = on.getBoundingClientRect(), b = box.getBoundingClientRect()
    if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 16
    else if (r.top < b.top) box.scrollTop -= b.top - r.top + 16
  }, [pathname])
  return nav
}

/**
 * Settings frame (channel settings 4.1, server settings 4.2–4.3): back link,
 * what's being edited, and its sections. On phones, a
 * header that goes back to the menu of sections (4.1 on phones) instead.
 */
export function SettingsLayout({ back, heading, headingImage, subheading, items, children, wide, menu, phoneSub, links }: {
  back: { to: string; label: string }
  heading: ReactNode
  // Beside the heading (Your account: your avatar)
  headingImage?: ReactNode
  subheading: string
  items: SettingsNavItem[]
  children: ReactNode
  // A table, or an editor with two panes (roles, a filter): the wider column. Forms and cards keep to 720 px (1,280 in a wide window).
  wide?: boolean
  // Phones: where the menu of sections is (the header's back chevron goes there)
  menu?: { to: string; label: string }
  // Phones: what the section belongs to, under its title (default: the heading)
  phoneSub?: ReactNode
  // Pages elsewhere, under the sections (Your account: the Guide, About <instance>)
  links?: SettingsNavItem[]
}) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  // On phones the header names the section; one-section pages use the subheading.
  const current = items.find((i) => i.to === pathname)
  const phoneTitle = items.length > 1 && current ? current.label : subheading
  const { slot, slotRef } = useSaveSlot(wide)
  const page = usePage()
  const nav = useNavOnPage(`settings:${subheading}`)
  return (
    <div ref={page.ref} className={`flex h-screen overflow-hidden bg-paper ${page.className}`} style={page.style}>
      <nav ref={nav} aria-label={subheading} className={sideNav}>
        <Link to={back.to} className="flex h-11 items-center gap-1.5 rounded-10 px-2.5 text-sm font-medium text-ink no-underline row-bar hover:bg-hover">
          <BackChevron />
          {back.label}
        </Link>
        <div className="flex items-center gap-3 px-2.5 pb-5 pt-6">
          {headingImage}
          <div className="min-w-0">
            <div className="truncate font-display text-[26px] font-semibold tracking-tight">{heading}</div>
            <div className="mt-0.5 text-[13px] text-muted">{subheading}</div>
          </div>
        </div>
        {items.map((item) => (
          <NavLink key={item.to} to={item.to} end
            className={({ isActive }) =>
              `mb-0.5 flex h-11 items-center gap-3 rounded-10 px-2.5 text-[15px] text-ink no-underline ${isActive ? 'bg-selected font-semibold' : 'font-medium row-bar hover:bg-hover'}`}>
            <span className="flex w-5 justify-center">{item.icon}</span>
            <span className="flex-1">{item.label}</span>
            {!!item.badge && <span role="img" aria-label={t('{{count}} open', { count: item.badge })} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{item.badge}</span>}
          </NavLink>
        ))}
        {links && links.length > 0 && (
          <>
            <div className="mx-2.5 my-2.5 h-px bg-line" />
            {links.map((link) => (
              <Link key={link.to} to={link.to} className="mb-0.5 flex h-11 items-center gap-3 rounded-10 px-2.5 text-[15px] font-medium text-ink no-underline row-bar hover:bg-hover">
                <span className="flex w-5 justify-center">{link.icon}</span>
                <span className="flex-1">{link.label}</span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
              </Link>
            ))}
          </>
        )}
        <div className="flex-1" />
        <div className="px-2.5 pt-3"><PoweredBy /></div>
      </nav>

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Phones have no side nav: a header that goes back to the sections. */}
        <PhoneHeader back={menu ?? back} title={phoneTitle} sub={phoneSub ?? heading} />
        {/* The column starts in the same place beside the nav on every page (0.9.13), so the title never jumps. */}
        <div className={`relative min-h-0 flex-1 overflow-y-auto pb-20 pt-4 md:pt-12 ${columnGutter}`}>
          <SaveSlotProvider value={slot}>
            <div className={`settings-body settings-col ${columnWidth(wide)}`}><PageBoundary>{children}</PageBoundary></div>
          </SaveSlotProvider>
        </div>
        {/* A page's save bar (SaveBar) is drawn here, under what scrolls. */}
        <div ref={slotRef} className="shrink-0" />
      </main>
    </div>
  )
}

export const icons = {
  overview: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>,
  members: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.6 4 6" /></svg>,
  roles: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /></svg>,
  // A server's own badges (0.9.19, part nine): the rosette
  badges: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 1 1 0 12a6 6 0 1 1 0-12M8.6 13.9L7 21l5-2.6 5 2.6-1.6-7.1" /></svg>,
  invites: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg>,
  bans: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M6.5 6.5l11 11" /></svg>,
  reports: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4h11l-1.5 4L16 12H5" /></svg>,
  emoji: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></svg>,
  onboarding: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3-4 3-4-3z" /><path d="M9 9l2 2 4-4" /></svg>,
  bots: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 8V4M9 4h6M9 14h.01M15 14h.01M2 13v3M22 13v3" /></svg>,
  export: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V4M7 9l5-5 5 5M5 14v5h14v-5" /></svg>,
  webhooks: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 7a3 3 0 1 1 6 0c0 1.5-1 2.5-2 3.5L10 15" /><path d="M4 17a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM14 17h7" /><path d="M10 15l-3 2" /></svg>,
  safety: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>,
  // A server's own theme (0.9.18, part ten): a palette
  theme: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.8-1.7H17a4 4 0 0 0 4-4c0-4.4-4-8.2-9-8.2z" /><circle cx="7.5" cy="11.5" r="1" /><circle cx="10" cy="7.5" r="1" /><circle cx="14.5" cy="7.5" r="1" /></svg>,
}
