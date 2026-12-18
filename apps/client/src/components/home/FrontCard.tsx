import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { InstancePermissions } from '@slandr/shared'
import { useAboutPage, useAboutTitle, useAboutUpdated, useAboutWritten, useMustAcceptAbout } from '../../lib/about'
import { useInstancePermission } from '../../lib/instanceAccess'
import { shortDate } from '../../lib/clock'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { ScrollIcon } from '../layout/GettingStarted'
import { Card, row, rowAction } from './Card'
import type { HomeNews } from './registry'

/**
 * The Front page card (0.9.19, boards 19.0 to 19.2): the way to the instance's front page from Home, in place of the
 * pill that sat in the row at Home's foot. One row, the page's own title and what it holds, opening /about; while
 * there's a change its editors let everyone know about and you haven't read it, Updated in the pill's gradient, who
 * changed it and when, the change note, and Read it; while the rules wait for you (a change everyone accepts again,
 * or a provider sign-up that never accepted them), Read and accept, and a lock where its push arrow goes: it stays
 * on Home until you accept. Nothing written yet: whoever holds Edit the front page sees Write the front page, and
 * nobody else sees the card.
 */

/** Shown once the page is written, and to its editors while it isn't. Reads the instance's info alone: nothing to ask for. */
export function useFrontShowing() {
  const written = useAboutWritten()
  const canEdit = useInstancePermission(InstancePermissions.EDIT_ABOUT)
  return written || canEdit
}

/** The headline's phrase while there's news you haven't read; the rules waiting have the line under the headline instead. */
export function useFrontNews(): HomeNews | null {
  const { t } = useTranslation()
  const updated = useAboutUpdated()
  const mustAccept = useMustAcceptAbout()
  return updated && !mustAccept ? { first: t('The front page was updated'), inside: t('the front page was updated') } : null
}

