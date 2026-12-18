import { isAccountLanguage, LANGUAGES, PSEUDO_LANGUAGE, SOURCE_LANGUAGE, type AccountLanguage } from '@slandr/shared'
import { useSyncExternalStore } from 'react'
import { authClient } from './auth-client'
import { SIGNED_OUT_KEY, browserDefault, changeLanguage, defaultLanguage, hasCatalog, i18n, offeredLanguages, setOffered } from './i18n'
import { useAuthStore, type AuthUser } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'

/**
 * Which language the app is in (0.9.20), kept in step with what decides it: the account's choice (Account settings →
 * Language, live from the account's other tabs and devices by its socket), else what this browser chose signed out
 * (the picker under sign-in), else the browser's own among the languages the instance offers (Instance admin → Front
 * page), else the instance's, else English. lib/i18n.ts does the changing.
 */

/** Whether a language can be chosen here now: English and (in development) the pseudo-language always, the rest while offered */
export const canChoose = (code: string) => code === SOURCE_LANGUAGE || (code === PSEUDO_LANGUAGE ? import.meta.env.DEV : offeredLanguages().includes(code))

/** The languages a person is offered in a picker: those they can choose that have a translation (one with none isn't listed until it has), then the pseudo-language in a development build */
export const pickable = (): string[] => [...LANGUAGES.map((l) => l.code).filter((code) => canChoose(code) && hasCatalog(code)), ...(import.meta.env.DEV ? [PSEUDO_LANGUAGE] : [])]

/** The language the app is in: an account's choice while the instance offers it, else its browser's; signed out, the choice made here or the browser's */
export function languageFor(user: Pick<AuthUser, 'language'> | null): AccountLanguage {
  if (!user) return defaultLanguage()
  const own = user.language
  if (isAccountLanguage(own) && (own === PSEUDO_LANGUAGE || own === SOURCE_LANGUAGE || offeredLanguages().includes(own))) return own
  return browserDefault()
}

const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* private window, storage off */ } }

/** A choice made signed out, on this browser (the picker under sign-in): kept, and the app changed to it */
export function chooseSignedOut(code: string) {
  write(SIGNED_OUT_KEY, code)
  void changeLanguage(languageFor(null))
}

let started = false
/** From the first draw on: the app follows the account, the instance's languages, and the choice made here. */
export function followLanguage() {
  if (started) return
  started = true
  const apply = () => { void changeLanguage(languageFor(useAuthStore.getState().user)) }
  useInstanceStore.subscribe((s, before) => {
    if (!s.info || (s.info.languages === before.info?.languages && s.info.language === before.info?.language)) return
    setOffered(s.info.languages ?? LANGUAGES.map((l) => l.code), s.info.language ?? SOURCE_LANGUAGE)
    apply()
  })
  useAuthStore.subscribe((s, before) => {
    const user = s.user, was = before.user
    if (user && (!was || was.id !== user.id)) {
      // Signed in (or up) with a language chosen on this browser and none on the account: it goes onto the account
      const chosen = read(SIGNED_OUT_KEY)
      if (user.language == null && isAccountLanguage(chosen) && chosen !== PSEUDO_LANGUAGE && canChoose(chosen)) {
        useAuthStore.getState().updateUser({ language: chosen })
        void authClient.updateUser({ language: chosen } as Parameters<typeof authClient.updateUser>[0]).then((res) => { if (!res.error) write(SIGNED_OUT_KEY, null) })
        return
      }
    }
    // Signed out from an account with a language of its own: the sign-in page stays in it
    if (!user && was?.language && isAccountLanguage(was.language)) write(SIGNED_OUT_KEY, was.language)
    if (user?.language !== was?.language || !user !== !was) apply()
  })
  const info = useInstanceStore.getState().info
  if (info) setOffered(info.languages ?? LANGUAGES.map((l) => l.code), info.language ?? SOURCE_LANGUAGE)
  apply()
}

/** The language the app is drawn in now (redraws when it changes) */
export function useAppLanguage(): string {
  return useSyncExternalStore((tell) => { i18n.on('languageChanged', tell); return () => i18n.off('languageChanged', tell) }, () => i18n.language)
}

/** What "Same as this browser" is here now */
export const browserChoice = browserDefault
