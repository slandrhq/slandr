import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { InstancePermissions, LINK_SITES_MAX, hasInstanceAccess, normalizeSite, tk, type FilterAction, type LinkRules, type SafetySettings } from '@slandr/shared'
import { ApiError } from '../../../lib/api'
import type { Channel, Role } from '../../../lib/types'
import { CheckboxInput } from '../../../components/ui/Checkbox'
import { Select } from '../../../components/ui/Select'
import { Switch } from '../../../components/ui/Switch'
import { labelClass } from '../../../components/ui/Modal'
import { PageHeader, SaveBar } from '../../../components/layout/SettingsPage'
import { timeAgo } from '../../../lib/time'
import { useAuthStore } from '../../../stores/authStore'
import { BackToSafety, ChannelPicker, RolePicker, Seg, WordsBox, card, timeoutOptions } from './parts'

const LINK_ANSWERS: [FilterAction, string][] = [['refuse', tk('Refuse it')], ['timeout', tk('Refuse it and time out')], ['hold', tk('Hold it for a moderator')], ['report', tk('Let it through and report it')]]

/** Link rules (0.9.12): which links can be posted in a server, and what happens to one that can't. */
export function LinksPage({ serverName, instance, settings, roles, channels, back, save }: {
  serverName: string; instance: string; settings: SafetySettings; roles: Role[]; channels: Channel[]; back: string
  save: (changes: { links: LinkRules }) => Promise<void>
}) {
  const { t } = useTranslation('admin')
  const [l, setL] = useState<LinkRules>(settings.links)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const change = (c: Partial<LinkRules>) => { setL((now) => ({ ...now, ...c })); setSaved(false) }
  const dirty = JSON.stringify(l) !== JSON.stringify(settings.links)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    setBusy(true)
    setError('')
    try { await save({ links: l }); setSaved(true) } catch (err) { setError(err instanceof ApiError ? err.message : t('Couldn’t save.')) } finally { setBusy(false) }
  }
  const scam = settings.scamList
  // The instance's scam list is Control panel → Safety's, which takes Manage safety: whoever holds it is shown the way
  // there, anyone else whom to ask
  const keepsSafety = useAuthStore((s) => hasInstanceAccess(s.instance, InstancePermissions.MANAGE_SAFETY))
  const refuses = l.action === 'refuse' || l.action === 'timeout'
  const row = 'flex items-start gap-4 border-t border-line py-3.5 first:border-t-0'
  return (
    <form id="safety-links" onSubmit={submit}>
      <BackToSafety to={back} />
      <PageHeader onPhone title={t('Links')} sub={t('Which links can be posted in {{server}}. A link is anything that would open a site, with or without https, and written out as “bit-barn dot example” too.', { server: serverName })} />
      <SaveBar form="safety-links" dirty={dirty} busy={busy} saved={saved} error={error || undefined}
        onUndo={() => { setL(settings.links); setSaved(false); setError('') }} />

      <section className={`${card} mb-4 px-6 py-1`} aria-label={t('Link rules')}>
        <div className={row}>
          <div className="min-w-0 flex-1"><div id="link-invites" className="text-[15px] font-semibold">{t('Invites to other servers')}</div>
            <p className="text-[13px] leading-normal text-muted">{t('An invite to another server, on {{instance}} or on any other instance, isn’t posted. An invite to {{server}} always is.', { instance, server: serverName })}</p></div>
          <Switch labelledBy="link-invites" on={l.invites} onChange={(invites) => change({ invites })} />
        </div>
        <div className={row}>
          <div className="min-w-0 flex-1"><div id="link-scam" className="text-[15px] font-semibold">{t('Known scam sites')}</div>
            <p className="text-[13px] leading-normal text-muted">
              {scam
                ? scam.fetchedAt
                  ? t('Sites on {{instance}}’s list aren’t posted: {{count, number}} of them, last updated {{when}}. The sender is told why, and the moderators hear of it.', { instance, count: scam.count, when: timeAgo(scam.fetchedAt) })
                  : t('Sites on {{instance}}’s list aren’t posted: {{count, number}} of them. The sender is told why, and the moderators hear of it.', { instance, count: scam.count })
                : keepsSafety
                  ? <Trans t={t}>{{ instance }} keeps no list of scam sites, so there is nothing to check against. You can add one in <Link to="/admin/safety#inst-scam" className="font-semibold text-accent">Control panel → Safety</Link>.</Trans>
                  : t('{{instance}} keeps no list of scam sites, so there is nothing to check against. Ask an Admin of {{instance}} to add one.', { instance })}
            </p></div>
          <Switch labelledBy="link-scam" on={!!scam && l.scam} disabled={!scam} onChange={(on) => change({ scam: on })} />
        </div>
        <div className={row}>
          <div className="min-w-0 flex-1">
            <div id="link-sites" className="text-[15px] font-semibold">{t('Which sites')}</div>
            <p className="mb-2.5 text-[13px] leading-normal text-muted">
              {l.sites === 'any' ? t('Any site can be linked to, unless a rule above or a filter catches it.') : l.sites === 'only' ? t('Only links to these sites are posted. Everything else breaks the rule.') : t('Links to these sites aren’t posted. Everything else is fine.')}
            </p>
            <Seg labelledBy="link-sites" value={l.sites} onChange={(sites) => change({ sites })} options={[['any', t('Any site')], ['only', t('Only the ones named')], ['except', t('All but the ones named')]]} />
            {l.sites !== 'any' && (
              <div className="mt-3">
                <WordsBox id="link-site-list" mono words={l.siteList} max={LINK_SITES_MAX} placeholder={t('Add a site: example.com')}
                  onChange={(list) => change({ siteList: [...new Set(list.map((s) => normalizeSite(s) ?? s))] })}
                  check={(w) => (normalizeSite(w) ? null : t('that isn’t a site. Write it like example.com.'))} />
                <p className="mt-2 text-[13px] text-muted"><Trans t={t}>A site covers its pages and the names under it: <code className="font-mono">youtube.com</code> lets <code className="font-mono">music.youtube.com</code> through. Links to {{ instance }} itself always pass.</Trans></p>
              </div>
            )}
          </div>
        </div>
        <div className={row}>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold">{t('Channels that take no links')}</div>
            <p className="mb-2.5 text-[13px] text-muted">{t('Not one, from anyone the rules read.')}</p>
            <ChannelPicker label={t('Channels that take no links')} channels={channels} value={l.noLinkChannelIds} onChange={(noLinkChannelIds) => change({ noLinkChannelIds })} />
          </div>
        </div>
      </section>

      <section className={`${card} px-6 py-5`}>
        <h2 id="link-does" className="text-[19px] font-semibold">{t('When a link breaks a rule')}</h2>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
          <Seg labelledBy="link-does" value={l.action} onChange={(action) => change({ action })} options={LINK_ANSWERS.map(([v, text]) => [v, t(text)])} />
          {l.action === 'timeout' && (
            <Select label={t('How long the timeout is')} value={l.timeoutMinutes} onChange={(m) => change({ timeoutMinutes: m })} options={timeoutOptions()} />
          )}
          <label className={`flex items-center gap-2 text-sm ${refuses ? 'cursor-pointer' : 'text-muted'}`}>
            <CheckboxInput checked={refuses && l.report} disabled={!refuses} onChange={(e) => change({ report: e.target.checked })} />{t('Also report it')}
          </label>
        </div>
        <p className="mt-2 text-[13px] text-muted">{t('A known scam site is always refused and reported, whatever is chosen here.')}</p>
        <div className={`${labelClass} mt-4`}>{t('Roles the rules skip')}</div>
        <RolePicker label={t('Roles the rules skip')} roles={roles} value={l.exemptRoleIds} onChange={(exemptRoleIds) => change({ exemptRoleIds })} />
        <p className="mt-2 text-[13px] text-muted">{t('Skipped roles still can’t post a known scam site. Webhooks and bots follow the rules like people do.')}</p>
      </section>
    </form>
  )
}
