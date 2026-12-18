import { useTranslation } from 'react-i18next'
import { languageOf } from '@slandr/shared'
import { chooseSignedOut, pickable, useAppLanguage } from '../../lib/appLanguage'
import { languageName } from '../../pages/account/Language'

/**
 * The language picker for someone signed out (0.9.20), at the foot of the sign-in, register and reset pages: kept on
 * this browser, and moved onto the account when they sign up or in (lib/appLanguage). Each language in its own name;
 * Beta where nobody fluent has read it yet; a language with no translation yet isn't listed, and with English alone
 * there's no picker.
 */
export function LanguagePicker() {
  const { t } = useTranslation()
  const shown = useAppLanguage()
  const codes = pickable()
  if (codes.length < 2) return null
  return (
    <label className="mt-4 flex min-h-11 max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[13px] text-muted">
      <span>{t('Language')}</span>
      <select value={shown} onChange={(e) => chooseSignedOut(e.target.value)}
        className="min-h-11 min-w-0 max-w-full rounded-lg border border-edge bg-surface px-2.5 text-[13px] text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        {codes.map((code) => {
          const beta = languageOf(code)?.status === 'beta'
          return (
            <option key={code} value={code} lang={code}>
              {languageName(code)}{beta ? ` · ${t('Beta')}` : ''}
            </option>
          )
        })}
      </select>
    </label>
  )
}
