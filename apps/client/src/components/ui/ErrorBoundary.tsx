import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { primaryButton, secondaryButton } from './Modal'
import { describeError, recordError } from '../../lib/problemDetails'

/*
 * When a page fails to draw (0.9.16). Without a boundary React takes the whole
 * app down with it, which looked like a grey screen that answered nothing.
 * Around the app, and around each settings and admin page's content and the
 * chat's main area, so the nav and the way out stay: a quiet panel with Reload
 * and Go back, and the error's words under Details for someone reporting it.
 * The error goes to the console as well.
 */

interface Props { children: ReactNode; whole?: boolean; resetKey?: string }

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Slandr: a page failed to draw.', error, info.componentStack)
    // Kept for Report a problem (0.9.19, part eleven): its words, never the page's content
    recordError(describeError(error, 'A page failed to draw: ')) // i18n-english: the problem report's details, for whoever reads them
  }

  componentDidUpdate(prev: Props) {
    // Going somewhere else (the nav, Go back) draws that page afresh
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return <Failed error={error} whole={this.props.whole} />
  }
}

/**
 * What a page that failed to draw shows. A component of its own, since a class can't take react-i18next's hook: its
 * words follow the language like the rest. (The error's own words under Details, the console's and the problem
 * report's stay as they were: they are for whoever finds out why.)
 */
function Failed({ error, whole }: { error: Error; whole?: boolean }) {
  const { t } = useTranslation()
  return (
    <div className={whole ? 'flex min-h-screen items-center justify-center bg-paper p-4 text-ink' : 'flex min-w-0 flex-1 justify-center overflow-y-auto px-4 py-12'}>
      <div role="alert" className="h-fit w-full max-w-[34rem] rounded-14 border border-line bg-surface p-6">
        <h2 className="font-display text-[22px] font-semibold">{t('Something went wrong on this page.')}</h2>
        <p className="mt-1 text-sm leading-normal text-muted">{t('Reloading usually brings it back. If it keeps happening, the details below help whoever runs this instance find out why.')}</p>
        <div className="mt-5 flex flex-wrap gap-2.5">
          <button type="button" className={primaryButton} onClick={() => window.location.reload()}>{t('Reload')}</button>
          <button type="button" className={secondaryButton} onClick={() => window.history.back()}>{t('Go back')}</button>
        </div>
        <details className="mt-5 text-[13px] text-muted">
          <summary className="cursor-pointer font-semibold">{t('Details')}</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-normal text-ink-soft">{error.message || String(error)}</pre>
        </details>
      </div>
    </div>
  )
}

/** A page's own boundary: the layout around it stays, and going to another page clears it. */
export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return (
    <ErrorBoundary resetKey={pathname}>
      <TestThrow where="page" />
      {children}
    </ErrorBoundary>
  )
}

/** For the suites, in development only: `?test-throw=page` (or `app`) makes that boundary's content fail to draw. */
export function TestThrow({ where }: { where: 'app' | 'page' }) {
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('test-throw') === where) throw new Error(`A test of the error boundary (test-throw=${where}).`) // i18n-english: a development test
  return null
}
