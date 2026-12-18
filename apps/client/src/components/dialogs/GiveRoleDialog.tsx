import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { INSTANCE_ADMIN_PERMISSIONS, INSTANCE_PERMISSION_INFO, InstancePermissions, hasInstanceAccess, runsTheInstance, tk, type InstanceAccess } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { labelList } from '../../lib/clock'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'

/** An instance role, as far as the warning needs it. */
interface Role { id: string; name: string; permissions: number; position: number }

/*
 * A warning before someone is given an instance role with administrative
 * power (0.9.13): it explains how far that power reaches, across all servers
 * and even the hardware.
 *
 * A role is judged by the permissions it holds, never by its name or its
 * place in the list: roles are an instance's own, any can be renamed, and a
 * role the Creator adds goes on top of the list whatever it holds. So it
 * asks when the role holds a permission that opens Instance admin
 * (INSTANCE_ADMIN_PERMISSIONS: a Host's own servers, bots and imports are not
 * among them) which the person does not hold already. A role that gives them
 * nothing of that kind, a step down among them, asks nothing.
 */

const P = InstancePermissions
// What a role reaches, in three parts; a clause is said only if the role holds every permission it names. Each is
// what the server allows for that permission and no more (routes/instanceAdmin, routes/instance, routes/signIn,
// routes/themes, routes/instanceSafety, routes/instanceStorage, routes/reports; an admin's view of a server: lib/access.ts). Acting on an
// account stops at accounts ranked below one's own (canManageAccount). Nothing here is about encryption.
const REACHES: { lead: string; parts: [number, string][] }[] = [
  { lead: tk('Every server, without joining it'), parts: [
    [P.VIEW_SERVERS, tk('open it and read its channels, private ones included, without changing anything')],
    [P.MODERATE_SERVERS, tk('post there, delete messages, time out, remove and ban members, lock it down, and handle its reports and held messages')],
    [P.LOCK_SETTINGS, tk('set and lock its name, icon, invites, video, files and onboarding')],
    [P.PUBLIC_SERVERS, tk('decide whether it is public')],
    [P.DELETE_SERVERS, tk('delete it')],
  ] },
  { lead: tk('Everyone ranked below them'), parts: [
    [P.MANAGE_USERS, tk('change their role, and deactivate or restore their account')],
    [P.RESET_PASSWORDS, tk('reset their password and turn off their 2FA, which is enough to sign in as them')],
    [P.REMOVE_AVATARS, tk('remove their avatar')],
    [P.MANAGE_USERS | P.ADD_ADMINS, tk('give them this same role')],
    [P.MANAGE_USERS | P.REMOVE_ADMINS, tk('and, from people at their own rank, take this same role away')],
  ] },
  { lead: tk('The instance, and how it uses the machine it runs on'), parts: [
    [P.MANAGE_ACCESS, tk('decide who may register and how people sign in (saving a sign-in provider restarts Slandr for everyone), and set the largest file people can attach, call limits and installed themes')],
    [P.MANAGE_EMAIL, tk('turn its email off, change the name it sends as, and propose a mail server or a new address for the Creator to approve')],
    [P.MANAGE_SAFETY, tk('keep the filters every server’s messages are read by')],
    [P.MANAGE_STORAGE, tk('see what fills its disk, and remove old files in messages (direct messages too), data waiting to be collected, deactivated accounts’ avatars and files nothing refers to, to make room')],
    [P.EDIT_ABOUT, tk('write the rules everyone accepts')],
    [P.MANAGE_ROLES, tk('create and change the roles below theirs')],
    [P.HANDLE_REPORTS, tk('read and act on reports about direct messages and profiles')],
    [P.VIEW_AUDIT_LOG, tk('read the Audit log')],
  ] },
]
const reachesOf = (permissions: number) =>
  REACHES.map((r) => ({ lead: r.lead, parts: r.parts.filter(([bits]) => (permissions & bits) === bits).map(([, words]) => words) })).filter((r) => r.parts.length > 0)

/**
 * Whether giving `role` to someone whose role holds `held` asks first: when it would give them a permission that
 * opens Instance admin which they do not hold. 'all' when the role reaches servers, people and the instance (the
 * full warning), 'some' otherwise.
 */
