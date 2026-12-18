import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Permissions, VANITY_SLUG, hasPermission, type VanityView } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo } from '../../lib/time'
import type { ServerInvite } from '../../lib/types'
import { InviteDialog } from '../../components/dialogs/InviteDialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Bone, BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { useServerStore } from '../../stores/serverStore'
import { primaryButton, reach, reachPillEdged } from '../../components/ui/Modal'
import { PageHeader } from '../../components/layout/SettingsPage'

function uses(i: ServerInvite) {
  return i.maxUses === null ? i18n.t('{{count}} used · no limit', { count: i.useCount }) : i18n.t('{{used}} of {{max}}', { used: i.useCount, max: i.maxUses })
}

/** When a live invite expires, as the row says it: "Expires in 3 hours" (a message per case). */
function expires(i: ServerInvite) {
  const t = i18n.t.bind(i18n)
  const hours = (new Date(i.expiresAt!).getTime() - Date.now()) / 3_600_000
  if (hours < 1) return t('Expires in under an hour')
  if (hours < 24) return t('Expires in {{count}} hours', { count: Math.round(hours), defaultValue_one: 'Expires in {{count}} hour' })
  return t('Expires in {{count}} days', { count: Math.round(hours / 24), defaultValue_one: 'Expires in {{count}} day' })
}

/**
 * The server's own link (0.9.2): a word in place of a random code,
 * /i/workshop. For Manage server; hidden from everyone else (the route
 * answers 403 or 404 to them).
 */