// A row that isn't a link (its button is): the card's row without the pointer's bar
const still = 'flex min-h-[60px] items-center gap-3 border-t border-line px-4 py-2 text-ink md:px-5'
// Room under the row: the icon's 40 px and the gap past the card's own padding, so the box and the button line up with the words
const under = 'ml-[68px] mr-4 md:ml-[72px] md:mr-5'
const tile = (kind: 'plain' | 'hot' | 'dashed') => (
  <span aria-hidden="true" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-12 ${
    kind === 'hot' ? 'bg-accent text-on-accent' : kind === 'dashed' ? 'border-[1.5px] border-dashed border-faint text-muted' : 'bg-accent-soft text-accent-ink'}`}>
    <ScrollIcon size={20} />
  </span>
)
const chevron = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted"><path d="M9 6l6 6-6 6" /></svg>

/**
 * Updated, Rules changed: the pill's gradient (.about-news), with a dot for anyone who can't tell by colour. `short`: its
 * words under 420 px, where the long ones would push the card's title onto two lines.
 */
const tag = (words: string, short?: string) => (
  <span className="about-news flex h-6 shrink-0 items-center gap-1.5 rounded-pill px-2.5 text-xs font-bold">
    <span className="h-1.5 w-1.5 rounded-full bg-on-accent" aria-hidden="true" />
    {short ? <><span className="max-[419px]:hidden">{words}</span><span className="min-[420px]:hidden">{short}</span></> : words}
  </span>
)

export function FrontCard() {
  const title = useAboutTitle()
  const written = useAboutWritten()
  const canEdit = useInstancePermission(InstancePermissions.EDIT_ABOUT)
  const updated = useAboutUpdated()
  const mustAccept = useMustAcceptAbout()
  const acceptedBefore = useAuthStore((s) => s.user?.aboutAcceptedVersion != null)
  // The instance's name, or null while it isn't known (the sentence then says "this instance" whole)
  const name = useInstanceStore((s) => s.info?.name ?? null)
  const info = useInstanceStore((s) => s.info?.about)
  if (!written) return canEdit ? <WriteIt /> : null
  return <Written title={title} name={name} updated={updated} mustAccept={mustAccept} acceptedBefore={acceptedBefore} updatedAt={info?.updatedAt ?? null} />
}

function Written({ title, name, updated, mustAccept, acceptedBefore, updatedAt }: {
  title: string; name: string | null; updated: boolean; mustAccept: boolean; acceptedBefore: boolean; updatedAt: string | null
}) {
  const { t } = useTranslation()
  // Who let everyone know and their note come with the page itself
  const { page, failed } = useAboutPage()
  const changed = page?.updatedAt ?? updatedAt
  // What the page holds: with public servers (0.9.19), /about lists them too ("Welcome, rules, 4 public servers · Dec 12")
  const servers = page?.publicServers ?? 0
  const plain = servers
    ? `${t('Welcome, rules, {{count, number}} public servers', { count: servers, defaultValue_one: 'Welcome, rules, {{count, number}} public server' })}${changed ? ` · ${shortDate(changed)}` : ''}`
    : changed ? t('Welcome, rules and terms · changed {{date}}', { date: shortDate(changed) }) : t('Welcome, rules and terms')
  const newsAt = page?.newsAt
  const updatedLine = newsAt && (page?.newsBy ? t('Updated {{date}} by {{name}}', { date: shortDate(newsAt), name: page.newsBy }) : t('Updated {{date}}', { date: shortDate(newsAt) }))
  // Until the page comes, the row's bone: its line names the public servers, and the news its author and note
  const loading = !page && !failed

  if (mustAccept) {
    // A change everyone accepts again; or (a provider sign-up that skipped the box) rules never accepted
    return (
      <Card id="front" title={t('Front page')} locked={t('Stays while the rules wait for you')} act={acceptedBefore ? tag(t('Rules changed')) : tag(t('Accept to keep posting'), t('Accept to post'))} loading={loading} loadingLabel={t('Loading front page')} rows={1}>
        <div className={still}>
          {tile('hot')}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold">{title}</span>
            <span className="block truncate text-[13px] text-muted">{acceptedBefore && newsAt ? t('Accept to keep posting · changed {{date}}', { date: shortDate(newsAt) }) : plain}</span>
          </span>
        </div>
        <p className={`${under} mb-3.5 rounded-12 border border-accent/25 bg-accent-soft px-3.5 py-2.5 text-sm leading-normal`}>
          {acceptedBefore
            ? <Trans t={t}><strong>These changed since you accepted them.</strong> You can read everything until then; posting, reacting and attaching wait for it.</Trans>
            : name
              ? <Trans t={t}><strong>Accept {{ instance: name }}’s rules to post.</strong> You can still read everything.</Trans>
              : <Trans t={t}><strong>Accept this instance’s rules to post.</strong> You can still read everything.</Trans>}
        </p>
        <div className={`${under} mb-4 flex`}><Link to="/about" className={rowAction('primary')}>{t('Read and accept')}</Link></div>
      </Card>
    )
  }
  if (updated) {
    return (
      <Card id="front" title={t('Front page')} act={tag(t('Updated'))} loading={loading} loadingLabel={t('Loading front page')} rows={1}>
        <div className={still}>
          {tile('hot')}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold">{title}</span>
            <span className="block truncate text-[13px] text-muted">{updatedLine || plain}</span>
          </span>
        </div>
        {page?.changeNote && (
          <p className={`${under} mb-3.5 rounded-12 border border-accent/25 bg-accent-soft px-3.5 py-2.5 text-sm leading-normal`}><strong>{t('What changed:')}</strong> {page.changeNote}</p>
        )}
        <div className={`${under} mb-4 flex`}><Link to="/about" aria-label={t('Read it: {{title}}', { title })} className={rowAction('primary')}>{t('Read it')}</Link></div>
      </Card>
    )
  }
  return (
    <Card id="front" title={t('Front page')} loading={loading} loadingLabel={t('Loading front page')} rows={1}>
      <Link to="/about" className={row}>
        {tile('plain')}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{title}</span>
          <span className="block truncate text-[13px] text-muted">{plain}</span>
        </span>
        {chevron}
      </Link>
    </Card>
  )
}

/** Nothing written yet, for whoever holds Edit the front page: the way to write it, in the old pill's dashed look. */
function WriteIt() {
  const { t } = useTranslation()
  return (
    <Card id="front" title={t('Front page')}>
      <div className={still}>
        {tile('dashed')}
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Nothing written yet')}</span>
          <span className="block text-[13px] leading-snug text-muted">{t('The welcome, rules and terms everyone here reads and accepts')}</span>
        </span>
      </div>
      <p className={`${under} mb-3 text-sm leading-normal text-ink-soft`}><Trans t={t}>Only you and others who hold <strong>Edit the front page</strong> see this card until it’s written.</Trans></p>
      <div className={`${under} mb-4 flex`}>
        <Link to="/admin/about" className="relative flex h-11 shrink-0 items-center rounded-pill border border-dashed border-faint px-3.5 text-sm font-semibold text-ink no-underline hover:bg-hover md:h-9">{t('Write the front page')}</Link>
      </div>
    </Card>
  )
}
