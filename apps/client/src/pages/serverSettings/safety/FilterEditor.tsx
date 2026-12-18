import { useMemo, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { FILTER_ALLOWED_MAX, FILTER_WORDS_MAX, compileFilter, filterHit, type FilterAction, type FilterScope, type FilterView, type ReadyList } from '@slandr/shared'
import { api, ApiError } from '../../../lib/api'
import { useUnsaved, withoutAsking } from '../../../lib/leaveGuard'
import type { Channel, Role } from '../../../lib/types'
import { CheckboxInput } from '../../../components/ui/Checkbox'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../../components/ui/Modal'
import { ActionPicker, BackToSafety, ChannelPicker, RolePicker, Seg, WordsBox, card, doesText } from './parts'
import { PageHeader } from '../../../components/layout/SettingsPage'
import { formatNumber } from '../../../lib/clock'

const blank = (name: string): Omit<FilterView, 'id' | 'instance' | 'wordCount' | 'preset'> => ({
  name, words: [], allowed: [], loose: true, action: 'refuse', timeoutMinutes: 10, report: false, scope: 'all', channelIds: [], exemptRoleIds: [],
})

/**
 * A filter (0.9.12): its words, what happens to what they catch, where it
 * reads and whom it skips. A server's own, or one of the instance's (which
 * reads every server and every name, and skips nobody).
 */
export function FilterEditor({ mode, serverId, where, filter, list, roles = [], channels = [], back }: {
  mode: 'server' | 'instance'
  serverId?: string
  // "Workshop" or the instance's name
  where: string
  // null: a new one
  filter: FilterView | null
  // A new one started from a ready-made list
  list?: ReadyList | null
  roles?: Role[]
  channels?: Channel[]
  back: string
}) {
  const { t } = useTranslation('admin')
  const navigate = useNavigate()
  const base = mode === 'server' ? `/api/servers/${serverId}/filters` : '/api/instance/safety/filters'
  const [f, setF] = useState(() => (filter ? { ...filter } : blank(list?.name ?? '')))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [trying, setTrying] = useState('')
  const change = (c: Partial<typeof f>) => setF((now) => ({ ...now, ...c }))
  // Changed and not saved: leaving asks first, as a save bar does (0.9.18, 5d); a save or a delete goes back without asking
  const [first] = useState(() => JSON.stringify(f))
  useUnsaved(JSON.stringify(f) !== first)
  const hit = useMemo(() => (trying.trim() ? filterHit(compileFilter({ words: f.words, allowed: f.allowed, loose: f.loose }), trying) : null), [trying, f.words, f.allowed, f.loose])

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!f.name.trim()) return setError(t('Give the filter a name.'))
    setBusy(true)
    setError('')
    const body = { name: f.name, words: f.words, allowed: f.allowed, loose: f.loose, action: f.action, timeoutMinutes: f.timeoutMinutes, report: f.report, scope: f.scope, channelIds: f.channelIds, exemptRoleIds: f.exemptRoleIds }
    try {
      if (filter) await api.put(`${base}/${filter.id}`, body)
      else await api.post(base, { ...body, ...(list && { fromList: list.id }) })
      withoutAsking(() => navigate(back))
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Couldn’t save the filter.'))
    }
  }
  const remove = async () => {
    if (!filter) return
    setBusy(true)
    try {
      await api.delete(`${base}/${filter.id}`)
      withoutAsking(() => navigate(back))
    } catch (err) {
      setBusy(false)
      setDeleting(false)
      setError(err instanceof ApiError ? err.message : t('Couldn’t delete the filter.'))
    }
  }

  return (
    <form onSubmit={save}>
      <BackToSafety to={back} />
      <div className="mb-5 flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="min-w-[240px] flex-1">
          <label htmlFor="filter-name" className={labelClass}>{filter ? t('Filter') : list ? t('New filter, from “{{list}}”', { list: list.name }) : t('New filter')}</label>
          <input id="filter-name" value={f.name} maxLength={40} placeholder={t('What it’s for: Selling, Scam talk…')} onChange={(e) => change({ name: e.target.value })}
            className={`${inputClass} font-display !text-[22px] font-semibold`} />
        </div>
        <div className="flex flex-wrap gap-2.5">
          {filter && <button type="button" onClick={() => setDeleting(true)} className="inline-flex h-11 items-center rounded-pill px-3 text-[15px] font-semibold text-danger hover:bg-danger-soft">{t('Delete filter')}</button>}
          <button type="submit" disabled={busy} className={primaryButton}>{busy ? t('Saving…') : filter ? t('Save') : t('Add filter')}</button>
        </div>
      </div>
      <p className="mb-5 text-sm leading-normal text-muted">
        {mode === 'server'
          ? t('A filter of {{where}}. It reads messages and their edits, titles, polls, pages, events, nicknames and profiles, and the names of sounds, emoji and GIFs.', { where })
          : t('A filter of {{where}}. It reads every server here, and every name: accounts’ names too. It doesn’t read direct messages, and servers can’t see its words or switch it off.', { where })}
      </p>
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,470px)_minmax(0,1fr)] col-wide:!grid-cols-2">
        <section className={`${card} px-5 py-5`} aria-labelledby="words-heading">
          <div className="flex items-baseline gap-3">
            <h2 id="words-heading" className="flex-1 text-[19px] font-semibold">{t('Words and phrases')}</h2>
            <span className="text-[13px] text-muted">{list && !filter
              ? (f.words.length ? t('{{listed}} from the list, {{yours}} of yours', { listed: list.count, yours: f.words.length }) : t('{{count}} from the list', { count: list.count }))
              : t('{{used}} of {{max}}', { used: f.words.length, max: formatNumber(FILTER_WORDS_MAX) })}</span>
          </div>
          <div className="mt-3">
            <WordsBox id="filter-words" words={f.words} onChange={(words) => change({ words })} max={FILTER_WORDS_MAX} placeholder={list && !filter ? t('Add more of your own') : t('Add a word or phrase')} />
          </div>
          <p className="mt-2 text-[13px] leading-normal text-muted">
            <Trans t={t}>Whole words, any capitals. A * stands for any ending: <code className="font-mono">steam gift*</code> also catches “steam gifts”. Paste a list to add many at once, one to a line.</Trans>
          </p>
          <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm leading-normal">
            <CheckboxInput checked={f.loose} onChange={(e) => change({ loose: e.target.checked })} className="mt-0.5" />
            <span>
              <span className="font-semibold">{t('Catch dressed-up spellings too')}</span>
              <span className="block text-[13px] text-muted"><Trans t={t}>Spaced letters, numbers for letters, look-alike letters, letters held down: <code className="font-mono">f r e e nitro</code>, <code className="font-mono">fr33 n1tro</code>, <code className="font-mono">freeee nitro</code>.</Trans></span>
            </span>
          </label>
          <label htmlFor="filter-allowed" className={`${labelClass} mt-4`}>{t('Allowed all the same')}</label>
          <WordsBox id="filter-allowed" words={f.allowed} onChange={(allowed) => change({ allowed })} max={FILTER_ALLOWED_MAX} placeholder={t('Add one')} check={(w) => (w.length > 100 ? t('up to 100 characters.') : null)} />
          <p className="mt-2 text-[13px] text-muted">{t('A phrase that holds a filtered word and is fine. It goes through.')}</p>
          <div className="mt-4 border-t border-line pt-4">
            <label htmlFor="filter-try" className={labelClass}>{t('Try a message')}</label>
            <input id="filter-try" value={trying} onChange={(e) => setTrying(e.target.value)} placeholder={t('Type what someone might send')} className={inputClass} />
            {trying.trim() && (
              <p role="status" className={`mt-2.5 rounded-xl px-3.5 py-2.5 text-sm leading-normal ${hit ? 'bg-warn/10' : 'bg-selected'}`}>
                {hit
                  ? <>
                    {hit.dressed
                      ? <Trans t={t}><strong>Caught</strong>, as <code className="font-mono">{{ word: hit.word }}</code>, through the dressed-up spelling.</Trans>
                      : <Trans t={t}><strong>Caught</strong>, as <code className="font-mono">{{ word: hit.word }}</code>.</Trans>}
                    {' '}{f.action === 'report' ? t('It would be posted, and reported.') : f.action === 'hold' ? t('It would be held for a moderator.') : f.action === 'timeout' ? t('It would be refused, with a timeout.') : t('It would be refused.')}
                  </>
                  : list && !filter ? t('None of your own words catch it. The list’s words are checked once the filter is added.') : t('Not caught: it would be posted.')}
              </p>
            )}
          </div>
        </section>

        <div className="space-y-5">
          <section className={`${card} px-5 py-5`}>
            <h2 id="does-heading" className="text-[19px] font-semibold">{t('What happens')}</h2>
            <ActionPicker id="does-heading" action={f.action} timeoutMinutes={f.timeoutMinutes} report={f.report}
              onChange={(c) => change(c as { action?: FilterAction; timeoutMinutes?: number; report?: boolean })}
              holdText={mode === 'instance' ? t('It waits for the moderators of the server it was sent in. Admins don’t review servers’ messages. A name, a title or a poll can’t wait, so those are refused.') : undefined} />
          </section>
          {mode === 'server' && (
            <section className={`${card} px-5 py-5`}>
              <h2 id="where-heading" className="text-[19px] font-semibold">{t('Where, and who it skips')}</h2>
              <div className="mt-3">
                <Seg<FilterScope> labelledBy="where-heading" value={f.scope} onChange={(scope) => change({ scope })} options={[['all', t('Every channel')], ['only', t('Only these')], ['except', t('All but these')]]} />
              </div>
              {f.scope !== 'all' && (
                <div className="mt-3"><ChannelPicker label={f.scope === 'only' ? t('The channels it reads') : t('The channels it leaves alone')} channels={channels} value={f.channelIds} onChange={(channelIds) => change({ channelIds })} /></div>
              )}
              <p className="mt-2 text-[13px] leading-normal text-muted">{t('Names, nicknames and profiles belong to no channel. They are read when the filter covers every channel.')}</p>
              <div id="skips-heading" className={`${labelClass} mt-4`}>{t('Roles it skips')}</div>
              <RolePicker label={t('Roles it skips')} roles={roles} value={f.exemptRoleIds} onChange={(exemptRoleIds) => change({ exemptRoleIds })} />
              <p className="mt-2 text-[13px] leading-normal text-muted">{t('Nobody is skipped unless a role is named here: moderators and the Principal are read like everyone else.')}</p>
            </section>
          )}
        </div>
      </div>

      {deleting && filter && (
        <Modal title={t('Delete “{{filter}}”?', { filter: filter.name })} onClose={() => setDeleting(false)}>
          <p className="text-[15px] leading-normal text-muted">{mode === 'server'
            ? t('Its {{count}} words can be written in {{where}} again from now on. What it held for a moderator still waits in Reports.', { count: filter.wordCount, where, defaultValue_one: 'Its word can be written in {{where}} again from now on. What it held for a moderator still waits in Reports.' })
            : t('Its {{count}} words can be written in every server again from now on. What it held for a moderator still waits in Reports.', { count: filter.wordCount, defaultValue_one: 'Its word can be written in every server again from now on. What it held for a moderator still waits in Reports.' })}</p>
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" className={secondaryButton} onClick={() => setDeleting(false)}>{t('Cancel')}</button>
            <button type="button" disabled={busy} onClick={() => void remove()} className={dangerButton}>{t('Delete filter')}</button>
          </div>
        </Modal>
      )}
    </form>
  )
}

