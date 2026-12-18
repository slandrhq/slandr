import { useContext, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { UNSAFE_NavigationContext as NavigationContext } from 'react-router-dom'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { guardNavigator, keepEditing, leaveNow, useLeaveGuard } from '../../lib/leaveGuard'

/**
 * Around the app, inside its router: while a save bar is showing, going
 * anywhere else stops and asks (lib/leaveGuard.ts). The app's router is a
 * plain <BrowserRouter>, which has no blocker of its own (useBlocker needs a
 * data router), so everything under this is handed the router's navigator
 * with the question in front of it. With nothing unsaved it passes straight
 * through.
 */
export function LeaveGuard({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const router = useContext(NavigationContext)
  const guarded = useMemo(() => ({ ...router, navigator: guardNavigator(router.navigator) }), [router])
  // Not while a save is running: the person goes when it lands, and is asked if it fails
  const asking = useLeaveGuard((s) => !!s.pending && s.saving === 0)
  return (
    <NavigationContext.Provider value={guarded}>
      {children}
      {asking && createPortal(
        <ConfirmDialog title={t('Leave without saving?')} body={t('You have changes on this page that aren’t saved.')} cancel={t('Keep editing')} action={t('Leave without saving')} danger
          run={async () => leaveNow()} onClose={() => keepEditing()} />,
        document.body,
      )}
    </NavigationContext.Provider>
  )
}
