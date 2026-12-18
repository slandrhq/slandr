import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { ServerProfileForm } from '../../components/people/ServerProfileForm'
import { BannerMaker, startingDesign } from '../../components/people/BannerMaker'
import { ProfileBannerPreviews } from '../../components/people/BannerPreviews'
import { MadeBanner } from '../../components/ui/MadeBanner'
import { AnimImg } from '../../components/ui/AnimImg'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AvatarColors, InstancePermissions, designOf, hasInstanceAccess, type AvatarColor, type AvatarStyle, type BannerDesign } from '@slandr/shared'
import { rankName } from '../../lib/instanceAccess'
import { api, ApiError, inBackground } from '../../lib/api'
import { authClient } from '../../lib/auth-client'
import { timeAgo } from '../../lib/time'
import { forgetLock } from '../../lib/e2eeLock'
import { forgetAll } from '../../lib/e2ee/store'
import { useE2eeStore } from '../../stores/e2eeStore'
import { andList } from '../../lib/clock'
import type { ServerSummary } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { Avatar } from '../../components/ui/Avatar'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { ColorChip, StyleSwitch, chip, halfLabel } from '../../components/ui/PickerParts'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { ImageCropDialog } from '../../components/dialogs/ImageCropDialog'
import { AVATAR_COLORS, avatarColor, initial, myAvatar } from '../../lib/avatar'
import { PageHeader, SaveBar, sectionHeading } from '../../components/layout/SettingsPage'
import { ProfileCardPreview } from '../../components/people/ProfileCardPreview'
import { withoutAsking } from '../../lib/leaveGuard'
import { setBadgeHidden, useMyBadges } from '../../lib/badges'
import { BadgeCoin } from '../../components/badges/BadgeCoin'
import { badgeOrigin, badgeTitle } from '../../components/badges/BadgeRow'
import { RankHosting, useMyHosting } from '../../components/hosting/Hosting'
import { Switch } from '../../components/ui/Switch'
import { ownerOf } from '../../lib/ownerTitle'
import { resetLinkCommand } from '../../lib/resetLinkCommand'

const BIO_MAX = 190

