import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AboutPage, PrivacyNotice } from '@slandr/shared'
import { api } from './api'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'

// The front page (0.7.2 as About <instance>, renamed in 0.9.18): the welcome,
// rules, terms and news its editors write. Anyone can read it; people accept
// a version of it, and can't post until they've accepted the current one.
// The server checks too. Its address (/about), the API's routes and these
// hooks' names keep "about", so links and programs keep working.

/** "kestrel.lan’s front page" */
export function useAboutTitle() {
  const { t } = useTranslation()
  const name = useInstanceStore((s) => s.info?.name)
  return name ? t('{{instance}}’s front page', { instance: name }) : t('This instance’s front page')
}

export function useAboutWritten() {
  return useInstanceStore((s) => !!s.info?.about.written)
}

/** Whether you must accept the page before posting. */
export function useMustAcceptAbout() {
  const about = useInstanceStore((s) => s.info?.about)
  const accepted = useAuthStore((s) => s.user?.aboutAcceptedVersion)
  const signedIn = useAuthStore((s) => !!s.user)
  return signedIn && !!about?.written && (accepted ?? -1) < about.version
}

/** Whether the Front page card says Updated: a change editors let everyone know about, unread by you. */
export function useAboutUpdated() {
  const about = useInstanceStore((s) => s.info?.about)
  const seenAt = useAuthStore((s) => s.user?.aboutSeenAt)
  if (!about?.written || !about.newsAt) return false
  return !seenAt || new Date(seenAt) < new Date(about.newsAt)
}

/** The page itself, loaded when shown and again when it changes. */
export function useAboutPage() {
  // Asked again whenever the instance's info arrives anew (0.9.19): a save (its version, news, date), and a server going
  // public or private, which the server announces so the page's count of public servers keeps up
  const key = useInstanceStore((s) => s.info)
  const [page, setPage] = useState<AboutPage | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api.get<{ about: AboutPage }>('/api/instance/about')
      .then(({ about }) => { if (live) { setPage(about); setFailed(false) } })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [key])
  return { page, setPage, failed }
}

type Mine = { aboutAcceptedVersion: number | null; aboutSeenAt: string }

/** Accept the version you read, and (1.0.0) the revision: a quiet save made while you read it is refused too (409). */
export async function acceptAbout(version: number, revision?: number | null) {
  const mine = await api.post<Mine>('/api/instance/about/accept', { version, ...(revision && { revision }) })
  useAuthStore.getState().updateUser(mine)
}

/** You've read it: the Front page card stops saying Updated. */
export function markAboutSeen() {
  const now = new Date().toISOString()
  useAuthStore.getState().updateUser({ aboutSeenAt: now })
  api.send('/api/instance/about/seen').catch(() => undefined)
}

// ------------------------------------------------------------------
// The privacy notice and the record of the exact text (1.0.0)
// ------------------------------------------------------------------

export function usePrivacyWritten() {
  return useInstanceStore((s) => !!s.info?.privacy?.written)
}

/** The privacy notice itself, loaded when shown and again when the instance's info arrives anew (a save). */
export function usePrivacyNotice() {
  const key = useInstanceStore((s) => s.info)
  const [notice, setNotice] = useState<PrivacyNotice | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api.get<{ privacy: PrivacyNotice }>('/api/instance/privacy')
      .then(({ privacy }) => { if (live) { setNotice(privacy); setFailed(false) } })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [key])
  return { notice, failed }
}

/**
 * What a sign-up shows and sends (1.0.0): whether the front page must be accepted (the box) and whether the privacy
 * notice is shown, and the box's state. The box counts as ticked only for the texts it was ticked for: a save that
 * reaches this tab meanwhile unticks it. A sign-up sends the revisions the page showed; the server refuses one that's no
 * longer current (ABOUT_CHANGED, PRIVACY_CHANGED), and `changed` then loads the new ones.
 */
export function useSignUpTerms() {
  const about = useInstanceStore((s) => s.info?.about)
  const privacy = useInstanceStore((s) => s.info?.privacy)
  const mustAccept = !!about?.written
  const showsPrivacy = !!privacy?.written
  const aboutRevision = mustAccept ? about?.revision ?? null : null
  // (0 when the page showed none, fix round 1: a notice first written while it's open is refused, as a changed one is)
  const privacyRevision = showsPrivacy ? privacy?.revision ?? null : privacy ? 0 : null
  const key = `${aboutRevision}:${privacyRevision}`
  const [tickedFor, setTickedFor] = useState<string | null>(null)
  const accepted = tickedFor === key
  return {
    mustAccept,
    showsPrivacy,
    accepted,
    setAccepted: (on: boolean) => setTickedFor(on ? key : null),
    /** The sign-up body's part, and the provider sign-in state's */
    sent: {
      ...(mustAccept && { acceptAbout: accepted }),
      ...(mustAccept && accepted && aboutRevision && { aboutRevision }),
      ...(privacyRevision != null && { privacyRevision }),
    } as { acceptAbout?: boolean; aboutRevision?: number; privacyRevision?: number },
  }
}

/** The codes of a sign-up refused because a text changed while the page showed it (1.0.0). */
export const TERMS_CHANGED = new Set(['ABOUT_CHANGED', 'PRIVACY_CHANGED'])

/** After such a refusal: the instance's info again, so the page shows (and the box names) the new texts. */
export function termsChanged() {
  return useInstanceStore.getState().refresh().catch(() => undefined)
}
