import i18n from 'i18next'
import { tk } from '@slandr/shared'
import type { UpdateState } from './desktop'

// This computer's words on the desktop app's updates (ThisComputer.tsx draws them; out here so a test can read them).

// The update checks (updater.js: 10 seconds after the start, then every six hours, to the one feed at slandr.dev/desktop
// whatever the instance, with no session since 1.0.0; the packages it names are on Slandr's releases on GitHub). The
// privacy notice under Legal notices: its words are the user's (1.0.0, D5), here and nowhere else in the client
export const UPDATER_NOTICE = tk('Updates come from slandr.dev and GitHub, whatever instance you use. Ten seconds after the app starts, and every six hours after that, this app asks slandr.dev/desktop, run by Candr Software LLC, whether there’s a newer version, and if there is, downloads it from Slandr’s releases on GitHub. Each check sends your IP address, whether you use Windows or Linux, and the app’s language setting (such as en-US). It sends no account, cookie or install ID. Candr Software uses the checks only to deliver updates and doesn’t log them; Cloudflare, which hosts slandr.dev for Candr Software, and GitHub may keep their own records. In this version, the checks can’t be turned off.')

/** Where to reinstall from when an update was refused: slandr.dev's download page for the built-in feed, otherwise the
 *  feed's own instance (a self-built app's). An app that names no feed host looks at slandr.dev. */
export function reinstallAddress(feedHost: string | null | undefined): string {
  const host = feedHost || 'slandr.dev'
  return host === 'slandr.dev' ? 'slandr.dev/app' : `${host}/settings/install`
}

/** One line on the update state. */
export function updateLine(u: UpdateState | null): string {
  if (!u) return ''
  const t = i18n.t.bind(i18n)
  // Minutes since the last check ("1 min ago" for one too: English has one form)
  const minutes = u.checkedAt ? Math.max(1, Math.round((Date.now() - u.checkedAt) / 60000)) : null
  // The update files were signed over 90 days ago (0.10.0 K10): a feed nobody keeps up shows
  const stale = u.stale != null && u.status !== 'error' ? ` ${t('Updates were last signed {{count}} days ago.', { count: u.stale })}` : ''
  switch (u.status) {
    case 'checking': return t('Looking for a new release…')
    case 'available': return `${t('{{version}} is out.', { version: u.version })}${stale}`
    case 'downloading': return `${t('Downloading {{version}}… {{progress}}%', { version: u.version, progress: u.progress ?? 0 })}${stale}`
    case 'ready': return `${t('{{version}} is downloaded and waiting for a restart.', { version: u.version })}${u.admin ? ` ${t('Windows asks you to allow it first, since Slandr is installed for everyone on this computer.')}` : ''}${stale}`
    case 'error': {
      // The update file was refused before anything was downloaded (0.10.0 K10): no way round it here. A reinstall helps
      // only with an unsigned file (it brings the new version by hand); an expired or older one is the folder's to fix
      if (u.unverified === 'expired') return t('The updates on offer were signed {{count}} days ago, longer ago than Slandr takes, so nothing was downloaded. If this computer’s date is wrong, set it right; if it’s right, the updates need signing again, and this app takes them once they are.', { count: u.stale ?? 0 })
      if (u.unverified === 'replayed' || u.unverified === 'older-than-app') return t('The update folder offered an older update than this app already has, so nothing was downloaded.')
      if (u.unverified) return t('This update isn’t signed by Slandr, so it wasn’t downloaded. If this keeps happening, reinstall from {{address}}.', { address: reinstallAddress(u.feedHost) })
      const error = u.error ?? t('unknown error')
      return minutes === null ? t('Couldn’t check for updates: {{error}}', { error }) : t('Couldn’t check for updates: {{error}} · checked {{count}} min ago', { error, count: minutes })
    }
    case 'none': return `${minutes === null ? t('Up to date') : t('Up to date · checked {{count}} min ago', { count: minutes })}${stale}`
    default: return t('Checks for a new release a little after each start, and every six hours.')
  }
}
