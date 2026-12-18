import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { serverColor, type BannerDesign, type PublicState, type ServerIconColor } from '@slandr/shared'
import { useLocation, useNavigate } from 'react-router-dom'
import { useLock } from '../../lib/locks'
import { i18n, instanceLanguageNow, loadInstanceWords } from '../../lib/i18n'
import { LockedNote } from '../../components/ui/LockedNote'
import { api, ApiError } from '../../lib/api'
import type { ServerSummary } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { Modal, dangerButton, inputClass, labelClass, reachText, secondaryButton } from '../../components/ui/Modal'
import { ImageCropDialog } from '../../components/dialogs/ImageCropDialog'
import { ServerIconEditor, type IconChoice } from '../../components/dialogs/ServerIconEditor'
import { Switch } from '../../components/ui/Switch'
import { Textarea } from '../../components/ui/Textarea'
import { useInstanceStore } from '../../stores/instanceStore'
import { timeAgo } from '../../lib/time'
import { PageHeader, SaveBar, sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { withoutAsking } from '../../lib/leaveGuard'
import { dateMedium } from '../../lib/clock'
import { AnimImg } from '../../components/ui/AnimImg'
import { MadeBanner } from '../../components/ui/MadeBanner'
import { BannerMaker, startingDesign } from '../../components/people/BannerMaker'
import { ServerBannerPreviews } from '../../components/people/BannerPreviews'
import { ServerTile } from '../../components/layout/ServerSwitcher'
import { PreviewImageField, SearchWords, SharePreview, TourVideoField, newBadge, usePickedUrl, type PendingImage } from '../../components/admin/SearchSharing'

/**
 * Name, description, icon and banner; whether posting needs a verified email; a public server's Search and sharing
 * (0.9.18); deleting the server is the owner's alone. The icon and banner save as they're picked, the rest with Save.
 */
export function ServerOverview({ server, isOwner }: { server: ServerSummary; isOwner: boolean }) {
  const { t } = useTranslation('admin')
  const updateServer = useServerStore((s) => s.updateServer)
  const removeServer = useServerStore((s) => s.removeServer)
  const navigate = useNavigate()
  const { hash } = useLocation()
  // Settings locked by an instance Admin (0.9.0)
  const nameLock = useLock(server.id, 'name')
  const iconLock = useLock(server.id, 'icon')
  const [name, setName] = useState(server.name)
  const [description, setDescription] = useState(server.description ?? '')
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [iconOpen, setIconOpen] = useState(false)
  // The picture Change image… chose (0103-first-hour-2: the button is the file picker), read by the crop as it opens
  const [iconFile, setIconFile] = useState<File | null>(null)
  // Public (0.9.10): listed on Find a server, joined without an invite
  const [pub, setPub] = useState<PublicState | null>(null)
  const [pubError, setPubError] = useState('')
  // The instance's name; until it's known, "this instance" stands in for it (the same value in every sentence)
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const instanceKnown = useInstanceStore((s) => !!s.info?.name)
  useEffect(() => { api.get<{ public: PublicState }>(`/api/servers/${server.id}/public`).then(({ public: p }) => setPub(p)).catch(() => setPubError(t('Could not load whether the server is public.'))) }, [server.id, t])
  // Search and sharing (0.9.18): its words, picture and switch as typed, until Save
  const [sTitle, setSTitle] = useState<string | null>(null)
  const [sDescription, setSDescription] = useState<string | null>(null)
  const [sHidden, setSHidden] = useState<boolean | null>(null)
  const [sImage, setSImage] = useState<PendingImage>({ kind: 'saved' })
  usePickedUrl(sImage)
  const searchSaved = pub?.search
  useEffect(() => {
    if (!searchSaved) return
    setSTitle((was) => was ?? searchSaved.title ?? '')
    setSDescription((d) => d ?? searchSaved.description ?? '')
    setSHidden((h) => h ?? searchSaved.hidden)
  }, [searchSaved])
  const searchDirty = !!pub?.public && !!searchSaved && (
    (sTitle ?? '').trim() !== (searchSaved.title ?? '') || (sDescription ?? '').trim() !== (searchSaved.description ?? '')
    || (sHidden ?? searchSaved.hidden) !== searchSaved.hidden || sImage.kind !== 'saved')
  const resetSearch = (s = searchSaved) => { setSTitle(s?.title ?? ''); setSDescription(s?.description ?? ''); setSHidden(s?.hidden ?? false); setSImage({ kind: 'saved' }) }
  // The card the server draws itself is drawn again after its name, icon or banner changes (a moment later, on the
  // server): its new picture is read back for the preview
  const isPublic = !!pub?.public
  useEffect(() => {
    if (!isPublic) return
    const read = () => api.get<{ public: PublicState }>(`/api/servers/${server.id}/public`)
      .then(({ public: p }) => setPub((old) => (old ? { ...old, search: { ...old.search, cardUrl: p.search.cardUrl } } : p))).catch(() => undefined)
    const timers = [setTimeout(read, 900), setTimeout(read, 3000)]
    return () => timers.forEach(clearTimeout)
  }, [isPublic, server.id, server.name, server.iconUrl, server.iconColor, server.iconLabel, server.iconStyle, server.bannerUrl, server.bannerDesign])
  // The banner (0.9.18): saved as it's picked, like the icon
  const [bannerOpen, setBannerOpen] = useState(false)
  const [bannerError, setBannerError] = useState('')
  const removeBanner = async () => {
    setBannerError('')
    try {
      const { server: updated } = await api.delete<{ server: ServerSummary }>(`/api/servers/${server.id}/banner`)
      updateServer(updated)
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : t('Could not remove the banner.'))
    }
  }
  // A banner made here (0.9.21, board 21.1): saved with Save banner; an uploaded one wins over it, and it's kept
  const [making, setMaking] = useState(false)
  const madeBanner = server.bannerDesign ?? null
  const saveMade = async (design: BannerDesign | null) => {
    setBannerError('')
    try {
      const { server: updated } = await api.patch<{ server: ServerSummary }>(`/api/servers/${server.id}`, { bannerDesign: design })
      updateServer({ ...server, ...updated })
    } catch (err) {
      const words = err instanceof ApiError ? err.message : t('Could not save the banner.')
      if (design) throw new Error(words, { cause: err })
      setBannerError(words)
    }
  }
  const hasBanner = !!server.bannerUrl || !!madeBanner
  const setBannerInApp = async (on: boolean) => {
    setBannerError('')
    updateServer({ ...server, bannerInApp: on })
    try {
      const { server: updated } = await api.patch<{ server: ServerSummary }>(`/api/servers/${server.id}`, { bannerInApp: on })
      updateServer(updated)
    } catch (err) {
      updateServer(server)
      setBannerError(err instanceof ApiError ? err.message : t('Could not change that.'))
    }
  }
  const changePublic = async (body: { action?: 'ask' | 'withdraw' | 'on' | 'off'; showMemberCount?: boolean }) => {
    setBusy(true)
    setPubError('')
    try {
      const { public: p } = await api.put<{ public: PublicState }>(`/api/servers/${server.id}/public`, body)
      setPub(p)
    } catch (err) {
      setPubError(err instanceof ApiError ? err.message : t('Could not change that.'))
    } finally {
      setBusy(false)
    }
  }

  // Someone else may rename it while this is open.
  useEffect(() => { setName(server.name); setDescription(server.description ?? '') }, [server.name, server.description])

  const detailsDirty = name.trim() !== server.name || description.trim() !== (server.description ?? '')
  const dirty = detailsDirty || searchDirty
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    setBusy(true)
    setStatus(null)
    try {
      const search = searchDirty && searchSaved ? {
        ...((sTitle ?? '').trim() !== (searchSaved.title ?? '') && { searchTitle: (sTitle ?? '').trim() || null }),
        ...((sDescription ?? '').trim() !== (searchSaved.description ?? '') && { searchDescription: (sDescription ?? '').trim() || null }),
        ...((sHidden ?? searchSaved.hidden) !== searchSaved.hidden && { searchHidden: sHidden }),
      } : {}
      // Only what changed: a name an instance Admin locked stays out of a save of Search and sharing
      const { server: updated } = await api.patch<{ server: ServerSummary }>(`/api/servers/${server.id}`, {
        ...(name.trim() !== server.name && { name: name.trim() }),
        ...(description.trim() !== (server.description ?? '') && { description: description.trim() || null }),
        ...search,
      })
      updateServer(updated)
      if (sImage.kind === 'picked') updateServer((await api.uploadImage<{ server: ServerSummary }>(`/api/servers/${server.id}/search-image`, sImage.image)).server)
      else if (sImage.kind === 'removed') updateServer((await api.delete<{ server: ServerSummary }>(`/api/servers/${server.id}/search-image`)).server)
      if (searchDirty) {
        const { public: p } = await api.get<{ public: PublicState }>(`/api/servers/${server.id}/public`)
        setPub(p)
        resetSearch(p.search)
      }
      setStatus({ kind: 'saved', text: t('Saved.') })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not save.') })
    } finally {
      setBusy(false)
    }
  }

  // The icon (4.1) saves as you go; typed letters wait for a pause.
  const iconChoice: IconChoice = {
    iconColor: (server.iconColor as ServerIconColor | null) ?? null,
    iconLabel: server.iconLabel ?? null,
    iconStyle: server.iconUrl && server.iconStyle !== 'made' ? 'upload' : (server.iconStyle ?? 'made'),
  }
  const [iconError, setIconError] = useState('')
  const labelTimer = useRef<ReturnType<typeof setTimeout>>()
  const waiting = useRef<Partial<IconChoice>>({})
  const changeIcon = (change: Partial<IconChoice>) => {
    setIconError('')
    // Choosing Upload with no image yet just opens the picker.
    if (change.iconStyle === 'upload' && !server.iconUrl) return setIconOpen(true)
    updateServer({ ...server, ...change })
    // Letters still waiting for their pause go out with whatever is picked next.
    const body = { ...waiting.current, ...change }
    const send = () => {
      waiting.current = {}
      return api.patch<{ server: ServerSummary }>(`/api/servers/${server.id}`, body)
        .then(({ server: updated }) => updateServer(updated))
        .catch((err) => { updateServer(server); setIconError(err instanceof ApiError ? err.message : t('Could not change the icon.')) })
    }
    clearTimeout(labelTimer.current)
    if ('iconLabel' in change) { waiting.current = body; labelTimer.current = setTimeout(() => void send(), 400) }
    else void send()
  }
  // Only while the instance lets servers choose (6.4).
  // The instance decides unless it lets servers choose: then the switch
  // shows its answer, greyed out.
  const verification = useInstanceStore((s) => s.info?.emailVerification ?? 'off')
  const serversMayRequire = verification === 'servers'
  const setRequireVerified = async (on: boolean) => {
    setBusy(true)
    setStatus(null)
    try {
      const { server: updated } = await api.patch<{ server: ServerSummary }>(`/api/servers/${server.id}`, { requireVerifiedEmail: on })
      updateServer(updated)
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not save.') })
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    setBusy(true)
    try {
      await api.delete(`/api/servers/${server.id}`)
      // The server is gone, and an unsaved name with it: no question
      withoutAsking(() => navigate('/', { replace: true }))
      removeServer(server.id)
    } catch {
      setBusy(false)
      setDeleting(false)
      setStatus({ kind: 'error', text: t('Could not delete the server.') })
    }
  }

  return (
    <div className="flow-2">
      <PageHeader title={t('Overview')} sub={t('Basic details for {{server}}.', { server: server.name })} />

      <form id="server-overview" onSubmit={save}>
        {/* The icon sits beside the name it's made from (0.9.13); it saves as you pick, the name with Save. */}
        <ServerIconEditor name={server.name} value={iconChoice} imageUrl={server.iconUrl} disabled={!!iconLock}
          onChange={changeIcon} onChooseImage={(file) => { setIconFile(file); setIconOpen(true) }}
          nameField={<>
            <label htmlFor="server-name" className={labelClass}>{t('Server name')}</label>
            <input id="server-name" className={`${inputClass} ${nameLock ? 'opacity-70' : ''}`} maxLength={100} required disabled={!!nameLock}
              value={name} onChange={(e) => { setName(e.target.value); setStatus(null) }} />
            <LockedNote lock={nameLock} className="mt-1.5" />
          </>} />
        <LockedNote lock={iconLock} className="mt-2" />
        {iconError && <p role="alert" className="mt-2 text-sm text-danger">{iconError}</p>}
        <label htmlFor="server-description" className={`${labelClass} mt-5 md:mt-6`}>{t('Description')}</label>
        <Textarea id="server-description" rows={3} maxLength={500} placeholder={t("What's this server about?")}
          value={description} onChange={(e) => { setDescription(e.target.value); setStatus(null) }} />
        {/* The banner (0.9.18): one 3 : 1 crop, saved as it's picked; the icon's lock covers it */}
        <div id="server-banner-label" className={`${labelClass} mt-5 flex items-center md:mt-6`}>{t('Banner')}{newBadge}</div>
        <div role="group" aria-labelledby="server-banner-label" className="flex flex-wrap items-center gap-4 rounded-14 border border-line bg-surface p-3">
          {server.bannerUrl
            ? <div className="aspect-[3/1] w-[300px] max-w-full shrink-0 overflow-hidden rounded-10"><AnimImg src={server.bannerUrl} alt={t('The banner')} className="block h-full w-full object-cover" /></div>
            : madeBanner
              ? <MadeBanner design={madeBanner} className="aspect-[3/1] w-[300px] max-w-full shrink-0 overflow-hidden rounded-10" />
              : <div className="flex aspect-[3/1] w-[300px] max-w-full shrink-0 items-center justify-center rounded-10 border border-dashed border-faint bg-sidebar text-[13px] text-muted">{t('No banner')}</div>}
          <div className="min-w-0 flex-1 basis-[220px]">
            {server.bannerUrl
              ? <><div className="text-[15px] font-semibold">{t('Its banner')}</div><div className="text-[13px] text-muted">{madeBanner ? t('3 : 1, shown whole wherever it appears. The banner made here is kept, and is shown again if the picture is removed.') : t('3 : 1, shown whole wherever it appears.')}</div></>
              : madeBanner
                ? <><div className="text-[15px] font-semibold">{t('Its banner, made here')}</div><div className="text-[13px] text-muted">{t('3 : 1, drawn sharp at any size.')}</div></>
                : <p className="text-[13px] leading-normal text-muted">{t('Until there is one, its card and page show a band of its colour, and shared links show a card {{server}} draws from its icon and name.', { server: server.name })}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={!!iconLock} onClick={() => setBannerOpen(true)} className={`${secondaryButton} h-9 text-sm`}>{server.bannerUrl ? t('Change banner…') : t('Upload a banner…')}</button>
              <button type="button" disabled={!!iconLock} aria-expanded={making} onClick={() => setMaking(!making)} className={`${secondaryButton} h-9 text-sm ${making ? 'bg-selected' : ''}`}>{t('Make one')}</button>
              {server.bannerUrl && <button type="button" disabled={!!iconLock} onClick={() => void removeBanner()} className={`${secondaryButton} h-9 text-sm`}>{t('Remove')}</button>}
              {!server.bannerUrl && madeBanner && <button type="button" disabled={!!iconLock} onClick={() => void saveMade(null)} className={`${secondaryButton} h-9 text-sm`}>{t('Remove')}</button>}
            </div>
          </div>
        </div>
        {making && (
          <BannerMaker start={startingDesign(madeBanner, serverColor(server.iconColor))} onCancel={() => setMaking(false)}
            onSave={async (design) => { await saveMade(design); setMaking(false) }}
            preview={(design) => <ServerBannerPreviews design={design} name={server.name} />} />
        )}
        <p className="mt-1.5 text-[13px] text-muted">{t('3 : 1, 1500 × 500 or larger. On its page, its card on Find a server and the front page, and as its preview in shared links. A GIF stays still there.')}</p>
        {bannerError && <p role="alert" className="mt-2 text-sm text-danger">{bannerError}</p>}
        {/* At the top of the channel list too, if its Principals want (0.9.18: optional, off by default) */}
        <div className="mt-4 flex items-start gap-6 border-t border-line pt-4">
          <div className="min-w-0 flex-1">
            <div id="banner-in-app" className={`text-[15px] font-semibold ${hasBanner ? '' : 'text-muted'}`}>{t('Show the banner at the top of the channel list')}</div>
            <p className="mt-0.5 text-[13px] leading-normal text-muted">{hasBanner ? t('Above the channels for everyone here, and over the server’s name on a phone. It scrolls away with the list.') : t('Add a banner first.')}</p>
          </div>
          <Switch labelledBy="banner-in-app" on={!!server.bannerInApp && hasBanner} disabled={!hasBanner} onChange={(on) => void setBannerInApp(on)} />
        </div>
        {status?.kind === 'error' && !dirty && <p role="alert" className="mt-3 text-sm text-danger">{status.text}</p>}
      </form>
      <SaveBar form="server-overview" dirty={dirty} busy={busy} saved={status?.kind === 'saved'} error={status?.kind === 'error' ? status.text : undefined} disabled={!name.trim()}
        onUndo={() => { setName(server.name); setDescription(server.description ?? ''); resetSearch(); setStatus(null) }} />

      <section aria-labelledby="public-h" className="mt-10">
        <h2 id="public-h" className={`mb-1 ${sectionHeading}`}>{t('Public')}</h2>
        <p className={sectionLead}>{pub?.allowed === false
          ? t('A public server is listed on Find a server, and anyone on {{instance}} can join it without an invite. Bans, the verification level and your onboarding still apply.', { instance: instanceName })
          : t('A public server is listed on Find a server and on {{instance}}’s front page, and anyone on {{instance}} can join it without an invite. Bans, the verification level and your onboarding still apply.', { instance: instanceName })}</p>
        {pub && !pub.allowed && <p className="mt-2 text-sm text-ink-soft">{instanceKnown ? t('{{instance}} doesn’t have public servers.', { instance: instanceName }) : t('This instance doesn’t have public servers.')}</p>}
        {pub?.allowed && (pub.public || pub.decides) && (
          <div className="mt-3 flex items-center justify-between gap-6 border-t border-line py-4">
            <div>
              <div className="text-[15px] font-semibold">{pub.public ? t('{{server}} is public', { server: server.name }) : t('Make {{server}} public', { server: server.name })}</div>
              <p className="mt-0.5 text-[13px] text-muted">{pub.public ? (pub.publicSince ? t('Since {{date}}.', { date: dateMedium(pub.publicSince) }) : t('Since now.')) : t('You decide which servers are public, so it’s public as soon as you turn it on.')}</p>
            </div>
            <Switch label={pub.public ? t('{{server}} is public', { server: server.name }) : t('Make {{server}} public', { server: server.name })} on={pub.public} disabled={busy} onChange={(on) => void changePublic({ action: on ? 'on' : 'off' })} />
          </div>
        )}
        {pub?.allowed && pub.public && (
          <>
            <div className="flex items-center justify-between gap-6 border-t border-line py-4">
              <div>
                <div className="text-[15px] font-semibold">{t('Show the member count')}</div>
                <p className="mt-0.5 text-[13px] text-muted">{t('Beside the name on its card. Off, the card shows no number.')}</p>
              </div>
              <Switch label={t('Show the member count')} on={pub.showMemberCount} disabled={busy} onChange={(on) => void changePublic({ showMemberCount: on })} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <div>
                <div className="text-[15px] font-semibold">{t('Its page')}</div>
                <p className="mt-0.5 text-[13px] text-muted">{pub.slug ? t('Anyone can read it, signed in or not.') : t('Give the server its own link in Invites, and its page gets that address.')}</p>
              </div>
              {pub.slug && <code className="rounded-10 bg-hover px-2.5 py-1.5 text-[13px]">{window.location.host}/s/{pub.slug}</code>}
            </div>
          </>
        )}
        {pub?.allowed && !pub.public && !pub.decides && (
          <div className="mt-3 border-t border-line pt-4">
            {pub.askedAt ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-12 bg-accent-soft px-4 py-3 text-sm text-accent-ink">
                <span><Trans t={t}><strong>Asked {{ when: timeAgo(pub.askedAt) }}.</strong> An Admin will look at it; nothing changes until they do.</Trans></span>
                <button type="button" onClick={() => void changePublic({ action: 'withdraw' })} disabled={busy} className={`${reachText} font-semibold underline`}>{t('Withdraw')}</button>
              </div>
            ) : (
              <>
                {pub.outcome && (
                  <div className={`mb-3 rounded-12 px-4 py-3 text-sm leading-relaxed ${pub.outcome === 'declined' ? 'bg-danger-soft text-danger-ink' : 'bg-warn/10 text-ink'}`}>
                    <strong>{pub.outcome === 'declined'
                      ? (pub.decidedAt ? t('An Admin declined, {{when}}.', { when: timeAgo(pub.decidedAt) }) : t('An Admin declined.'))
                      : (pub.decidedAt ? t('An Admin took it off the list, {{when}}.', { when: timeAgo(pub.decidedAt) }) : t('An Admin took it off the list.'))}</strong>
                    {pub.note ? ` ${t('“{{note}}”', { note: pub.note })}` : ''}{pub.outcome === 'removed' ? ` ${t('Members keep their place; nobody new finds it.')}` : ''}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[13px] text-muted">{t('An Admin of {{instance}} looks at it first. You’ll hear here either way.', { instance: instanceName })}</p>
                  <button type="button" onClick={() => void changePublic({ action: 'ask' })} disabled={busy} className={secondaryButton}>{pub.outcome ? t('Ask again') : t('Ask to go public')}</button>
                </div>
              </>
            )}
          </div>
        )}
        {pubError && <p role="alert" className="mt-3 text-sm text-danger">{pubError}</p>}
      </section>

      {pub && <SearchAndSharing server={server} pub={pub} instanceName={instanceName} description={description}
        title={sTitle ?? ''} setTitle={(v) => { setSTitle(v); setStatus(null) }} words={sDescription ?? ''} setWords={(v) => { setSDescription(v); setStatus(null) }}
        hidden={sHidden ?? pub.search.hidden} setHidden={(v) => { setSHidden(v); setStatus(null) }} image={sImage} setImage={(v) => { setSImage(v); setStatus(null) }} busy={busy} />}

      <section className="mt-10 flex items-center justify-between gap-6 border-y border-line py-5">
        <div>
          <h2 className={`text-[15px] font-semibold ${serversMayRequire ? '' : 'text-muted'}`}>{t('Require a verified email to post here')}</h2>
          <p className="mt-0.5 text-[13px] text-muted">
            {verification === 'servers'
              ? t('Members must confirm their email address before posting in {{server}}. They can still join and read.', { server: server.name })
              : verification === 'everywhere'
                ? t('Required on every server: the instance asks everyone to confirm their email before posting.')
                : t("Off: this instance doesn't let servers require a verified email.")}
          </p>
        </div>
        <Switch label={t('Require a verified email to post here')}
          on={serversMayRequire ? !!server.requireVerifiedEmail : verification === 'everywhere'}
          disabled={busy || !serversMayRequire} onChange={(on) => void setRequireVerified(on)} />
      </section>

      {isOwner && (
        <section id="delete" ref={(el) => { if (el && hash === '#delete') el.scrollIntoView({ block: 'center' }) }} className="mt-12 rounded-14 border border-danger-line bg-danger-soft p-5">
          <h2 className="text-[15px] font-semibold text-danger-ink">{t('Delete server')}</h2>
          <p className="mb-3.5 mt-1 text-[13px] leading-relaxed text-danger-muted">
            {t('Permanently deletes {{server}}, its channels and everything posted in them, for every member. Only you, as its Principal, can do this. It cannot be undone.', { server: server.name })}
          </p>
          <button onClick={() => { setConfirmName(''); setDeleting(true) }} className="h-11 rounded-pill bg-danger px-4 text-sm font-semibold text-on-danger hover:opacity-90 md:h-10">
            {t('Delete {{server}}', { server: server.name })}
          </button>
        </section>
      )}

      {bannerOpen && (
        <ImageCropDialog
          kind="serverBanner"
          onClose={() => setBannerOpen(false)}
          onSave={async (image) => {
            const { server: updated } = await api.uploadImage<{ server: ServerSummary }>(`/api/servers/${server.id}/banner`, image)
            updateServer(updated)
          }}
        />
      )}

      {iconOpen && (
        <ImageCropDialog
          kind="icon"
          file={iconFile}
          onClose={() => { setIconOpen(false); setIconFile(null) }}
          onSave={async (image) => {
            const { server: updated } = await api.uploadImage<{ server: ServerSummary }>(`/api/servers/${server.id}/icon`, image)
            updateServer(updated)
          }}
        />
      )}

      {deleting && (
        <Modal title={t('Delete {{server}}?', { server: server.name })} onClose={() => setDeleting(false)}>
          <p className="text-[15px] text-muted">{t("Every channel and message goes, for everyone. Type the server's name to confirm.")}</p>
          <label htmlFor="confirm-server-name" className={`${labelClass} mt-4`}>{t('Server name')}</label>
          <input id="confirm-server-name" className={inputClass} autoComplete="off" placeholder={server.name}
            value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setDeleting(false)}>{t('Cancel')}</button>
            <button className={dangerButton}
              disabled={busy || confirmName.trim() !== server.name} onClick={() => void remove()}>
              {t('Delete server')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/**
 * What a public server's page says when its title and description are left empty (0.9.20): in the instance's language,
 * as the page is (lib/landing.ts on the server), not the reader's. Its catalog is loaded by SearchAndSharing.
 */
function pageWords(server: string, instance: string, description: string) {
  const t = i18n.getFixedT(instanceLanguageNow(), 'app')
  return {
    title: t('{{server}} on {{instance}}', { server, instance }),
    description: description.trim() || t('{{server}}, a public server on {{instance}}.', { server, instance }),
  }
}

/**
 * A public server's Search and sharing (0.9.18, boards 18.50, 18.53, 18.56), after Public: how its page shows in search
 * results and shared links. Its words (empty: its name and description), a picture of its own (else the card it draws
 * itself: its banner over a strip with its icon and name, or those on its colour), and keeping it out of search
 * engines (always, for an 18+ server, or while the whole instance is kept out), saved with the page's Save; and its tour
 * video (0.9.19), saved as soon as it's ready. On a server that isn't public, a line saying what it's for.
 */
function SearchAndSharing({ server, pub, instanceName, description, title, setTitle, words, setWords, hidden, setHidden, image, setImage, busy }: {
  server: ServerSummary
  pub: PublicState
  instanceName: string
  /** The description as typed above */
  description: string
  title: string
  setTitle: (v: string) => void
  words: string
  setWords: (v: string) => void
  hidden: boolean
  setHidden: (v: boolean) => void
  image: PendingImage
  setImage: (v: PendingImage) => void
  busy: boolean
}) {
  const { t } = useTranslation('admin')
  // The instance's language's words for the page's preview (pageWords), drawn again once they're here
  const [, wordsHere] = useState(0)
  useEffect(() => { void loadInstanceWords('app').then(() => wordsHere((n) => n + 1)) }, [])
  const host = window.location.host
  const address = `${host}/s/${pub.slug ?? server.id}`
  if (!pub.public) {
    return (
      <section aria-labelledby="sharing-h" className="mt-10 border-t border-line pt-8">
        <h2 id="sharing-h" className={`mb-3 ${sectionHeading}`}>{t('Search and sharing')}{newBadge}</h2>
        <div className="flex items-start gap-3 rounded-14 border border-line bg-surface px-4 py-4">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-muted" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></svg>
          <div>
            <div className="text-[15px] font-semibold">{t('Only for public servers')}</div>
            <p className="mt-0.5 text-sm leading-normal text-ink-soft">{t('A public server has its own page on {{host}}, and that page is what search engines and shared links read. {{server}} isn’t public, so nothing about it is shown to them: an invite link shows only “You’re invited to a server on {{instance}}”. Once it’s public, its title, description, picture and a way to keep it out of search engines are set here.', { host, server: server.name, instance: instanceName })}</p>
          </div>
        </div>
      </section>
    )
  }
  const s = pub.search
  const locked = s.ageRestricted || s.instanceHidden
  const { title: autoTitle, description: autoDescription } = pageWords(server.name, instanceName, description)
  const own = image.kind === 'picked' ? image.url : image.kind === 'removed' ? null : s.image
  const wide = own ?? s.cardUrl
  const tile = <span className="flex h-full w-full items-center justify-center bg-hover"><ServerTile server={server} current={false} size={56} /></span>
  return (
    <section aria-labelledby="sharing-h" className="mt-10 border-t border-line pt-8">
      <h2 id="sharing-h" className={`mb-1 ${sectionHeading}`}>{t('Search and sharing')}{newBadge}</h2>
      <p className={`mb-5 ${sectionLead}`}><Trans t={t}>How its page, <strong className="font-semibold text-ink-soft">{{ address }}</strong>, shows in search results and when someone shares it. Leave a field empty and it’s made from the server’s name and description.</Trans></p>
      <div className="flex flex-col gap-5">
        <SearchWords id="server-search-title" kind="title" value={title} auto={autoTitle} hint={t('Empty: “{{title}}”.', { title: autoTitle })} onChange={setTitle} />
        <SearchWords id="server-search-description" kind="description" value={words} auto={autoDescription} hint={t('Empty: the server’s description, above.')} onChange={setWords} />
        <div>
          <PreviewImageField id="server-search-image" saved={s.image} pending={image} busy={busy}
            auto={{
              picture: s.cardUrl ? <img src={s.cardUrl} alt="" className="h-full w-full object-cover" /> : <ServerTile server={server} current={false} size={48} />,
              name: server.bannerUrl ? t('Its banner, with its icon and name') : t('{{server}}’s card', { server: server.name }),
              line: server.bannerUrl ? t('Made from the banner above when it changes. Shared links show it large.') : t('Drawn from its icon, name and colour until it has a banner. Shared links show it large.'),
            }}
            onPick={(picked, name) => setImage({ kind: 'picked', image: picked, url: URL.createObjectURL(picked.preview), name })}
            onRemove={() => setImage(s.image ? { kind: 'removed' } : { kind: 'saved' })} />
          <p className="mt-1.5 text-[13px] text-muted">{t('An image of its own replaces this in shared links only. 1200 × 630 pixels shows large in most apps.')}</p>
        </div>
        {/* Its tour video (0.9.19): saved as soon as it's ready, not with the page's Save */}
        <TourVideoField serverId={server.id} serverName={server.name} />
        <div className="border-t border-line pt-4">
          <div className="flex items-start gap-6">
            <div className="min-w-0 flex-1">
              <div id="server-search-hidden" className="text-[15px] font-semibold">{t('Keep {{server}} out of search engines', { server: server.name })}</div>
              <p className="mt-0.5 text-[13px] leading-normal text-muted">{t('Its page asks search engines not to list it, and leaves the sitemap. It stays on Find a server and the front page, and anyone on {{instance}} can still join.', { instance: instanceName })}</p>
              {locked && (
                <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-ink-soft">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                  {s.instanceHidden ? t('On for every server: {{instance}}’s Admins keep the whole instance out of search engines.', { instance: instanceName }) : t('18+ servers stay out of search engines.')}
                </p>
              )}
            </div>
            <Switch labelledBy="server-search-hidden" on={locked || hidden} disabled={locked} onChange={setHidden} />
          </div>
        </div>
        <SharePreview site={instanceName} address={`${window.location.origin}/s/${pub.slug ?? server.id}`} title={title.trim() || autoTitle} description={words.trim() || autoDescription}
          image={wide} smallImage={tile} hidden={locked || hidden} note={t('Changes as you type. Search results name {{instance}} as the site.', { instance: instanceName })} />
      </div>
    </section>
  )
}
