import type { ReactNode } from 'react'
import { Attribution, Lockup } from '../brand/Logo'
import { useTitle } from '../../lib/title'
import { AboutLink } from './AcceptAbout'
import { usePage } from '../../lib/pageMotion'
import { LanguagePicker } from './LanguagePicker'

/** Centered card used by sign-in, registration and invite pages; `languages` (0.9.20) puts the language picker under it. */
export function AuthCard({ title, subtitle, children, languages, after }: { title: string; subtitle?: string; children: ReactNode; languages?: boolean; after?: ReactNode }) {
  useTitle(title)
  // The card is the page here (0.9.13)
  const page = usePage()
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-sidebar p-4">
      <div ref={page.ref} className={`w-full max-w-[400px] rounded-20 border border-line bg-surface px-9 pb-8 pt-10 shadow-[0_20px_48px_rgba(35,33,29,.10)] ${page.className}`} style={page.style}>
        <div className="mb-7 text-center">
          <div className="flex justify-center"><Lockup height={46} /></div>
          <div className="mt-1.5 text-[13px] text-muted">{window.location.hostname}</div>
        </div>
        <h1 className="mb-1 text-balance text-center font-display text-[26px] font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mb-7 text-balance text-center text-sm text-muted">{subtitle}</p>}
        {children}
      </div>
      {/* Below the card, outside it (0.10.0, K9: the sign-in page's line on who runs this instance) */}
      {after}
      {/* About <instance> (0.7.2): the rules here, readable before signing up. */}
      <AboutLink />
      {/* What this runs on, and its source (0.9.1, AGPL section 13). */}
      <Attribution />
      {/* The language for someone signed out (0.9.20): kept on this browser, moved onto the account at sign-up */}
      {languages && <LanguagePicker />}
    </main>
  )
}

// Where to go after signing in (moved to lib/nextPath.ts in 0.10.0, with a unit test)
export { nextPath } from '../../lib/nextPath'
