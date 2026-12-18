import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { desktop } from '../../lib/desktop'
import { useInstanceStore } from '../../stores/instanceStore'

/**
 * Signed out, the way to the front page (0.9.19). The page a visitor gets is
 * served by nginx at / for a request with no session cookie (docker/nginx,
 * the API's /landing), so it takes a real page load: inside the app, / is the
 * sign-in form. While there's no such page (the visitor's page is off, no
 * public server) or nothing in front of the app serves it (development, the
 * desktop app, which answers / from its own copy), /about, the welcome and
 * rules, which anyone can read.
 */
export function FrontPageLink({ className, label, children }: { className?: string; label?: string; children: ReactNode }) {
  // The visitor's page's own test (0.9.19): a public server it lists, so not when the only ones are age-restricted (it
  // leaves those out and answers 404, which would land here on the sign-in form)
  const visitorPage = useInstanceStore((s) => !!s.info?.visitorPage)
  return visitorPage && !import.meta.env.DEV && !desktop
    ? <a href="/" aria-label={label} className={className}>{children}</a>
    : <Link to="/about" aria-label={label} className={className}>{children}</Link>
}
