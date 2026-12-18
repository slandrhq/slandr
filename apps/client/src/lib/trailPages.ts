import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import type { ProblemPageKind, ProblemTrailKind } from '@slandr/shared'
import { onPage, recordAction } from './actionTrail'
import { pageKind } from './problemDetails'

const SETTINGS = new Set<ProblemPageKind>(['account settings', 'server settings', 'channel settings'])
const actionFor = (page: ProblemPageKind): ProblemTrailKind => (page === 'channel' ? 'channel' : page === 'conversation' ? 'conversation' : SETTINGS.has(page) ? 'settings' : 'page')

// The address last put on the trail: a page drawn twice (React's checks in development, a re-render) is one visit
let last: string | null = null

/** Each page opened goes on the trail for Report a problem (0.9.19, part eleven): its kind, never its address. */
export function useTrailPages() {
  const { pathname } = useLocation()
  useEffect(() => {
    if (pathname === last) return
    last = pathname
    const page = pageKind(pathname)
    onPage(page)
    recordAction(actionFor(page), page)
  }, [pathname])
}