/** One of the instance's filters, as a server sees it: that it applies, and what it does; not its words. */
export function InstanceFilterView({ filter, instance, where, back }: { filter: FilterView; instance: string; where: string; back: string }) {
  const { t } = useTranslation('admin')
  const row = 'flex min-h-[64px] items-center gap-4 border-t border-line py-2.5'
  return (
    <div className="max-w-[720px]">
      <BackToSafety to={back} />
      <PageHeader onPhone title={filter.name} sub={t('A filter of {{instance}}, applying in {{where}}.', { instance, where })} />
      <section className={`${card} px-6 py-5`}>
        <div className="flex items-start gap-3">
          <svg className="mt-1 shrink-0 text-muted" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          <div>
            <h2 className="text-[19px] font-semibold">{t('{{instance}} keeps this filter', { instance })}</h2>
            <p className="mt-1.5 text-[15px] leading-relaxed text-ink-soft">{t('Its Admins chose the words, and the filter applies in every server here. A server can’t change it or switch it off, and it adds to {{where}}’s own filters without replacing any.', { where })}</p>
          </div>
        </div>
        <div className={`${row} mt-4`}><div className="flex-1"><div className="text-[15px] font-semibold">{t('Words')}</div><div className="text-[13px] text-muted">{t('{{words}}. The list isn’t shown to servers.', { words: formatNumber(filter.wordCount) })}</div></div></div>
        <div className={row}><div className="flex-1"><div className="text-[15px] font-semibold">{t('What happens')}</div><div className="text-[13px] text-muted">{t('{{what}}.', { what: doesText(filter) })}</div></div></div>
        <div className={row}><div className="flex-1"><div className="text-[15px] font-semibold">{t('Where, and who it skips')}</div><div className="text-[13px] text-muted">{t('Every channel of every server, and every name. Nobody is skipped.')}</div></div></div>
        <div className={row}><div className="flex-1"><div className="text-[15px] font-semibold">{t('Something caught by mistake?')}</div><div className="text-[13px] text-muted">{t('Tell {{instance}}’s Admins. They can allow a phrase for everyone.', { instance })}</div></div></div>
      </section>
    </div>
  )
}