function VanityLink({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const base = `/api/servers/${serverId}/invites/vanity`
  // undefined until the answer: null when there is no link for you to see (the route answers 403 or 404)
  const [vanity, setVanity] = useState<VanityView | null | undefined>(undefined)
  const [editing, setEditing] = useState(false)
  const [slug, setSlug] = useState('')
  const [state, setState] = useState<{ kind: 'idle' | 'checking' | 'free' | 'taken' | 'reserved' | 'invalid' }>({ kind: 'idle' })
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  // Whether the section is coming at all: only Manage server gets an answer, so only then is its shape drawn
  const access = useServerStore((s) => s.access[serverId])
  const manages = !!access && (access.isOwner || hasPermission(access.permissions, Permissions.MANAGE_SERVER))
  useEffect(() => {
    api.get<{ vanity: VanityView }>(base).then((r) => setVanity(r.vanity)).catch(() => setVanity(null))
  }, [base])

  // Ask whether the word is free, a moment after typing stops.
  const word = slug.trim().toLowerCase()
  const showForm = editing || (!!vanity && !vanity.slug)
  useEffect(() => {
    if (!showForm || !word) return setState({ kind: 'idle' })
    if (!VANITY_SLUG.test(word)) return setState({ kind: word.length < 3 ? 'idle' : 'invalid' })
    setState({ kind: 'checking' })
    let live = true
    const timer = setTimeout(() => {
      api.get<{ available: boolean; reason?: 'taken' | 'reserved' | 'invalid' }>(`${base}/check?slug=${encodeURIComponent(word)}`)
        .then((r) => { if (live) setState({ kind: r.available ? 'free' : r.reason === 'reserved' || r.reason === 'invalid' ? r.reason : 'taken' }) })
        .catch(() => { if (live) setState({ kind: 'idle' }) })
    }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [base, showForm, word])

  if (vanity === undefined) {
    if (!manages) return null
    // The card of a server that has no link yet (the form), the usual answer; the whole card waits with its frame
    return (
      <Bones label={t('Loading the server’s own link')}>
        <div className="mb-8 rounded-2xl border border-line bg-surface p-6">
          <Bone className="my-1.5 h-5" style={{ width: '38%' }} />
          <Bone className="mt-3 h-3 max-w-[620px]" style={{ width: '88%' }} />
          <Bone className="mt-2 h-3 max-w-[620px]" style={{ width: '54%' }} />
          <Bone className="mt-2 h-3 sm:hidden" style={{ width: '90%' }} />
          <Bone className="mt-2 h-3 sm:hidden" style={{ width: '70%' }} />
          <Bone className="mt-6 h-3 w-10" />
          <Bone className="mt-3 h-12 w-full max-w-[620px] rounded-xl" />
          <Bone className="mt-2 h-12 w-[110px] rounded-pill sm:hidden" />
          <Bone className="mt-4 h-3" style={{ width: '32%' }} />
          <Bone className="mt-[9px] h-3" style={{ width: '60%' }} />
          <Bone className="mt-2 h-3 sm:hidden" style={{ width: '44%' }} />
        </div>
      </Bones>
    )
  }
  if (!vanity) return null
  const host = window.location.host
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await api.put<{ vanity: VanityView }>(base, { slug: word })
      setVanity(r.vanity)
      setEditing(false)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save the link.'))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setError('')
    try {
      await api.delete(base)
      setVanity({ ...vanity, slug: null, uses: 0 })
    } catch {
      setError(t('Could not remove the link.'))
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/i/${vanity.slug}`)
      setNote(t('Copied.'))
    } catch {
      setNote(t('Select the link and copy it.'))
    }
  }
  const message = { idle: '', checking: t('Checking…'), free: t('{{link}} is free.', { link: `${host}/i/${word}` }), taken: t('Another server here uses “{{word}}”.', { word }), reserved: t('“{{word}}” can’t be used as a link.', { word }), invalid: t('Use 3 to 32 letters, numbers or hyphens.') }[state.kind]
  const bad = state.kind === 'taken' || state.kind === 'reserved' || state.kind === 'invalid'

  return (
    <section aria-labelledby="vanity-h" className="mb-8 rounded-2xl border border-line bg-surface p-6">
      <h2 id="vanity-h" className="text-[19px] font-semibold">{t('{{server}}’s own link', { server: serverName })}</h2>
      <p className="mt-1.5 max-w-[620px] text-sm leading-relaxed text-muted">{t('A word of your choosing instead of a random code. It never expires or runs out, and anyone who has it can join, so post it only where you’d post an invite.')}</p>
      {!vanity.allowed && <p role="note" className="mt-4 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-relaxed">{vanity.slug
        ? t('This server can’t have a link that never expires right now, so its link has stopped working. The word stays yours. An instance Admin decides this.')
        : t('This server can’t have a link that never expires right now. An instance Admin decides this.')}</p>}
      {vanity.allowed && showForm && (
        <form onSubmit={(e) => { e.preventDefault(); void save() }} className="mt-4">
          <label htmlFor="vanity-in" className="mb-1.5 block text-[13px] font-semibold text-muted">{t('Link')}</label>
          <div className="flex max-w-[620px] flex-wrap gap-2">
            <div className={`flex h-12 min-w-0 flex-1 basis-[260px] items-center overflow-hidden rounded-xl border bg-paper focus-within:border-accent ${bad ? 'border-danger' : 'border-edge'}`}>
              <span className="shrink-0 pl-3.5 font-mono text-[14px] text-muted">{host}/i/</span>
              <input id="vanity-in" value={slug} onChange={(e) => setSlug(e.target.value)} maxLength={32} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={t('a-word', { context: 'link' })} aria-describedby="vanity-msg"
                className="h-full min-w-0 flex-1 bg-transparent pr-3 font-mono text-[14px] outline-none" />
            </div>
            <button type="submit" disabled={busy || state.kind !== 'free'} className="h-12 rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent disabled:opacity-50">{t('Save link')}</button>
            {vanity.slug && <button type="button" onClick={() => setEditing(false)} className="h-12 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Cancel')}</button>}
          </div>
          <p id="vanity-msg" role="status" className={`mt-2 min-h-[20px] text-sm ${bad ? 'text-danger' : state.kind === 'free' ? 'text-ok' : 'text-muted'}`}>{message}</p>
          <p className="text-[13px] text-muted">{t('3 to 32 letters, numbers or hyphens. One link per server, and it can change once a day.')}</p>
        </form>
      )}
      {vanity.slug && !showForm && (
        <>
          <div className="mt-4 flex max-w-[620px] flex-wrap gap-2">
            <input aria-label={t('{{server}}’s link', { server: serverName })} readOnly value={`${host}/i/${vanity.slug}`} onFocus={(e) => e.currentTarget.select()}
              className="h-12 min-w-0 flex-1 basis-[260px] rounded-xl border border-edge bg-paper px-3.5 font-mono text-[14px] outline-none focus:border-accent" />
            <button onClick={() => void copy()} className="h-12 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Copy')}</button>
            <button onClick={() => { setSlug(vanity.slug ?? ''); setEditing(true) }} disabled={!!vanity.changeableAt || !vanity.allowed} className="h-12 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover disabled:opacity-50">{t('Change')}</button>
          </div>
          <p className="mt-2 text-[13px] text-muted">
            {note && <span role="status">{note} </span>}
            {t('Used {{count}} times.', { count: vanity.uses, defaultValue_one: 'Used once.' })} {vanity.changeableAt ? t('It can change again {{when}}.', { when: timeAgo(vanity.changeableAt) }) : t('Changing it frees the word for another server.')}{' '}
            <button onClick={() => void remove()} className={`${reach} font-semibold text-accent underline before:inset-x-0 before:-top-2 before:h-11`}>{t('Remove the link')}</button>
          </p>
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </section>
  )
}

/** Every invite to this server, with who made it, uses, expiry and landing channel (4.3). */
export function ServerInvitesPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const [invites, setInvites] = useState<ServerInvite[] | null>(null)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const settling = useSettle(!!invites)

  const load = useCallback(() => {
    api.get<{ invites: ServerInvite[] }>(`/api/servers/${serverId}/invites`)
      .then(({ invites }) => setInvites(invites))
      .catch(() => setError(t('Could not load invites.')))
  }, [serverId, t])
  useEffect(load, [load])

  const revoke = async (invite: ServerInvite) => {
    setError('')
    try {
      await api.delete(`/api/servers/${serverId}/invites/${invite.id}`)
      setInvites((list) => list?.filter((i) => i.id !== invite.id) ?? null)
    } catch {
      setError(t('Could not revoke that invite.'))
    }
  }

  return (
    <>
      <PageHeader title={t('Invites')} count={invites ? invites.length : error ? null : undefined} noun={(count) => t('{{count, number}} invites', { count, defaultValue_one: '{{count, number}} invite' })} sub={t('Links that let people join {{server}}.', { server: serverName })}
        action={(
          <button onClick={() => setCreating(true)} className={`${primaryButton} gap-2`}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {t('New invite')}
          </button>
        )} />
      <VanityLink serverId={serverId} serverName={serverName} />
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {invites?.length === 0 && <EmptyState title={t('No invites yet')} />}
      {!invites && !error && <Bones label={t('Loading invites')}><BoneRows rows={3} picture={0} row="min-h-[68px] items-center gap-3.5 border-b border-line py-2 max-sm:min-h-[78px]" end="h-9 w-[82px] rounded-pill" /></Bones>}
      <ul className={settling ? 'settle-rows' : undefined}>
        {invites?.map((i) => (
          <li key={i.id} className={`flex min-h-[68px] items-center gap-3.5 border-b border-line py-2 ${i.expired || i.usedUp ? 'opacity-60' : ''}`}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold">{window.location.host}/i/{i.code}</div>
              <div className="text-[13px] text-muted">
                {t('Created by {{name}}', { name: i.creator.name })} · {uses(i)} · <span className={i.expired ? 'font-semibold text-danger' : ''}>{i.expired ? t('Expired') : i.expiresAt ? expires(i) : t('Never expires')}</span>
                {i.channel && <> · {t('Drops into {{channel}}', { channel: `#${i.channel.name}` })}</>}
                {i.grantsHost && <> · {t('Makes a Host')}</>}
                {i.forGroup && <> · {t('For a group')}</>}
              </div>
            </div>
            <button onClick={() => void revoke(i)} aria-label={t('Revoke invite {{code}}', { code: i.code })} className={`${reachPillEdged} h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover`}>
              {t('Revoke')}
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-[13px] text-muted">{t('These invites only work for {{server}}. Open registration for the whole instance is an Admin setting under Control panel → Access.', { server: serverName })}</p>
      {creating && <InviteDialog serverId={serverId} serverName={serverName} onCreated={load} onClose={() => setCreating(false)} />}
    </>
  )
}
