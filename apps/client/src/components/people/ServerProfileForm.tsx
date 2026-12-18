import { useEffect, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { BoneForm, Bones } from '../ui/Bones'
import { NICKNAME_MAX, designOf, type BannerDesign } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import type { ServerProfile } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useServerStore } from '../../stores/serverStore'
import { usePeopleStore } from '../../stores/peopleStore'
import { Avatar } from '../ui/Avatar'
import { AnimImg } from '../ui/AnimImg'
import { Textarea, textareaClass } from '../ui/Textarea'
import { ImageCropDialog } from '../dialogs/ImageCropDialog'
import { SaveBar } from '../layout/SettingsPage'
import { ProfileCardPreview } from './ProfileCardPreview'
import { BannerMaker, startingDesign } from './BannerMaker'
import { ProfileBannerPreviews } from './BannerPreviews'
import { MadeBanner } from '../ui/MadeBanner'
import { ownerOf } from '../../lib/ownerTitle'

const inputClass = 'box-border h-12 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] text-ink outline-none focus:border-accent disabled:border-dashed disabled:border-faint disabled:bg-transparent disabled:text-muted'

/**
 * Your profile in one server (0.7.7): a nickname, About and a banner of its
 * own, shown only there (a picture, or since 0.9.21 one made here, which
 * replaced the banner colour: a colour chosen before is a made one of that
 * colour). Empty means the account's. Needs Change nickname; without it,
 * everything here is locked (clearing still works).
 */