export function roleWarning(role: Role, held: number): 'all' | 'some' | null {
  const power = role.permissions & INSTANCE_ADMIN_PERMISSIONS
  if ((power & ~held) === 0) return null
  return reachesOf(role.permissions).length === REACHES.length ? 'all' : 'some'
}

/**
 * Whether whoever gives `role` could take it back afterwards. Someone with it stands at that role's rank, and the
 * role of someone at your own rank is changed only with Remove admins (canManageAccount), which the Admin role an
 * instance starts with does not hold: an Admin who makes an Admin cannot undo it. The Creator always can.
 */
export function canTakeBack(me: InstanceAccess | null | undefined, role: Role) {
  if (!me || me.isCreator) return true
  return role.position < (me.rank ?? 0) || hasInstanceAccess(me, InstancePermissions.REMOVE_ADMINS)
}

/** "Give Mara the Admin role?": what the role lets them do, from its real permissions. Cancel has the keyboard as it opens. */
export function GiveRoleDialog({ name, role: asked, lasting = false, noPassword = false, run, onDone, onClose }: {
  name: string; role: Role
  // The giver could not take it back (canTakeBack): the dialog says so
  lasting?: boolean
  // They have no password (0.9.13): a role that runs the instance isn't given until they set one
  noPassword?: boolean
  run: () => Promise<unknown>; onDone: () => void; onClose: () => void
}) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const said = useId()
  // The role as it is now: the list behind this dialog may be minutes old, and the warning is for what the role holds today
  const [role, setRole] = useState(asked)
  useEffect(() => {
    let here = true
    api.get<{ roles: Role[] }>('/api/instance/roles').then(({ roles }) => { const now = roles.find((r) => r.id === asked.id); if (here && now) setRole(now) }).catch(() => undefined)
    return () => { here = false }
  }, [asked.id])
  // The keyboard starts on Cancel, the button that changes nothing. Without scrolling to it: on a phone the words are
  // taller than the screen, and a dialog that opened at its buttons would show its end first.
  const cancel = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { cancel.current?.focus({ preventScroll: true }) }, [])
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await run()
      onDone()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  // Once the request is on its way the dialog stays until it is answered: closed meanwhile, the role would still change, unseen
  const close = () => { if (!busy) onClose() }
  const reaches = reachesOf(role.permissions)
  const all = reaches.length === REACHES.length
  const held = INSTANCE_PERMISSION_INFO.filter((p) => (role.permissions & InstancePermissions[p.key]) !== 0).map((p) => t(p.label))
  const blocked = noPassword && runsTheInstance(role.permissions)
  return (
    <Modal title={t('Give {{name}} the {{role}} role?', { name, role: role.name })} onClose={close} width={all ? 540 : 480} describedBy={said}>
      <div id={said} className="text-[15px] leading-relaxed text-muted">
        <p>{all ? t('With it {{name}} can reach every server on {{instance}}, everyone ranked below them, and the instance itself.', { name, instance: instanceName }) : t('With it {{name}} can, on {{instance}}:', { name, instance: instanceName })}</p>
        <ul className="mt-3 flex flex-col gap-2.5">
          {reaches.map((r) => (
            <li key={r.lead}><Trans t={t}><span className="font-semibold text-ink">{{ lead: t(r.lead) }}:</span> {{ parts: r.parts.map((part) => t(part)).join('; ') }}.</Trans></li>
          ))}
        </ul>
        {all
          ? <p className="mt-3 text-ink">{t('Give it only to someone you would trust with the whole community.')}</p>
          : <p className="mt-3">{t('On the Roles page this role has: {{permissions}}.', { permissions: labelList(held) })}</p>}
        {lasting && <p className="mt-3 text-ink">{t('You won’t be able to take it back yourself: {{name}} will hold your own rank, and only the Creator, or someone whose role has Remove admins, can change that.', { name })}</p>}
        <p className="mt-3">{t('This is recorded in the Audit log.')}</p>
        {blocked && <p className="mt-3 font-semibold text-ink">{t('{{name}} needs a password before they can hold {{role}}: they can set one under Security.', { name, role: role.name })}</p>}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-col-reverse gap-3 md:flex-row md:justify-end">
        <button ref={cancel} className={secondaryButton} disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button className={`${primaryButton} min-w-0`} disabled={busy || blocked} onClick={() => void go()}><span className="truncate">{t('Give {{role}}', { role: role.name })}</span></button>
      </div>
    </Modal>
  )
}
