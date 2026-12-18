import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { ABOUT_MAX_LENGTH, DASHBOARD_WORD, InstancePermissions, SOURCE_URL_MAX, isSourceAddress, tk, type AboutPage, type InstanceInfo, type InstanceSearch, type InstanceSource } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Checkbox } from '../../components/ui/Checkbox'
import { Document } from '../../components/ui/Document'
import { inputClass, secondaryButton } from '../../components/ui/Modal'
import { Switch } from '../../components/ui/Switch'
import { Mark } from '../../components/brand/Logo'
import { SaveBar, sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { LanguagesSection } from '../../components/admin/LanguagesSection'
import { HistorySection, PrivacySection, usePrivacyDraft } from '../../components/admin/FrontPageRecord'
import { PreviewImageField, SearchWords, SharePreview, newBadge, readVerification, usePickedUrl, type PendingImage } from '../../components/admin/SearchSharing'
import { api, ApiError } from '../../lib/api'
import { useAboutPage } from '../../lib/about'
import { useInstancePermission } from '../../lib/instanceAccess'
import { useDesktop } from '../../lib/media'
import { useInstanceStore } from '../../stores/instanceStore'
import { shortDateTime } from '../../lib/clock'

const ABOUT_STARTER = tk(`## Rules

1. **Be kind.** Disagree with ideas, not with people.
2. **Report problems** with *Report* on a message or profile.

## Terms

- What you post is kept on this server so the people you send it to can read it.
`)

// Names of other companies' tools, never translated
const GOOGLE_CONSOLE = 'Google Search Console' // i18n-english: a product's name
const BING_TOOLS = 'Bing Webmaster Tools' // i18n-english: a product's name
const NOINDEX = 'noindex' // i18n-english: the tag's own word, as search engines read it

const ExternalIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg>

/** The search words as typed (the saved ones until changed) */
interface Words { title: string; description: string; google: string; bing: string }
const wordsOf = (s: InstanceSearch): Words => ({ title: s.title ?? '', description: s.description ?? '', google: s.google ?? '', bing: s.bing ?? '' })

/**
 * /admin/about: the Front page (About until 0.9.18; the address and the API keep "about"). What a visitor sees before
 * signing in and how the page shows in search: the switch that shows it (moved from Servers; Manage access), the
 * welcome, rules and terms (6.13: Markdown beside its preview, Write and Preview on phones; saving can let everyone
 * know or ask everyone to accept it again), and Search and sharing last (Edit the front page for the words, picture
 * and codes, Manage access for keeping the instance out of search engines). One save for the page; the switch acts
 * at once, as switches do elsewhere.
 */
export default function AdminAbout() {
  const { t } = useTranslation('admin')
  const desktop = useDesktop()
  const host = window.location.host
  const canEdit = useInstancePermission(InstancePermissions.EDIT_ABOUT)
  const canManage = useInstancePermission(InstancePermissions.MANAGE_ACCESS)
  const info = useInstanceStore((s) => s.info)
  const setInstance = useInstanceStore((s) => s.set)
  const { page, setPage, failed } = useAboutPage()
  // The privacy notice (1.0.0), saved with the page's one Save
  const privacy = usePrivacyDraft()
  const [body, setBody] = useState<string | null>(null)
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [tell, setTell] = useState(false)
  const [again, setAgain] = useState(false)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  // Search and sharing (0.9.18)
  const [search, setSearch] = useState<InstanceSearch | null>(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const [words, setWords] = useState<Words | null>(null)
  const [hidden, setHidden] = useState<boolean | null>(null)
  const [image, setImage] = useState<PendingImage>({ kind: 'saved' })
  const [touched, setTouched] = useState<{ google?: boolean; bing?: boolean }>({})
  const [switching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState('')
  usePickedUrl(image)
  // Where this instance's Admins publish its source (1.0.0): saved with the page's one Save, with Manage access
  const [source, setSource] = useState<InstanceSource | null>(null)
  const [sourceDraft, setSourceDraft] = useState<string | null>(null)
  useEffect(() => {
    api.get<{ source: InstanceSource }>('/api/instance/source')
      .then(({ source: s }) => { setSource(s); setSourceDraft((typed) => typed ?? s.sourceUrl ?? '') })
      .catch(() => undefined)
  }, [])
  const sourceText = (sourceDraft ?? '').trim()
  const sourceChanged = source !== null && sourceText !== (source.sourceUrl ?? '')
  // (the server keeps it as the URL reads it, which may be longer: a name beyond ASCII is spelled out, fix round 3)
  const sourceHref = sourceText && isSourceAddress(sourceText) ? new URL(sourceText).href : ''
  const sourceError = !sourceText ? null : sourceText.length > SOURCE_URL_MAX ? t('Keep it under {{max, number}} characters', { max: SOURCE_URL_MAX })
    : !isSourceAddress(sourceText) ? t('Give a web address that starts with https:// or http://')
      : sourceHref.length > SOURCE_URL_MAX ? t('Written out as a web address, it is {{length, number}} characters: keep it under {{max, number}}', { length: sourceHref.length, max: SOURCE_URL_MAX }) : null

  const loadSearch = () => api.get<{ search: InstanceSearch }>('/api/instance/search')
    .then(({ search: s }) => { setSearch(s); setSearchFailed(false) })
    .catch(() => setSearchFailed(true))
  useEffect(() => { void loadSearch() }, [])
  // The text arrives once; after that it's yours until you save.
  useEffect(() => { if (page) setBody((typed) => typed ?? page.body) }, [page])
  useEffect(() => { if (search) { setWords((typed) => typed ?? wordsOf(search)); setHidden((typed) => typed ?? search.hidden) } }, [search])
  const text = body ?? ''
  const w = words ?? { title: '', description: '', google: '', bing: '' }
  const aboutChanged = page !== null && text !== page.body
  const tooLong = text.length > ABOUT_MAX_LENGTH
  const savedWords = search ? wordsOf(search) : null
  const wordsChanged = !!savedWords && (['title', 'description', 'google', 'bing'] as const).some((k) => w[k].trim() !== savedWords[k].trim())
  const hiddenChanged = search !== null && hidden !== null && hidden !== search.hidden
  const imageChanged = image.kind !== 'saved'
  const google = readVerification(w.google, 'Google')
  const bing = readVerification(w.bing, 'Bing')
  const badCode = 'error' in google ? 'Google' : 'error' in bing ? 'Bing' : null
  const dirty = aboutChanged || tell || again || wordsChanged || hiddenChanged || imageChanged || privacy.changed || sourceChanged

  // The front page shows while the switch is on, public servers are allowed, and one is public
  const publicServersOn = info?.publicServers !== false
  const landing = info?.landingPage !== false
  const servers = search?.publicServers ?? 0
  const showing = landing && publicServersOn && servers > 0
  // Open the front page (0.9.19: on phones too): the page a visitor gets, which exists, switch or no switch, once there's a
  // server to list on it. `servers` is the page's own test (landingHtml lists the public servers as a visitor gets them, age-
  // restricted ones left out, and answers 404 with none), so with only age-restricted ones public there's no page either.
  // Until then a reason in its place, not a link to a page that isn't there
  const openable = servers > 0
  const openReason = search === null ? null : !publicServersOn ? t('Nothing to open yet: public servers are off.')
    : info?.hasPublicServers ? t('Nothing to open yet: the public servers are all age-restricted, which the front page leaves out.')
      : t('Nothing to open yet: the front page shows once a server is public.')
  const switchReason = !canManage ? t('Changing this needs Manage access.')
    : !publicServersOn ? t('Public servers are off in Control panel → Servers, so there’s nothing to show.') : null
  const setLanding = async (on: boolean) => {
    setSwitching(true)
    setSwitchError('')
    try {
      const { instance } = await api.patch<{ instance: InstanceInfo }>('/api/instance', { landingPage: on })
      setInstance(instance)
      await loadSearch()
    } catch (err) {
      setSwitchError(err instanceof ApiError ? err.message : t('Could not change that.'))
    } finally {
      setSwitching(false)
    }
  }

  // Say who runs this instance (0.10.0, K9): the line on the sign-in page, the front page and the Guide
  const whoRuns = info?.whoRunsLine !== false
  const [whoSaving, setWhoSaving] = useState(false)
  const [whoError, setWhoError] = useState('')
  const setWhoRuns = async (on: boolean) => {
    setWhoSaving(true)
    setWhoError('')
    try {
      const { instance } = await api.patch<{ instance: InstanceInfo }>('/api/instance', { whoRunsLine: on })
      setInstance(instance)
    } catch (err) {
      setWhoError(err instanceof ApiError ? err.message : t('Could not change that.'))
    } finally {
      setWhoSaving(false)
    }
  }

  const save = async () => {
    if (badCode) return
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      if (aboutChanged || tell || again) {
        const { about } = await api.put<{ about: AboutPage }>('/api/instance/about', {
          body: text, letEveryoneKnow: tell || again, acceptAgain: again, ...(tell || again ? { changeNote: note.trim() || undefined } : {}),
        })
        setPage(about)
        setBody(about.body)
        setTell(false)
        setAgain(false)
        setNote('')
      }
      if (privacy.changed) await privacy.save()
      if (image.kind === 'picked') await api.uploadImage<{ image: string }>('/api/instance/search/image', image.image)
      else if (image.kind === 'removed') await api.delete('/api/instance/search/image')
      if (wordsChanged && savedWords) {
        const changed = Object.fromEntries((['title', 'description', 'google', 'bing'] as const).filter((k) => w[k].trim() !== savedWords[k].trim()).map((k) => [k, w[k].trim() || null]))
        await api.put<{ search: InstanceSearch }>('/api/instance/search', changed)
      }
      if (hiddenChanged) setInstance((await api.patch<{ instance: InstanceInfo }>('/api/instance', { searchHidden: hidden })).instance)
      if (sourceChanged) {
        await api.patch<{ instance: InstanceInfo }>('/api/instance', { sourceUrl: sourceText || null })
        const { source: fresh } = await api.get<{ source: InstanceSource }>('/api/instance/source')
        setSource(fresh)
        setSourceDraft(fresh.sourceUrl ?? '')
      }
      const { search: fresh } = await api.get<{ search: InstanceSearch }>('/api/instance/search')
      setSearch(fresh)
      setWords(wordsOf(fresh))
      setHidden(fresh.hidden)
      setImage({ kind: 'saved' })
      setTouched({})
      setSaved(true)
      await useInstanceStore.getState().refresh().catch(() => undefined)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save. Try again.'))
    } finally {
      setSaving(false)
    }
  }
  const undo = () => {
    setBody(page?.body ?? ''); setTell(false); setAgain(false); setNote(''); setError('')
    privacy.undo()
    if (search) { setWords(wordsOf(search)); setHidden(search.hidden) }
    if (source) setSourceDraft(source.sourceUrl ?? '')
    setImage({ kind: 'saved' })
    setTouched({})
  }

  const editor = (
    <div className="flex min-h-0 flex-col">
      <label htmlFor="about-md" className="mb-2 text-[13px] font-semibold text-ink-soft">{t('Markdown')}</label>
      <textarea id="about-md" value={text} onChange={(e) => { setBody(e.target.value); setSaved(false) }} spellCheck readOnly={!canEdit}
        placeholder={t(ABOUT_STARTER)} aria-describedby="about-md-help"
        className="min-h-[340px] w-full flex-1 resize-none rounded-xl border border-edge bg-surface p-4 font-mono text-[13.5px] leading-relaxed text-ink outline-none focus:border-accent md:min-h-[460px]" />
      <p id="about-md-help" className={`mt-1.5 text-[13px] ${tooLong ? 'text-danger' : 'text-muted'}`}>
        {text.length > ABOUT_MAX_LENGTH * 0.9
          ? t('# headings, **bold**, *italic*, lists, > quotes, | tables |, --- and [links](https://example.com). {{length, number}} of {{max, number}} characters.', { length: text.length, max: ABOUT_MAX_LENGTH })
          : t('# headings, **bold**, *italic*, lists, > quotes, | tables |, --- and [links](https://example.com).')}
      </p>
    </div>
  )
  const preview = (
    <div className="flex min-h-0 flex-col">
      <div className="mb-2 hidden text-[13px] font-semibold text-ink-soft md:block">{t('Preview')}</div>
      <div className="min-h-[340px] flex-1 overflow-y-auto rounded-xl border border-line bg-surface px-5 py-4 md:max-h-[460px] md:min-h-[460px]">
        {text.trim() ? <Document source={text} className="!text-[15px]" /> : <p className="text-[15px] text-muted">{t('Nothing written yet.')}</p>}
      </div>
    </div>
  )

  // What goes out: the words as typed, else the automatic ones; the picture picked, saved or Slandr's
  const auto = search?.auto ?? { title: info?.name ?? host, description: '' }
  const shownImage = image.kind === 'picked' ? image.url : image.kind === 'removed' ? null : search?.image ?? null
  const slandrIcon = <span className="flex h-full w-full items-center justify-center bg-accent-soft"><Mark size={44} /></span>
  const codeField = (engine: 'google' | 'bing', label: string, read: ReturnType<typeof readVerification>) => (
    <div className="min-w-0 flex-1 basis-[240px]">
      <label htmlFor={`verify-${engine}`} className="mb-1.5 block text-[13px] font-semibold text-ink-soft">{label}</label>
      <input id={`verify-${engine}`} value={w[engine]} disabled={!canEdit} spellCheck={false} autoComplete="off" placeholder={t('Paste the tag or its code')}
        aria-invalid={touched[engine] && 'error' in read ? true : undefined} aria-describedby={touched[engine] && 'error' in read ? `verify-${engine}-error` : undefined}
        onChange={(e) => { setWords({ ...w, [engine]: e.target.value }); setSaved(false) }} onBlur={() => setTouched((was) => ({ ...was, [engine]: true }))}
        className={`${inputClass} font-mono text-[13.5px] ${touched[engine] && 'error' in read ? '!border-danger' : ''} ${canEdit ? '' : 'opacity-70'}`} />
      {touched[engine] && 'error' in read && (
        <p id={`verify-${engine}-error`} className="mt-1.5 flex items-start gap-1.5 text-[13px] text-danger">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v4M12 17.5h.01" /></svg>
          {read.error}
        </p>
      )}
    </div>
  )

  return (
    <AdminLayout title={t('Front page')} wide
      subtitle={t('What a visitor to {{host}} sees before signing in: your welcome, its rules and terms, and the public servers; and how the page shows in search results and shared links.', { host })}
      action={openable
        ? <a href="/api/instance/front-page" target="_blank" rel="noopener" className={`${secondaryButton} flex h-11 w-full items-center justify-center gap-1.5 text-sm no-underline md:inline-flex md:h-10 md:w-auto`}>{t('Open the front page')}<ExternalIcon /></a>
        : openReason && <p className="text-[13px] leading-normal text-muted md:mt-2 md:max-w-[240px] md:text-right">{openReason}</p>}>
      {failed && !page && <p role="alert" className="mb-4 text-sm text-danger">{t('The page didn’t load. Reload to try again.')}</p>}

      {/* The switch, moved here from Servers (0.9.18), so the name means one thing. Always shown; greyed with the reason. */}
      <section aria-labelledby="front-h">
        <h2 id="front-h" className={`mb-3 ${sectionHeading}`}>{t('The front page')}</h2>
        <div className="flex items-start gap-6 border-t border-line py-4">
          <div className="min-w-0 flex-1">
            <div id="front-switch" className={`flex flex-wrap items-center gap-x-2 text-[15px] font-semibold ${switchReason ? 'text-muted' : ''}`}>
              {t('Show the front page to visitors')}
              <span className="inline-flex h-5 items-center rounded-pill bg-accent-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('Moved from Servers')}</span>
            </div>
            <p className="mt-[3px] text-[13px] leading-normal text-muted">
              {switchReason ?? (!landing ? t('Off: a signed-out visitor to {{host}} sees the sign-in page.', { host })
                : servers ? t('A signed-out visitor to {{host}} sees your welcome and the {{count}} public servers, with Sign in one press away. Off, they see the sign-in page.', { host, count: servers, defaultValue_one: 'A signed-out visitor to {{host}} sees your welcome and the public server, with Sign in one press away. Off, they see the sign-in page.' })
                  : t('On, but there’s nothing to show yet: it shows once a server is public. Until then, visitors see the sign-in page.'))}
            </p>
            {switchError && <p role="alert" className="mt-1.5 text-sm text-danger">{switchError}</p>}
          </div>
          <Switch labelledBy="front-switch" on={landing && publicServersOn} disabled={switching || !!switchReason} onChange={(on) => void setLanding(on)} />
        </div>
        <div className="flex items-start gap-6 border-t border-line py-4">
          <div className="min-w-0 flex-1">
            <div id="who-runs-switch" className={`text-[15px] font-semibold ${canManage ? '' : 'text-muted'}`}>{t('Say who runs {{instance}}', { instance: info?.name ?? host })}</div>
            <p className="mt-[3px] text-[13px] leading-normal text-muted">
              {!canManage ? t('Changing this needs Manage access.')
                : t('One line on the sign-in page, the front page and the Guide: “{{line}}” Signed in, it adds how to report a problem.', {
                  line: t('{{instance}} is run by the people who set it up. Slandr makes the app they use, and can’t see or change anything here.', { instance: info?.name ?? host }),
                })}
            </p>
            {whoError && <p role="alert" className="mt-1.5 text-sm text-danger">{whoError}</p>}
          </div>
          <Switch labelledBy="who-runs-switch" on={whoRuns} disabled={whoSaving || !canManage} onChange={(on) => void setWhoRuns(on)} />
        </div>
        {/* Source code (1.0.0): where a changed Slandr's source is, shown first on /source; saved with the page */}
        <div className="border-t border-line py-4">
          <label htmlFor="source-url" className={`text-[15px] font-semibold ${canManage ? '' : 'text-muted'}`}>{t('Source code')}</label>
          <p id="source-url-help" className="mt-[3px] text-[13px] leading-normal text-muted">
            {canManage ? t('Leave it empty if you run Slandr as released. If you changed it, the GNU AGPL asks you to offer your source to everyone who uses it here.') : t('Changing this needs Manage access.')}
          </p>
          <input id="source-url" type="url" inputMode="url" spellCheck={false} autoComplete="off" value={sourceDraft ?? ''} disabled={!canManage || source === null}
            placeholder="https://" aria-describedby={sourceError ? 'source-url-help source-url-error' : 'source-url-help'} aria-invalid={sourceError ? true : undefined}
            onChange={(e) => { setSourceDraft(e.target.value); setSaved(false) }}
            className={`${inputClass} mt-2.5 h-11 max-w-[560px] ${sourceError ? '!border-danger' : ''} ${canManage ? '' : 'opacity-70'}`} />
          {sourceError && <p id="source-url-error" className="mt-1.5 text-[13px] text-danger">{sourceError}</p>}
          <p className="mt-1.5 text-[13px]"><Link to="/source" target="_blank" className="inline-flex items-center gap-1 font-semibold text-accent no-underline">{t('See the source page')}<ExternalIcon /></Link></p>
        </div>
      </section>

      <section aria-labelledby="welcome-h" className="mt-6 border-t border-line pt-7">
        <h2 id="welcome-h" className={`mb-1 ${sectionHeading}`}>{t('Welcome, rules and terms')}</h2>
        <p className={`mb-4 ${sectionLead}`}>{t('On the front page and at {{host}}/about. People accept it when they create an account, and read it again when you let them know about a change.', { host })}</p>
        {!canEdit && <p className="mb-3 text-sm text-ink-soft">{t('Changing the words needs Edit the front page.')}</p>}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {!desktop ? (
            <div role="tablist" aria-label={t('Write or preview')} className="flex w-full rounded-12 bg-selected p-[3px]">
              {(['write', 'preview'] as const).map((one) => (
                <button key={one} role="tab" aria-selected={tab === one} onClick={() => setTab(one)}
                  className={`h-11 flex-1 rounded-9 text-[15px] font-semibold ${tab === one ? 'bg-accent-soft text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'hover:bg-hover'}`}>
                  {one === 'write' ? t('Write') : t('Preview')}
                </button>
              ))}
            </div>
          ) : <span />}
          {/* /about as anyone signed in sees it (0.9.19: "See it as everyone does" promised the visitor's page, which is Open the front page's) */}
          <Link to="/about" target="_blank" className="inline-flex h-11 items-center gap-1.5 text-sm font-semibold text-accent no-underline md:h-auto">
            {t('See it signed in')}<ExternalIcon />
          </Link>
        </div>

        {desktop
          ? <div className="grid grid-cols-2 gap-6">{editor}{preview}</div>
          : tab === 'write' ? editor : preview}

        <div className="mt-6 flex flex-col gap-5 md:flex-row md:items-end md:gap-8">
          <div className="flex flex-1 flex-col gap-3">
            <Checkbox id="about-tell" checked={tell || again} disabled={again || !canEdit} onChange={setTell}
              hint={t('The Front page card on each person’s {{dashboard}} says Updated, with your note, until they’ve read it. Leave it off for small fixes.', { dashboard: t(DASHBOARD_WORD) })}>
              <strong>{t('Let everyone know')}</strong>
            </Checkbox>
            <Checkbox id="about-again" checked={again} onChange={setAgain} disabled={!text.trim() || !canEdit}
              hint={t('For changes to the rules or terms. Until they accept, people can read but not post.')}>
              <strong>{t('Ask everyone to accept it again')}</strong>
            </Checkbox>
            {(tell || again) && (
              <div className="pl-8">
                <label htmlFor="about-note" className="mb-1.5 block text-[13px] font-semibold text-ink-soft">{t('What changed (shown at the top of the page)')}</label>
                <input id="about-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200}
                  placeholder={t('Rule 3 now asks for an email address you check.')} className={`${inputClass} h-11 max-w-[560px]`} />
              </div>
            )}
          </div>
          {page?.updatedAt && <p className="text-[13px] text-muted">{t('Last saved {{date}}', { date: shortDateTime(page.updatedAt) })}</p>}
        </div>
      </section>

      {/* The privacy notice (1.0.0), saved with the page */}
      <PrivacySection draft={privacy} canEdit={canEdit} host={host} onChange={() => setSaved(false)} />

      {/* Language (0.9.20): saved as it's changed, as the switch is */}
      <LanguagesSection />

      {/* Search and sharing (0.9.18): saved with the page; only History, a record, comes after it */}
      <section aria-labelledby="search-h" className="mt-8 border-t border-line pt-7">
        <h2 id="search-h" className={`mb-1 ${sectionHeading}`}>{t('Search and sharing')}{newBadge}</h2>
        <p className={`mb-4 ${sectionLead}`}>{t('How the front page shows in search results and when someone shares {{host}}. Leave a field empty and it’s made from the name and the welcome, as now.', { host })}</p>
        {searchFailed && !search && <p role="alert" className="mb-4 text-sm text-danger">{t('Search and sharing didn’t load. Reload to try again.')}</p>}
        {search && !showing && (
          <p role="note" className="mb-5 flex items-start gap-2.5 rounded-12 bg-warn/10 px-4 py-3 text-sm leading-relaxed">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-[3px] shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.5h.01" /></svg>
            {/* Off (the switch, or public servers), or on with nothing to show yet: two different things to say */}
            {landing && publicServersOn
              ? <span><Trans t={t}><strong>The front page isn’t showing yet: it shows once a server is public.</strong> Until then search engines are told to leave {{ host }} alone (robots.txt says so) and a shared link shows only the name. What you set here is used once it shows.</Trans></span>
              : <span><Trans t={t}><strong>The front page is off</strong>, so search engines are told to leave {{ host }} alone (robots.txt says so) and a shared link shows only the name. What you set here is used once it’s on.</Trans></span>}
          </p>
        )}
        {!canEdit && <p className="mb-3 text-sm text-ink-soft">{t('Changing the words, picture and codes needs Edit the front page.')}</p>}
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-5">
            <SearchWords id="search-title" kind="title" value={w.title} auto={auto.title} disabled={!canEdit}
              hint={t('Empty: the instance’s name. Search results show about 60 characters.')} onChange={(v) => { setWords({ ...w, title: v }); setSaved(false) }} />
            <SearchWords id="search-description" kind="description" value={w.description} auto={auto.description} disabled={!canEdit}
              hint={t('Empty: the first lines of the welcome above.')} onChange={(v) => { setWords({ ...w, description: v }); setSaved(false) }} />
            <div>
              <PreviewImageField id="search-image" saved={search?.image ?? null} pending={image} disabled={!canEdit} busy={saving}
                auto={{ picture: <Mark size={56} />, name: t('Slandr’s icon'), line: t('Until you choose one. Shared links show it small, beside the words.') }}
                onPick={(picked, name) => { setImage({ kind: 'picked', image: picked, url: URL.createObjectURL(picked.preview), name }); setSaved(false) }}
                onRemove={() => { setImage(search?.image ? { kind: 'removed' } : { kind: 'saved' }); setSaved(false) }} />
              <p className="mt-1.5 text-[13px] text-muted">{t('1200 × 630 pixels shows large in most apps. JPG, PNG or WebP, up to 8 MB.')}</p>
            </div>

            <div className="border-t border-line pt-5">
              <h3 className="text-[15px] font-semibold">{t('Search engine verification')}</h3>
              <p className="mt-0.5 text-[13px] leading-normal text-muted"><Trans t={t}>For Google Search Console or Bing Webmaster Tools: choose their <strong className="text-ink-soft">HTML tag</strong> method and paste the tag, or only the code in it. It goes on the front page only, so it works while the front page is on.</Trans></p>
              <div className="mt-3 flex flex-wrap gap-4">
                {codeField('google', GOOGLE_CONSOLE, google)}
                {codeField('bing', BING_TOOLS, bing)}
              </div>
            </div>

            <div className="border-t border-line pt-5">
              <div className="flex items-start gap-6">
                <div className="min-w-0 flex-1">
                  <div id="search-hidden" className={`text-[15px] font-semibold ${canManage ? '' : 'text-muted'}`}>{t('Keep this instance out of search engines')}</div>
                  <p className="mt-[3px] text-[13px] leading-normal text-muted">{canManage ? t('Search engines are asked not to list {{host}} or its public servers. The front page stays open to anyone with the address.', { host }) : t('Changing this needs Manage access.')}</p>
                </div>
                <Switch labelledBy="search-hidden" on={!!hidden} disabled={!canManage || hidden === null} onChange={(on) => { setHidden(on); setSaved(false) }} />
              </div>
              {hidden && (
                <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[13px] leading-normal text-ink-soft">
                  <li><Trans t={t}>Every public page here (the front page and each public server’s) carries <code className="rounded-5 bg-hover px-1">{{ tag: NOINDEX }}</code>; the sitemap is withheld and robots.txt says so.</Trans></li>
                  <li>{t('Pages listed already drop out as search engines visit again, which can take weeks.')}</li>
                  <li>{t('Links still work and shared links still show their preview. Each public server’s own switch is on and can’t be turned off while this is.')}</li>
                </ul>
              )}
            </div>

            <p role="note" className="flex items-start gap-2.5 rounded-12 bg-accent-soft px-4 py-3.5 text-sm leading-relaxed text-ink">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-[3px] shrink-0" aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5" /></svg>
              <span><Trans t={t}><strong>Structured data is added for you.</strong> Search engines read {{ host }} as an organization and its public servers as its communities, from the name, the welcome and each server’s card. There’s nothing to fill in.</Trans></span>
            </p>
          </div>

          <div className="min-w-0 xl:self-start">
            <SharePreview site={info?.name ?? host} address={`${window.location.origin}`} title={w.title.trim() || auto.title} description={w.description.trim() || auto.description}
              image={shownImage} smallImage={slandrIcon} hidden={!!hidden}
              note={t('Changes as you type. Apps keep a link’s preview for a while, so where {{host}} was shared already it can take a day to change.', { host })} />
          </div>
        </div>
      </section>

      {/* The record of every save of either page (1.0.0): last, as it loads after the rest and grows with each save */}
      {canEdit && <HistorySection reload={`${page?.revision ?? ''}:${page?.version ?? ''}:${privacy.notice?.revision ?? ''}:${privacy.notice?.updatedAt ?? ''}`} />}

      <SaveBar dirty={dirty} busy={saving} saved={saved} disabled={!page || tooLong || privacy.tooLong || !!badCode || !!sourceError}
        error={badCode ? t('The {{engine}} code isn’t a code yet. Fix it to save.', { engine: badCode }) : error || undefined}
        onSave={() => void save()} onUndo={undo} />
    </AdminLayout>
  )
}
