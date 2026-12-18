import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PSEUDO_LANGUAGE, languageOf, type AccountLanguage } from '@slandr/shared'
import { authClient } from '../../lib/auth-client'
import { browserChoice, pickable, useAppLanguage } from '../../lib/appLanguage'
import { useAuthStore } from '../../stores/authStore'
import { choiceInput } from '../../components/ui/Choice'
import { BetaTag } from '../../components/ui/BetaTag'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'

/** A language's name in its own words, read in that language (its own `lang`) */
export const languageName = (code: string) => (code === PSEUDO_LANGUAGE ? 'Pseudo (for testing)' : languageOf(code)?.name ?? code)

/**
 * Your account → Language (0.9.20): the app's words, dates and numbers. "Same as this browser" first (the account
 * keeps no language: the browser's own among those this instance offers), then each language the instance offers in
 * its own name, Beta where nobody fluent has read it yet. A choice applies at once, here and in every open tab and
 * device (the account's socket), and is saved to the account. A language with no translation yet isn't listed until it
 * has one; the pseudo-language is offered only in a development build.
 */
export function LanguageSettings() {
  const { t } = useTranslation()
  const own = useAuthStore((s) => s.user?.language ?? null)
  const updateUser = useAuthStore((s) => s.updateUser)
  const shown = useAppLanguage()
  const [error, setError] = useState('')
  const browser = browserChoice()
  const codes = pickable()
  // A language the instance's Admins turned off after it was chosen (or one that has lost its translation): it isn't listed, and the browser's is used, so
  // "Same as this browser" is what's chosen now, with a line saying why
  const turnedOff = own !== null && !codes.includes(own)
  const following = own === null || turnedOff
  const choose = async (next: AccountLanguage | null) => {
    const before = own
    updateUser({ language: next }) // applies it right away (lib/appLanguage)
    setError('')
    const res = await authClient.updateUser({ language: next } as Parameters<typeof authClient.updateUser>[0])
    if (res.error) {
      updateUser({ language: before })
      setError(t('That didn’t save. Try again.'))
    }
  }
  const option = (value: string | null, key: string, label: JSX.Element, note: string | null) => {
    const on = value === null ? following : value === own
    return (
      <label key={key} className={`flex min-h-11 items-start gap-3 rounded-xl border px-3.5 py-2.5 ${on ? 'cursor-pointer border-accent bg-accent-soft' : 'cursor-pointer border-edge bg-panel hover:bg-hover'}`}>
        <input type="radio" name="language" checked={on} onChange={() => void choose(value as AccountLanguage | null)} className={`mt-px ${choiceInput}`} />
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-semibold">{label}</span>
          {note && <span className={`block text-[13px] leading-snug ${on ? 'text-ink-soft' : 'text-muted'}`}>{note}</span>}
        </span>
      </label>
    )
  }
  const anyBeta = codes.some((c) => languageOf(c)?.status === 'beta')

  return (
    <div className="flow-2">
      <PageHeader title={t('Language')} sub={t('The language of Slandr’s own words, dates and numbers. Saved to your account, so it follows you to every device. What people write stays as they wrote it.')} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      <section>
        {/* (the page's title says it: the group's name, for a screen reader) */}
        <h2 id="language-label" className={`sr-only ${sectionHeading}`}>{t('Language')}</h2>
        <div role="radiogroup" aria-labelledby="language-label" className="flex flex-col gap-2">
          {option(null, 'browser', <span>{t('Same as this browser ({{language}})', { language: languageName(browser) })}</span>,
            turnedOff ? t('Your Admins turned {{language}} off, so this browser’s language is used.', { language: languageName(own ?? '') }) : null)}
          {codes.map((code) => {
            const info = languageOf(code)
            return option(code, code,
              <><span lang={code} data-own="">{languageName(code)}</span>{info?.status === 'beta' && <BetaTag />}</>,
              code === PSEUDO_LANGUAGE ? t('Every phrase marked and accented, to find what was left in English. Only in development.') : null)
          })}
        </div>
        {anyBeta && <p className="mt-2.5 text-[13px] text-muted">{t('Beta: translated by machine and not yet checked by someone fluent. Tell your Admins what reads wrong.')}</p>}
        {following && <p className="mt-2.5 text-[13px] text-muted" aria-live="polite">{t('Following this browser, in {{language}} now.', { language: languageName(shown) })}</p>}
      </section>
    </div>
  )
}