/** Delete account (5.9): only once you own no servers, with your password. */
function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user)
  const servers = useServerStore((s) => s.servers)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { inBackground(loadServers()) }, [loadServers])
  // Servers that ban you now (0.9.18, part four): deleting the account doesn't end those bans
  const [bans, setBans] = useState<{ server: string; expiresAt: string | null }[]>([])
  useEffect(() => { inBackground(api.get<{ bans: { server: string; expiresAt: string | null }[] }>('/api/users/me/bans').then((r) => setBans(r.bans))) }, [])

  // Also delete everything I posted (0.9.21, board 21.3): off at first; ticked, what goes is counted
  const [everything, setEverything] = useState(false)
  const [counts, setCounts] = useState<{ messages: number; servers: number; conversations: number; files: number; posts: number } | null>(null)
  useEffect(() => { if (everything && !counts) inBackground(api.get<{ counts: NonNullable<typeof counts> }>('/api/users/me/erasure').then((r) => setCounts(r.counts))) }, [everything, counts])

  const owned = servers.filter((s) => s.ownerId === me?.id)
  // The account is gone (the server said so): everything this browser holds for its encryption goes too, its device
  // record, its MLS identity and each conversation's group (0.10.0 E2-5, S82), before the page leaves
  const forgetKeys = async (id: string | undefined) => {
    if (!id) return
    useE2eeStore.getState().reset()
    await forgetAll(id).catch(() => {})
  }
  const remove = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    if (everything) {
      // The account is locked and signed out at once; a job deletes what it posted, then the account (lib/erasure.ts)
      useAuthStore.getState().endingHere(true)
      try {
        const asked = await api.post<{ ticket: string; waiting: boolean; email: boolean }>('/api/users/me/erase', { password })
        // The account goes: which of its conversations were encrypted goes from this browser with it (lib/e2eeLock.ts)
        forgetLock(me?.id)
        await forgetKeys(me?.id)
        withoutAsking(() => navigate(`/deactivated?deleted=1&erasing=${encodeURIComponent(asked.ticket)}${asked.email ? '&email=1' : ''}${asked.waiting ? '&waiting=1' : ''}`, { replace: true }))
      } catch (err) {
        useAuthStore.getState().endingHere(false)
        setError(err instanceof ApiError ? (err.status === 403 ? t("That password isn't right.") : err.message) : t('Could not delete your account.'))
        setBusy(false)
      }
      return
    }
    // The session goes with the account: the page says so before it asks (authStore's endingHere)
    useAuthStore.getState().endingHere(true)
    // (a request that fails outright, offline say, throws: taken back then too, or the page would go on believing it)
    const result = await authClient.deleteUser({ password }).catch(() => ({ error: { status: 0, message: t('Could not delete your account.') } }))
    if (result.error) {
      useAuthStore.getState().endingHere(false)
      setError(result.error.status === 400 || result.error.status === 401 ? t("That password isn't right.") : result.error.message ?? t('Could not delete your account.'))
      setBusy(false)
      return
    }
    // The session is gone with the account, and with it which of its conversations were encrypted here (lib/e2eeLock.ts);
    // that page signs this tab out.
    forgetLock(me?.id)
    await forgetKeys(me?.id)
    withoutAsking(() => navigate('/deactivated?deleted=1', { replace: true }))
  }

  return (
    <Modal title={t('Delete your account?')} onClose={onClose} width={520}>
      {!serversLoaded ? (
        <p className="text-muted">{t('Checking your servers…')}</p>
      ) : owned.length > 0 ? (
        <>
          <h3 className="text-[15px] font-semibold">{t('Hand off your servers first')}</h3>
          <p className="mt-1 text-sm text-muted">{t('A server always needs a Principal. Transfer each one, or delete it. A handover only counts once they accept.')}</p>
          <ul className="mt-4 divide-y divide-line rounded-14 border border-line">
            {owned.map((s: ServerSummary) => (
              <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{s.name}</span>
                <Link to={`/servers/${s.id}/settings/roles`} className="text-sm font-semibold text-accent">{t('Transfer')}</Link>
                <Link to={`/servers/${s.id}/settings/overview`} className="text-sm font-semibold text-danger">{t('Delete')}</Link>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
            <button className={dangerButton} disabled>{t('Delete my account')}</button>
          </div>
        </>
      ) : (
        <form onSubmit={remove}>
          <ul className="list-disc space-y-1.5 pl-5 text-[15px]">
            <li>{t('Your profile and sign-in are removed for good.')}</li>
            <li>{everything ? t('Everything you posted goes too, as listed below.') : t('Your messages stay, shown as a deleted user.')}</li>
            <li>{t("This can't be undone, even by an Admin.")}</li>
          </ul>
          <div className={`mt-4 rounded-14 border p-3.5 ${everything ? 'border-danger' : 'border-line'}`}>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-danger" checked={everything} onChange={(e) => setEverything(e.target.checked)} />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold">{t('Also delete everything I posted')}</span>
                <span className="block text-[13px] leading-snug text-muted">{t('Your messages everywhere, your DMs and group DMs too, your files, reactions and votes, and your forum and gallery posts and replies.')}</span>
              </span>
            </label>
              {everything && (
                <div className="mt-3 grid gap-3.5 pl-7 md:grid-cols-2">
                  <div>
                    <span className="block text-xs font-bold uppercase tracking-wider text-muted">{t('Goes')}</span>
                    {counts ? (
                      <ul className="mt-1 space-y-1 text-[14px] leading-snug">
                        <li>{t('{{count}} messages', { count: counts.messages, defaultValue_one: '{{count}} message' })}
                          <span className="block text-[13px] text-muted">{[t('in {{count}} servers', { count: counts.servers, defaultValue_one: 'in {{count}} server' }), t('{{count}} DMs and group DMs', { count: counts.conversations, defaultValue_one: '{{count}} DM or group DM' })].join(' · ')}</span></li>
                        <li>{t('{{count}} files you attached', { count: counts.files, defaultValue_one: '{{count}} file you attached' })}</li>
                        <li>{t('{{count}} forum and gallery posts, and your replies', { count: counts.posts, defaultValue_one: '{{count}} forum or gallery post, and your replies' })}</li>
                        <li>{t('Your reactions and poll votes, and your polls')}</li>
                        <li>{t('The words and files others copied when they forwarded what you wrote')}</li>
                      </ul>
                    ) : <span className="mt-1 block text-[14px] text-muted">{t('Counting…')}</span>}
                  </div>
                  <div>
                    <span className="block text-xs font-bold uppercase tracking-wider text-muted">{t('Stays')}</span>
                    <ul className="mt-1 space-y-1 text-[14px] leading-snug">
                      <li>{t('Your edits to shared pages, shown as “Deleted User”')}</li>
                      <li>{t('Copies already in someone’s download of their data, or in a server’s archive')}</li>
                      <li>{t('What moderators kept with a report')}</li>
                      <li>{t('Replies others wrote under your posts, and their own line on a forward')}</li>
                    </ul>
                  </div>
                </div>
              )}
          </div>
          {everything && (
            <p role="note" className="mt-3 rounded-12 bg-sidebar px-4 py-3 text-sm leading-normal">
              <Trans t={t}>It can take a while: about a minute for every few thousand messages. <strong>You’re signed out everywhere at once</strong> and can’t sign in meanwhile. When everything is gone, your account goes, and we email you if this instance sends email.</Trans>
            </p>
          )}
          {bans.length > 0 && (
            <p role="note" className="mt-4 rounded-12 bg-warn/10 px-4 py-3 text-sm leading-normal text-ink">
              <Trans t={t} count={bans.length} tOptions={{ defaultValue_one: '<strong>Deleting your account doesn’t end your ban from {{servers}}.</strong> It stays, with your name as it is now, and keeps your confirmed email, sign-in accounts and devices (not your network addresses) until it’s lifted or its length runs out. A ban for good has no end date, but once your account is deleted it ends if nobody keeps it at its yearly review.' }}><strong>Deleting your account doesn’t end your bans from {{ servers: andList(bans.map((x) => x.server)) }}.</strong> Each stays, with your name as it is now, and keeps your confirmed email, sign-in accounts and devices (not your network addresses) until it’s lifted or its length runs out. A ban for good has no end date, but once your account is deleted it ends if nobody keeps it at its yearly review.</Trans>
            </p>
          )}
          <label htmlFor="delete-password" className={`${labelClass} mt-5`}>{t('Your password')}</label>
          <input id="delete-password" type="password" autoComplete="current-password" className={inputClass}
            value={password} onChange={(e) => { setPassword(e.target.value); setError('') }} required />
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
            <button type="submit" disabled={busy || !password}
              className={dangerButton}>
              {everything ? t('Delete my account and everything I posted') : t('Delete my account')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/** Deactivate (5.8): not while you own servers; with your password. */
/**
 * Change email (5.2): a confirmation link goes to the new address, and the
 * change happens when it's opened. Needs your password.
 */
function ChangeEmailDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const current = useAuthStore((s) => s.user?.email ?? '')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sentTo, setSentTo] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const newEmail = email.trim().toLowerCase()
    const res = await authClient.changeEmail({ newEmail, password, callbackURL: `${window.location.origin}/verified?changed=1` } as Parameters<typeof authClient.changeEmail>[0])
    setBusy(false)
    if (res.error) {
      setError(res.error.message === 'Email is the same' ? t("That's already your email.") : res.error.message ?? t('Could not change your email.'))
      return
    }
    setSentTo(newEmail)
  }

  if (sentTo) {
    return (
      <Modal title={t('Check your new inbox')} onClose={onClose}>
        <p role="status" className="text-[15px] text-muted">
          <Trans t={t}>We sent a link to <span className="font-semibold text-ink">{{ email: sentTo }}</span>. Your email changes when you open it; until then you still sign in with {{ current }}.</Trans>
        </p>
        <div className="mt-6 flex justify-end">
          <button className={primaryButton} onClick={onClose}>{t('Done')}</button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={t('Change email')} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="mb-4 text-[15px] text-muted">{t("You'll sign in with the new address. We'll send a link there to confirm it, and let {{current}} know.", { current })}</p>
        <label htmlFor="new-email" className={labelClass}>{t('New email')}</label>
        <input id="new-email" type="email" autoComplete="email" className={`${inputClass} mb-4`} required
          value={email} onChange={(e) => { setEmail(e.target.value); setError('') }} />
        <label htmlFor="change-email-password" className={labelClass}>{t('Current password')}</label>
        <input id="change-email-password" type="password" autoComplete="current-password" className={inputClass} required
          value={password} onChange={(e) => { setPassword(e.target.value); setError('') }} />
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || !email.trim() || !password}>{busy ? t('Sending…') : t('Send link')}</button>
        </div>
      </form>
    </Modal>
  )
}

function DeactivateDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user)
  const servers = useServerStore((s) => s.servers)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { inBackground(loadServers()) }, [loadServers])

  const owned = servers.filter((s) => s.ownerId === me?.id)
  const deactivate = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    // Every session ends, this page's too: it says so before it asks (authStore's endingHere)
    useAuthStore.getState().endingHere(true)
    try {
      const { reactivateUntil } = await api.post<{ reactivateUntil: string }>('/api/users/me/deactivate', { password })
      // Every session is gone, this one too. The page we go to signs this tab
      // out once it's showing (doing it here would trip this page's sign-in
      // guard first, which sends you to sign-in instead).
      withoutAsking(() => navigate(`/deactivated?until=${encodeURIComponent(reactivateUntil)}`, { replace: true }))
    } catch (err) {
      useAuthStore.getState().endingHere(false)
      setError(err instanceof ApiError ? err.message : t('Could not deactivate your account.'))
      setBusy(false)
    }
  }

  return (
    <Modal title={t('Deactivate your account?')} onClose={onClose} width={520}>
      {!serversLoaded ? (
        <p className="text-muted">{t('Checking your servers…')}</p>
      ) : owned.length > 0 ? (
        <>
          <h3 className="text-[15px] font-semibold">{t('Hand off your servers first')}</h3>
          <p className="mt-1 text-sm text-muted">{t('A server always needs a Principal who can act. Transfer each one before you go.')}</p>
          <ul className="mt-4 divide-y divide-line rounded-14 border border-line">
            {owned.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{s.name}</span>
                <Link to={`/servers/${s.id}/settings/roles`} className="text-sm font-semibold text-accent">{t('Transfer')}</Link>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex justify-end"><button className={secondaryButton} onClick={onClose}>{t('Close')}</button></div>
        </>
      ) : (
        <form onSubmit={deactivate}>
          <ul className="list-disc space-y-1.5 pl-5 text-[15px]">
            <li>{t("You're signed out everywhere, straight away.")}</li>
            <li>{t('You\'re hidden from member lists. Your messages stay, marked "Deactivated".')}</li>
            <li>{t('Your servers and roles are kept.')}</li>
            <li>{t('Sign in within 30 days to reactivate. After that, an Admin or a new invite brings you back.')}</li>
          </ul>
          <label htmlFor="deactivate-password" className={`${labelClass} mt-5`}>{t('Your password')}</label>
          <input id="deactivate-password" type="password" autoComplete="current-password" className={inputClass}
            value={password} onChange={(e) => { setPassword(e.target.value); setError('') }} required />
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
            <button type="submit" disabled={busy || !password}
              className="inline-flex h-11 items-center rounded-pill bg-ink px-5 text-[15px] font-semibold text-paper hover:opacity-90 disabled:opacity-50">{t('Deactivate')}</button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/**
 * Avatar (5.2): a letter on a color, or your photo. Saved as you go; your
 * letter and color are kept while the photo shows, and the other way round.
 * No card (0.9.13), the server icon maker's shape: the preview sits beside
 * the display name it starts from, which is the page's own field (`nameField`).
 */
function AvatarSection({ onChangePhoto, nameField }: { onChangePhoto: () => void; nameField: ReactNode }) {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const updateUser = useAuthStore((s) => s.updateUser)
  const style: AvatarStyle = user.avatarStyle ?? (user.image ? 'photo' : 'letter')
  const letter = user.avatarLetter ?? initial(user.name)
  const color = (user.avatarColor as AvatarColor | null) ?? null
  const [draft, setDraft] = useState(letter)
  const [warn, setWarn] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setDraft(letter), [letter])

  const save = async (changes: { avatarLetter?: string; avatarColor?: AvatarColor; avatarStyle?: AvatarStyle }) => {
    const before = { avatarLetter: user.avatarLetter, avatarColor: user.avatarColor, avatarStyle: user.avatarStyle }
    setError('')
    updateUser(changes)
    const result = await authClient.updateUser(changes as Parameters<typeof authClient.updateUser>[0])
    if (result.error) {
      updateUser(before)
      setError(result.error.message ?? t('Could not save.'))
    }
  }
  const pickStyle = (next: AvatarStyle) => {
    if (next === style) return
    if (next === 'photo' && !user.image) return onChangePhoto()
    void save({ avatarStyle: next })
  }
  const typeLetter = (value: string) => {
    const ch = Array.from(value.trim()).pop() ?? ''
    if (/^\p{L}$/u.test(ch)) {
      const next = ch.toUpperCase()
      setDraft(next)
      setWarn(false)
      if (next !== letter) void save({ avatarLetter: next })
    } else {
      setWarn(ch !== '')
    }
  }
  const shownColor = avatarColor(user.id, color)
  const photo = style === 'photo'
  const shownColorName = AvatarColors.map((c) => AVATAR_COLORS[c]).find((c) => c.hex === shownColor)?.name

  return (
    <div className="mb-7">
      {/* The preview is as tall as the field with its label: 22 + 6 + 48 (a flex box, or a photo would sit on a text line and push the switch down). */}
      <div className="flex items-start gap-5">
        <div className="flex shrink-0" role="img" aria-label={photo ? t('Avatar preview: your photo') : shownColorName ? t('Avatar preview: {{letter}} on {{color}}', { letter, color: t(shownColorName) }) : t('Avatar preview: {{letter}} on a color', { letter })}>
          <Avatar id={user.id} name={user.name} image={myAvatar(user)} size={76} />
        </div>
        <div className="min-w-0 flex-1 [&>label]:leading-[22px]">{nameField}</div>
      </div>
      <div role="group" aria-label={t('Avatar')}>
        <StyleSwitch radios label={t('Avatar style')} value={style} onChange={pickStyle} options={[['letter', t('Letter')], ['photo', t('Photo')]]} />
        {photo ? (
          <div className="mt-4 flex flex-col items-start gap-2.5 md:flex-row md:items-center md:gap-4">
            <button type="button" onClick={onChangePhoto}
              className="inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-pill border border-edge px-4 text-sm font-semibold enabled:hover:bg-hover md:h-10">
              {t('Change photo')}
            </button>
            <p className="text-[13px] leading-normal text-muted">{t('JPG, PNG, GIF or WebP, up to 8 MB. Switch back to Letter any time; your letter and color are kept.')}</p>
          </div>
        ) : (
          // The icon maker's two halves, four colors across in each row; on a phone they stack.
          <div className="mt-4 flex flex-col gap-3.5 md:flex-row md:gap-8">
            <div className="min-w-0 md:flex-[5_1_0]">
              <div id="avatar-color-title" className={halfLabel}>{t('Color')}</div>
              <div role="radiogroup" aria-labelledby="avatar-color-title" className="grid grid-cols-4 gap-2">
                {AvatarColors.map((c) => (
                  // The check is the avatar's own ink: these colors are the same in every theme.
                  <ColorChip key={c} name={t(AVATAR_COLORS[c].name)} hex={AVATAR_COLORS[c].hex} ink="text-[#23211d]"
                    on={shownColor === AVATAR_COLORS[c].hex} onPick={() => void save({ avatarColor: c })} />
                ))}
              </div>
            </div>
            <div className="min-w-0 md:flex-[6_1_0]">
              <label htmlFor="avatar-letter" className={halfLabel}>{t('Letter')}</label>
              {/* A small box with its hint beside it, as the server icon's letters have; the note about the colors runs under both. */}
              <div className="grid grid-cols-4 gap-2 text-[13px] text-muted md:grid-cols-[6rem_minmax(0,1fr)] md:gap-x-3">
                <input id="avatar-letter" value={draft} maxLength={2} autoComplete="off" aria-describedby="avatar-letter-note"
                  onChange={(e) => typeLetter(e.target.value)} onFocus={(e) => e.currentTarget.select()}
                  className={`${chip} box-border w-full min-w-0 border bg-surface px-2 text-center text-base font-semibold text-ink outline-none ${warn ? 'border-danger' : 'border-edge focus:border-accent'}`} />
                <span id="avatar-letter-note" className={`col-span-3 flex items-center pl-1 leading-snug md:col-span-1 md:pl-0 ${warn ? 'text-danger' : ''}`}>
                  {warn ? t('Use a single letter, A to Z or any other alphabet.') : t('One letter, from any alphabet.')}
                </span>
                <span className="col-span-full leading-5">{t('Avatar colors are kept separate from the Appearance accents.')}</span>
              </div>
            </div>
          </div>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  )
}

/** Profile (5.2): avatar, name, about; your account; the danger zone. */
/**
 * Your banner (0.7.7): a wide picture across the top of your profile card, or (0.9.21, board 21.1) one made here: a
 * colour, a gradient or a pattern with a line of text, drawn the same in every theme. Upload stays the first way in,
 * and a picture wins over one you made, which is kept and comes back if the picture is removed.
 */
function BannerSection({ onChange, sub }: { onChange: () => void; sub: string }) {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const updateUser = useAuthStore((s) => s.updateUser)
  const [error, setError] = useState('')
  const [making, setMaking] = useState(false)
  // Your banner made here isn't in the session: it's read with your profile, as others see it
  useEffect(() => {
    api.get<{ user: { bannerDesign?: BannerDesign | null } }>(`/api/users/${user.id}`).then((r) => updateUser({ bannerDesign: r.user.bannerDesign ?? null })).catch(() => {})
  }, [user.id, updateUser])
  // A colour chosen before 0.9.21 is a made banner of that colour
  const made = designOf(user.bannerDesign, user.bannerColor)
  const saveMade = async (design: BannerDesign | null) => {
    await api.put('/api/users/me/banner-design', { design })
    // (the colour of before is the made one now: it goes, so the two never disagree)
    if (user.bannerColor) await api.put('/api/users/me/banner-color', { color: null })
    updateUser({ bannerDesign: design, bannerColor: null })
  }
  const remove = async () => {
    setError('')
    try {
      if (user.banner) { await api.delete('/api/users/me/banner'); updateUser({ banner: null }) } else await saveMade(null)
    } catch { setError(t('That didn’t save. Try again.')) }
  }
  return (
    <section aria-labelledby="banner-heading" className="mb-9">
      <h2 id="banner-heading" className={labelClass}>{t('Banner')}</h2>
      <div className="flex flex-wrap items-center gap-4">
        {user.banner ? (
          <div className="h-20 w-[200px] overflow-hidden rounded-xl border border-line"><AnimImg src={user.banner} alt={t('Your banner')} className="block h-full w-full object-cover" /></div>
        ) : made ? (
          <MadeBanner design={made} className="h-20 w-[200px] overflow-hidden rounded-xl border border-line" />
        ) : (
          <div className="flex h-20 w-[200px] items-center justify-center rounded-xl border border-dashed border-faint text-[13px] text-muted">{t('No banner yet')}</div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onChange} className={`${secondaryButton} h-10 text-sm`}>{user.banner ? t('Change picture') : t('Upload a picture')}</button>
          <button type="button" aria-expanded={making} onClick={() => setMaking(!making)} className={`${secondaryButton} h-10 text-sm ${making ? 'bg-selected' : ''}`}>{t('Make one')}</button>
          {(user.banner || made) && <button type="button" onClick={() => void remove()} className={`${secondaryButton} h-10 text-sm`}>{t('Remove')}</button>}
        </div>
      </div>
      <p className="mt-2 text-[13px] text-muted">{t('A picture: JPG, PNG, GIF or WebP, up to 10 MB. Or make one here: a colour, a gradient or a pattern, drawn the same in every theme. A picture wins over one you make.')}</p>
      {user.banner && made && !making && (
        <p className="mt-3 flex max-w-[720px] items-start gap-2 rounded-12 bg-sidebar px-3.5 py-2.5 text-sm leading-normal">
          <span>{t('Your picture is shown. The banner you made is kept, and is shown again if you remove the picture.')}</span>
          <button type="button" onClick={() => setMaking(true)} className="shrink-0 font-semibold text-accent-ink underline underline-offset-2">{t('Edit the one you made')}</button>
        </p>
      )}
      {making && (
        <BannerMaker start={startingDesign(user.bannerDesign, user.bannerColor)} onCancel={() => setMaking(false)}
          onSave={async (design) => { try { await saveMade(design); setMaking(false) } catch (err) { throw new Error(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'), { cause: err }) } }}
          preview={(design) => <ProfileBannerPreviews design={design} sub={sub} />} />
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </section>
  )
}

export function ProfileSettings() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const updateUser = useAuthStore((s) => s.updateUser)
  const instance = useInstanceStore((s) => s.info)
  const [name, setName] = useState(user.name)
  const [bio, setBio] = useState(user.bio ?? '')
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [avatarOpen, setAvatarOpen] = useState(false)
  const [bannerOpen, setBannerOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deactivating, setDeactivating] = useState(false)
  const [changingEmail, setChangingEmail] = useState(false)
  const [account, setAccount] = useState<{ passwordChangedAt: string | null } | null>(null)
  useEffect(() => { api.get<{ passwordChangedAt: string | null }>('/api/users/me/account').then(setAccount).catch(() => {}) }, [])

  const dirty = name.trim() !== user.name || bio.trim() !== (user.bio ?? '')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    setBusy(true)
    setStatus(null)
    const result = await authClient.updateUser({ name: name.trim(), bio: bio.trim() || null } as Parameters<typeof authClient.updateUser>[0])
    if (result.error) {
      setStatus({ kind: 'error', text: result.error.message ?? t('Could not save.') })
    } else {
      updateUser({ name: name.trim(), bio: bio.trim() || null })
      // Show what was stored.
      setName(name.trim())
      setBio(bio.trim())
      setStatus({ kind: 'saved', text: t('Saved.') })
    }
    setBusy(false)
  }

  const access = useAuthStore((s) => s.instance)
  const rank = rankName(access) || t('User')
  const hosting = useMyHosting()
  const hostingShown = hosting?.rank === 'user' && (hosting.ways.ask || hosting.ways.earned)
  // A profile for each server (0.7.7): ?server=<id> opens its tab.
  const [params, setParams] = useSearchParams()
  const allServers = useServerStore((s) => s.servers)
  const servers = useMemo(() => allServers.filter((x) => !x.adminView), [allServers])
  const loadServers = useServerStore((s) => s.loadServers)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  useEffect(() => { if (!serversLoaded) void loadServers().catch(() => {}) }, [serversLoaded, loadServers])
  const inServer = params.get('server')
  const serverId = inServer && servers.some((s) => s.id === inServer) ? inServer : inServer ? servers[0]?.id ?? null : null
  const tabClass = (on: boolean) => `h-11 shrink-0 border-b-2 px-3.5 text-[15px] font-semibold ${on ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`
  // The card's role line: from your first server
  const cardSub = !servers[0] ? t('Member') : servers[0].ownerId === user.id ? ownerOf(servers[0].ownerTitle, servers[0].name) : t('Member in {{server}}', { server: servers[0].name })
  return (
    <div className="flow-2">
      <PageHeader title={t('Profile')} sub={t('How you appear to people you share a server with. A server can have its own nickname, About and banner.')} />
      {servers.length > 0 && (
        <div role="tablist" aria-label={t('Which profile')} className="mb-7 flex items-end gap-1 border-b border-line">
          <button role="tab" aria-selected={!serverId} onClick={() => setParams({}, { replace: true })} className={tabClass(!serverId)}>{t('Everywhere')}</button>
          <button role="tab" aria-selected={!!serverId} onClick={() => setParams({ server: serverId ?? servers[0].id }, { replace: true })} className={tabClass(!!serverId)}>{t('In a server')}</button>
          {serverId && servers.length > 1 && (
            <Select label={t('Which server')} className="mb-1 ml-auto max-w-[240px]" value={serverId} onChange={(server) => setParams({ server }, { replace: true })}
              options={servers.map((s) => ({ value: s.id, label: s.name }))} />
          )}
        </div>
      )}
      {serverId ? <><ServerProfileForm serverId={serverId} /><YourBadges serverId={serverId} /></> : <>

      {/* What the card preview stands beside in a wide window (0.9.17) */}
      <div className="relative">
      {/* The avatar sits beside the name it starts from (0.9.13); it saves as you pick, the name with Save (the field belongs to the form below). */}
      <AvatarSection onChangePhoto={() => setAvatarOpen(true)}
        nameField={<>
          <label htmlFor="profile-name" className={labelClass}>{t('Display name')}</label>
          <input id="profile-name" form="profile-form" className={inputClass} minLength={2} maxLength={64} required
            value={name} onChange={(e) => { setName(e.target.value); setStatus(null) }} />
        </>} />
      <BannerSection onChange={() => setBannerOpen(true)} sub={cardSub} />

      <form id="profile-form" onSubmit={save}>
        <label htmlFor="profile-bio" className={labelClass}>{t('About')}</label>
        <Textarea id="profile-bio" rows={3} maxLength={BIO_MAX} placeholder={t('A line or two about you')}
          value={bio} onChange={(e) => { setBio(e.target.value); setStatus(null) }} />
        <p className="mt-1 text-right text-xs text-muted">{t('{{count}} left', { count: BIO_MAX - bio.length })}</p>
      </form>
      <YourBadges serverId={null} />
      {/* The card as others see it (0.9.17), with what's typed and picked above, saved or not; the role line from your first server */}
      <ProfileCardPreview serverId={null} name={name.trim() || user.name} image={myAvatar(user)} banner={user.banner} bannerColor={user.bannerColor} bannerDesign={user.bannerDesign}
        sub={cardSub}
        about={bio.trim() || null} />
      </div>
      <SaveBar form="profile-form" dirty={dirty} busy={busy} saved={status?.kind === 'saved'} error={status?.kind === 'error' ? status.text : undefined} disabled={name.trim().length < 2}
        onUndo={() => { setName(user.name); setBio(user.bio ?? ''); setStatus(null) }} />
      </>}

      {!serverId && <>
      <section aria-labelledby="account-heading" className="mt-12">
        <h2 id="account-heading" className={`mb-2 ${sectionHeading}`}>{t('Account')}</h2>
        <dl className="divide-y divide-line border-y border-line">
          <div className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-x-6 gap-y-1 py-4 md:flex md:flex-wrap">
            <dt className="w-32 shrink-0 text-sm font-semibold text-muted">{t('Email')}</dt>
            <dd className="min-w-0 flex-1">
              <div className="break-words text-[15px]">{user.email}</div>
              <div className="text-[13px] text-muted">
                {instance?.emailEnabled
                  ? (user.emailVerified ? t('You sign in with this. Confirmed.') : t('You sign in with this. Not confirmed yet.'))
                  // (0103-first-hour-2 S3) Without email, what Forgot? does, by who reads it: the server keeps no request
                  // for the Creator's account (routes/passwordResets), whose way back is the command
                  : access?.isCreator
                    // (fix 1: the command as it's typed, the Creator's own address in it, and who can run it)
                    ? <Trans t={t} values={{ instance: instance?.name ?? window.location.hostname, command: resetLinkCommand(user.email) }}>You sign in with this. {'{{instance}}'} doesn’t send email, so it can’t be changed here for now. If you forget your password, <code className="rounded bg-hover px-1 [overflow-wrap:anywhere]">{'{{command}}'}</code> on the server (whoever installed Slandr can run it) makes you a one-time link.</Trans>
                    : <Trans t={t} values={{ instance: instance?.name ?? window.location.hostname }}>You sign in with this. {'{{instance}}'} doesn’t send email, so it can’t be changed here for now. If you forget your password, <strong className="font-semibold">Forgot?</strong> on the sign-in page asks its Admins for a one-time link.</Trans>}
              </div>
            </dd>
            {instance?.emailEnabled && <dd className="col-start-2"><button onClick={() => setChangingEmail(true)} className="text-sm font-semibold text-accent">{t('Change email')}</button></dd>}
          </div>
          <div className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-x-6 gap-y-1 py-4 md:flex md:flex-wrap">
            <dt className="w-32 shrink-0 text-sm font-semibold text-muted">{t('Password')}</dt>
            <dd className="min-w-0 flex-1 text-[15px]">
              {account?.passwordChangedAt ? t('Last changed {{when}}', { when: timeAgo(account.passwordChangedAt) }) : '•••••••••'}
            </dd>
            <dd className="col-start-2"><Link to="/settings/security" className="text-sm font-semibold text-accent">{t('Change password')}</Link></dd>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 py-4">
            <dt className="w-32 shrink-0 text-sm font-semibold text-muted">{t('Instance rank')}</dt>
            {/* With hosting's notes and conditions under it (0.9.20), a phone gives it the row's whole width, under its name */}
            <dd className={`min-w-0 flex-1 ${hostingShown ? 'max-md:basis-full' : ''}`}>
              <div className="text-[15px]">{t('{{rank}} on {{instance}}', { rank, instance: instance?.name ?? t('this instance') })}</div>
              {/* A User while a way to become a Host is on (0.9.20): asking, waiting, a decline, Earned's conditions */}
              {hostingShown ? <RankHosting mine={hosting} /> : (
                <div className="text-[13px] text-muted">
                  {access?.isCreator ? t('You set up this instance. Nobody can change your rank.')
                    : hasInstanceAccess(access, InstancePermissions.MANAGE_USERS) ? t('Ranks are managed on the Users page, not here.')
                    : t('Admins manage ranks; ask one if you need a different one.')}
                </div>
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section className="mt-12 rounded-14 border border-line bg-surface p-5">
        <h2 className="text-[15px] font-semibold">{t('Deactivate account')}</h2>
        <p className="mb-3.5 mt-1 text-[13px] leading-relaxed text-muted">
          {t("Take a break. You're signed out everywhere and hidden from member lists; your messages, servers and roles are kept. Sign in within 30 days to come back.")}
        </p>
        <button onClick={() => setDeactivating(true)} className={`${secondaryButton} h-10 text-sm`}>{t('Deactivate my account…')}</button>
      </section>

      <section className="mt-4 rounded-14 border border-danger-line bg-danger-soft p-5">
        <h2 className="text-[15px] font-semibold text-danger-ink">{t('Delete account')}</h2>
        <p className="mb-3.5 mt-1 text-[13px] leading-relaxed text-danger-muted">
          {t('Removes your profile and sign-in for good. Your past messages stay, shown as a deleted user. Not even an Admin can undo it.')}
        </p>
        <button onClick={() => setDeleting(true)} className="h-11 rounded-pill bg-danger px-4 text-sm font-semibold text-on-danger hover:opacity-90 md:h-10">{t('Delete my account…')}</button>
      </section>
      </>}

      {avatarOpen && (
        <ImageCropDialog
          kind="avatar"
          onClose={() => setAvatarOpen(false)}
          onSave={async (picked) => {
            const { image } = await api.uploadImage<{ image: string }>('/api/users/me/avatar', picked)
            updateUser({ image })
            // A new photo is one you want to show.
            if (user.avatarStyle === 'letter') {
              updateUser({ avatarStyle: 'photo' })
              await authClient.updateUser({ avatarStyle: 'photo' } as Parameters<typeof authClient.updateUser>[0])
            }
          }}
          onRemove={user.image ? async () => { await api.delete('/api/users/me/avatar'); updateUser({ image: null, avatarStyle: null }) } : undefined}
        />
      )}
      {bannerOpen && (
        <ImageCropDialog kind="banner" onClose={() => setBannerOpen(false)}
          onSave={async (picked) => { const { banner } = await api.uploadImage<{ banner: string }>('/api/users/me/banner', picked); updateUser({ banner }) }}
          onRemove={user.banner ? async () => { await api.delete('/api/users/me/banner'); updateUser({ banner: null }) } : undefined} />
      )}
      {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} />}
      {changingEmail && <ChangeEmailDialog onClose={() => setChangingEmail(false)} />}
      {deactivating && <DeactivateDialog onClose={() => setDeactivating(false)} />}
    </div>
  )
}

/**
 * Your badges (0.9.19, part nine, boards 19.46, 19.47-3, 19.49-4): Everywhere, the instance's; In a server, that
 * server's. Each on your card unless you turn it off: you still hold it, and Instance admin still sees it. Staff stays
 * on while you hold the role that gives it (it tells people who helps run the place). Nothing at all for none.
 */
function YourBadges({ serverId }: { serverId: string | null }) {
  const { t } = useTranslation()
  const all = useMyBadges(serverId)
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const [error, setError] = useState('')
  const badges = all?.filter((b) => b.serverId === serverId)
  if (!badges?.length) return null
  const flip = async (id: string, on: boolean) => {
    setError('')
    try { await setBadgeHidden(id, !on) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t save.')) }
  }
  return (
    <section aria-labelledby="your-badges-heading" className="mb-7 mt-9">
      <h2 id="your-badges-heading" className={sectionHeading}>{serverId ? (serverName ? t('Your badges in {{server}}', { server: serverName }) : t('Your badges in this server')) : t('Your badges')}</h2>
      <p className="mb-2 mt-1 text-sm leading-normal text-muted">
        {serverId
          ? (serverName ? t('On your card inside {{server}}, after {{instance}}’s. Turn one off to keep it off your card.', { server: serverName, instance: instanceName }) : t('On your card inside it, after {{instance}}’s. Turn one off to keep it off your card.', { instance: instanceName }))
          : t('On your profile card in this order. Turn one off to keep it off your card; you still hold it, and the Control panel still shows it.')}
      </p>
      <ul className="border-t border-line">
        {badges.map((b) => {
          const staff = b.builtin === 'staff'
          const id = `your-badge-${b.id}`
          return (
            <li key={b.id} className="flex min-h-16 items-center gap-3.5 border-b border-line py-2.5">
              <BadgeCoin badge={b} size={32} dim={b.hidden} />
              <div className="min-w-0 flex-1">
                <div id={id} className="text-[15px] font-semibold">{badgeTitle(b)}</div>
                <div className="text-[13px] leading-snug text-muted">{badgeOrigin(b, { instanceName, serverName, you: true })}</div>
                {staff && <div className="text-[13px] leading-snug text-ink-soft">{t('Stays on your card while you hold the role.')}</div>}
              </div>
              <Switch labelledBy={id} on={staff || !b.hidden} disabled={staff} onChange={(on) => void flip(b.id, on)} />
            </li>
          )
        })}
      </ul>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {!serverId && <p className="mt-3 text-[13px] text-muted">{t('A server’s badges are under In a server, with that server’s profile.')}</p>}
    </section>
  )
}
