import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { InstancePermissions, LANGUAGES, SOURCE_LANGUAGE, type InstanceInfo } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { hasCatalog } from '../../lib/i18n'
import { useInstancePermission } from '../../lib/instanceAccess'
import { useInstanceStore } from '../../stores/instanceStore'
import { languageName } from '../../pages/account/Language'
import { BetaTag } from '../ui/BetaTag'
import { CheckboxInput } from '../ui/Checkbox'
import { sectionHeading, sectionLead } from '../layout/SettingsPage'

/**
 * Instance admin → Front page → Language (0.9.20): the front page's language (the public pages, emails to someone who
 * chose none, and the fallback for anyone whose browser asks for one not offered) and the languages people can choose,
 * all on to start with, Beta ones marked. English can't be turned off (Slandr is written in it), nor can the front
 * page's own language. Each change is saved at once, as the front page's switch is (Edit the front page).
 */
export function LanguagesSection() {
  const { t } = useTranslation('admin')
  const host = window.location.host
  const canEdit = useInstancePermission(InstancePermissions.EDIT_ABOUT)
  const info = useInstanceStore((s) => s.info)
  const setInstance = useInstanceStore((s) => s.set)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!info) return null
  const language = info.language ?? SOURCE_LANGUAGE
  const offered = info.languages ?? LANGUAGES.map((l) => l.code)

  const save = async (change: { language?: string; languages?: string[] }) => {
    setBusy(true)
    setError('')
    try {
      const saved = await api.put<{ language: string; languages: string[] }>('/api/instance/language', change)
      setInstance({ ...useInstanceStore.getState().info!, ...saved } as InstanceInfo)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  const toggle = (code: string, on: boolean) => void save({ languages: on ? [...offered, code] : offered.filter((c) => c !== code) })

  return (
    <section aria-labelledby="language-h" className="mt-8 border-t border-line pt-7">
      <h2 id="language-h" className={`mb-1 ${sectionHeading}`}>{t('Language')}</h2>
      <p className={`mb-4 ${sectionLead}`}>{t('Everyone chooses their own under Your account → Language, or gets their browser’s. What people write stays as they wrote it, and so does what you write here.')}</p>
      {!canEdit && <p className="mb-3 text-sm text-ink-soft">{t('Changing this needs Edit the front page.')}</p>}

      <div className="flex flex-col gap-1.5 border-t border-line py-4 md:flex-row md:items-start md:gap-6">
        <div className="min-w-0 flex-1">
          <label htmlFor="front-language" className="text-[15px] font-semibold">{t('The front page’s language')}</label>
          <p id="front-language-hint" className="mt-[3px] text-[13px] leading-normal text-muted">{t('For the public pages at {{host}}, emails to people who haven’t chosen a language, and anyone whose browser asks for one not offered here.', { host })}</p>
        </div>
        <select id="front-language" aria-describedby="front-language-hint" value={language} disabled={!canEdit || busy} onChange={(e) => void save({ language: e.target.value })}
          className="h-11 shrink-0 rounded-12 border border-edge bg-surface pl-3.5 pr-8 text-sm font-medium text-ink md:h-10">
          {offered.map((code) => <option key={code} value={code} lang={code} disabled={!hasCatalog(code)}>{languageName(code)}</option>)}
        </select>
      </div>

      <div role="group" aria-labelledby="languages-h" aria-describedby="languages-about" className="border-t border-line pt-4">
        <h3 id="languages-h" className="mb-[3px] text-[15px] font-semibold">{t('Languages people can choose')}</h3>
        <p id="languages-about" className="mb-3 text-[13px] leading-normal text-muted">{t('All of them to start with. Turned off, a language leaves the pickers, and anyone who had chosen it gets their browser’s again.')}</p>
        <div className="flex flex-col">
          {LANGUAGES.map((l) => {
            const source = l.code === SOURCE_LANGUAGE
            const own = l.code === language
            const on = source || offered.includes(l.code)
            const note = source ? t('Always: Slandr is written in it.') : own ? t('The front page’s language: choose another above to turn it off.') : !hasCatalog(l.code) ? t('Not translated yet: people can choose it once it is.') : null
            return (
              <div key={l.code} className="flex min-h-11 items-start gap-3 py-1.5">
                <CheckboxInput id={`language-${l.code}`} checked={on} disabled={!canEdit || busy || source || own} onChange={(e) => toggle(l.code, e.target.checked)}
                  aria-describedby={note ? `language-${l.code}-note` : undefined} className="mt-0.5" />
                <div className="min-w-0 text-[15px] leading-normal">
                  <label htmlFor={`language-${l.code}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span lang={l.code} data-own="">{l.name}</span>{l.status === 'beta' && <BetaTag />}
                  </label>
                  {note && <p id={`language-${l.code}-note`} className="text-[13px] text-muted">{note}</p>}
                </div>
              </div>
            )
          })}
        </div>
        {LANGUAGES.some((l) => l.status === 'beta') && <p className="mt-2 text-[13px] leading-normal text-muted">{t('Beta: translated by machine and not yet checked by someone fluent. People see the mark beside it when they choose.')}</p>}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </section>
  )
}