export function ServerProfileForm({ serverId }: { serverId: string }) {
  const { t } = useTranslation()
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const updateMemberProfile = usePeopleStore((s) => s.updateHere)
  const accountName = useAuthStore((s) => s.user?.name ?? '')
  const account = useAuthStore((s) => s.user)
  // Your role here for the preview's line, when the members list has been seen (else Member)
  const roleHere = usePeopleStore((s) => (account ? s.members[serverId]?.[account.id]?.role?.name : undefined))
  const [profile, setProfile] = useState<ServerProfile | null>(null)
  const [canChange, setCanChange] = useState(true)
  const [nickname, setNickname] = useState('')
  const [bio, setBio] = useState('')
  const [bannerColor, setBannerColor] = useState<string | null>(null)
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [cropping, setCropping] = useState<null | 'avatar' | 'banner'>(null)
  const [making, setMaking] = useState(false)

  useEffect(() => {
    setProfile(null); setStatus(null)
    api.get<{ profile: ServerProfile; canChange: boolean }>(`/api/servers/${serverId}/profiles/me`).then(({ profile, canChange }) => {
      setProfile(profile); setCanChange(canChange)
      setNickname(profile.own?.nickname ?? ''); setBio(profile.own?.bio ?? ''); setBannerColor(profile.own?.bannerColor ?? null)
    }).catch(() => setStatus({ kind: 'error', text: i18n.t('Your profile here didn’t load.') }))
  }, [serverId])

  if (!profile) return status ? <p role="alert" className="text-sm text-danger">{status.text}</p> : <Bones label={t('Loading your profile here')}><BoneForm fields={2} /></Bones>
  const own = profile.own!
  const dirty = nickname.trim() !== (own.nickname ?? '') || bio.trim() !== (own.bio ?? '') || bannerColor !== (own.bannerColor ?? null)
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    setBusy(true); setStatus(null)
    try {
      const { profile: saved } = await api.put<{ profile: ServerProfile }>(`/api/servers/${serverId}/profiles/me`, { nickname: nickname.trim() || null, bio: bio.trim() || null, bannerColor })
      setProfile(saved); updateMemberProfile(serverId, saved)
      setStatus({ kind: 'saved', text: t('Saved.') })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Could not save.') })
    } finally { setBusy(false) }
  }
  // The server's name, or null while it isn't known: "this server" after a word, whole sentences where it would start one
  const known = server?.name ?? null
  const name = known ?? t('this server')
  const images = (saved: ServerProfile) => { setProfile(saved); updateMemberProfile(serverId, saved) }
  const dropImage = async (which: 'avatar' | 'banner') => {
    try { images((await api.delete<{ profile: ServerProfile }>(`/api/servers/${serverId}/profiles/me/${which}`)).profile) }
    catch { setStatus({ kind: 'error', text: t('That didn’t work. Try again.') }) }
  }
  const imageButton = 'h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-50 md:h-10'
  // A banner made for here (0.9.21), saved as it's made: what you set here (a colour chosen before is one of that colour),
  // and what the card shows when there's no picture
  const ownMade = designOf(own.bannerDesign, own.bannerColor)
  const shownMade = designOf(profile.bannerDesign, profile.bannerColor)
  const saveMade = async (design: BannerDesign | null) => {
    try {
      const { profile: saved } = await api.put<{ profile: ServerProfile }>(`/api/servers/${serverId}/profiles/me`, { bannerDesign: design, bannerColor: null })
      images(saved)
      setBannerColor(saved.own?.bannerColor ?? null)
    } catch (err) {
      const words = err instanceof ApiError ? err.message : t('That didn’t work. Try again.')
      if (design) throw new Error(words, { cause: err })
      setStatus({ kind: 'error', text: words })
    }
  }

  return (
    <form id="server-profile-form" onSubmit={save} className="relative">
      <p className="mb-6 text-sm text-muted">{known ? t('Only {{server}} sees these. Leave one empty to use your account’s.', { server: known }) : t('Only this server sees these. Leave one empty to use your account’s.')}</p>
      <div className="mb-1.5 flex items-baseline justify-between">
        <label htmlFor="server-nickname" className="text-sm font-semibold">{t('Nickname')}</label>
        {canChange && <span className="text-xs text-muted">{t('{{used, number}} of {{max, number}}', { used: nickname.length, max: NICKNAME_MAX })}</span>}
      </div>
      <input id="server-nickname" className={inputClass} maxLength={NICKNAME_MAX} placeholder={accountName} disabled={!canChange}
        value={nickname} onChange={(e) => { setNickname(e.target.value); setStatus(null) }} />
      <p className="mb-5 mt-1.5 flex gap-2 text-[13px] leading-relaxed text-muted">
        {canChange ? t('Shown in {{server}}’s messages, members list and mentions. Your account name, {{name}}, stays on your profile card.', { server: name, name: accountName })
          : <>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-0.5 shrink-0" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
              {known ? t('{{server}}’s roles don’t let you change your profile here. A moderator can set a nickname for you.', { server: known }) : t('This server’s roles don’t let you change your profile here. A moderator can set a nickname for you.')}
            </>}
      </p>
      <div className="mb-1.5 text-sm font-semibold">{t('Avatar in {{server}}', { server: name })}</div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Avatar id={profile.id} name={profile.name} image={profile.image} size={56} />
        <span className="flex-1 text-sm text-muted">{own.avatar ? t('Just for here') : t('Your account’s')}</span>
        <button type="button" disabled={!canChange} onClick={() => setCropping('avatar')} className={imageButton}>{own.avatar ? t('Change') : t('Use a different one here')}</button>
        {own.avatar && <button type="button" onClick={() => void dropImage('avatar')} className={imageButton}>{t('Use my account’s')}</button>}
      </div>
      <div className="mb-1.5 text-sm font-semibold">{t('Banner in {{server}}', { server: name })}</div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {profile.banner ? (
          <div className="h-16 w-40 overflow-hidden rounded-lg border border-line"><AnimImg src={profile.banner} alt="" className="block h-full w-full object-cover" /></div>
        ) : shownMade ? (
          <MadeBanner design={shownMade} className="h-16 w-40 overflow-hidden rounded-lg border border-line" />
        ) : (
          <div className="flex h-16 w-40 items-center justify-center rounded-lg border border-dashed border-faint text-[13px] text-muted">{t('No banner yet')}</div>
        )}
        <button type="button" disabled={!canChange} onClick={() => setCropping('banner')} className={imageButton}>{own.banner ? t('Change picture') : t('Upload a picture')}</button>
        <button type="button" disabled={!canChange} aria-expanded={making} onClick={() => setMaking(!making)} className={`${imageButton} ${making ? 'bg-selected' : ''}`}>{t('Make one')}</button>
        {own.banner && <button type="button" onClick={() => void dropImage('banner')} className={imageButton}>{t('Remove picture')}</button>}
        {!own.banner && ownMade && <button type="button" onClick={() => void saveMade(null)} className={imageButton}>{t('Remove')}</button>}
      </div>
      <p className="mb-5 mt-1.5 text-[13px] text-muted">{own.banner && ownMade
        ? t('Your picture is shown here. The banner you made is kept, and is shown again if you remove the picture.')
        : t('Without one of its own, your account’s banner is used here.')}</p>
      {making && (
        <div className="mb-6">
          <BannerMaker wide start={startingDesign(own.bannerDesign, own.bannerColor ?? account?.bannerColor)} onCancel={() => setMaking(false)}
            onSave={async (design) => { await saveMade(design); setMaking(false) }}
            preview={(design) => <ProfileBannerPreviews design={design} sub={server && account && server.ownerId === account.id ? ownerOf(server.ownerTitle, name) : t('{{role}} in {{server}}', { role: roleHere ?? t('Member'), server: name })} />} />
        </div>
      )}
      <label htmlFor="server-bio" className="mb-1.5 block text-sm font-semibold">{t('About, in {{server}}', { server: name })}</label>
      <Textarea id="server-bio" rows={3} maxLength={190} placeholder={t('Leave empty to use your account’s About')} disabled={!canChange}
        className={`${textareaClass} disabled:border-dashed disabled:bg-transparent`}
        value={bio} onChange={(e) => { setBio(e.target.value); setStatus(null) }} />
      {/* The card as people here see it (0.9.17): a banner color left at None is the account's, an empty About the account's */}
      <div className="mt-6 min-[1440px]:max-[2239px]:mt-0">
        <ProfileCardPreview serverId={serverId} serverName={name} name={nickname.trim() || accountName} image={profile.image} banner={profile.banner}
          bannerColor={profile.bannerColor} bannerDesign={profile.bannerDesign}
          sub={server && account && server.ownerId === account.id ? ownerOf(server.ownerTitle, name) : t('{{role}} in {{server}}', { role: roleHere ?? t('Member'), server: name })}
          about={bio.trim() || account?.bio || null}
          accountLine={nickname.trim() ? t('{{name}}, on {{host}}', { name: accountName, host: window.location.hostname }) : null} />
      </div>
      {status?.kind === 'error' && !dirty && <p role="alert" className="mt-3 text-sm text-danger">{status.text}</p>}
      <SaveBar form="server-profile-form" dirty={dirty} busy={busy} saved={status?.kind === 'saved'} error={status?.kind === 'error' ? status.text : undefined}
        onUndo={() => { setNickname(own.nickname ?? ''); setBio(own.bio ?? ''); setBannerColor(own.bannerColor ?? null); setStatus(null) }} />
      {cropping && (
        <ImageCropDialog kind={cropping} onClose={() => setCropping(null)}
          onSave={async (picked) => images((await api.uploadImage<{ profile: ServerProfile }>(`/api/servers/${serverId}/profiles/me/${cropping}`, picked)).profile)} />
      )}
    </form>
  )
}
