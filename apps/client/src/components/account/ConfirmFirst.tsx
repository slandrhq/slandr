import { create } from 'zustand'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { ApiError } from '../../lib/api'
import { Modal, primaryButton } from '../ui/Modal'
import { ConfirmItsYouDialog } from './Passkeys'

/*
 * Confirm it's you, wherever the server asks for it (0.9.18, part five): before a bot token is made, a bot added to a
 * server, a role given admin permissions or given to someone, the instance handed on, a reset link made and someone's
 * 2FA turned off. Each is a way in that outlasts the session, so a borrowed one must not leave it. The request is sent; when it comes back 403
 * CONFIRM_FIRST, the dialog asks (the password, and the code when 2FA is on), and the same request goes again. An
 * account with no password is asked to sign in again instead, since there is nothing to type (or, with nothing left to
 * sign in with, to set a password first). A second request asked while one waits waits its turn. Cancel leaves it unsent,
 * and the caller hears the server's refusal, as it would have without this.
 */

// `stranded`: no password, no passkey and no sign-in provider left (one was dropped, or turned off), so signing in
// again isn't possible either; `emailOn`: whether a reset link can come by email
interface Asking { why: string; twoFactor: boolean; hasPassword: boolean; stranded: boolean; emailOn: boolean; answer: (confirmed: boolean) => void }
const useAsking = create<{ asking: Asking | null }>(() => ({ asking: null }))

const asksFirst = (err: unknown): err is ApiError => err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST'

// One question at a time: a second one asked while the first is open waits for it, rather than closing it
let queue: Promise<unknown> = Promise.resolve()

/**
 * Send it; if the server asks Confirm it's you first, ask, and send it again once confirmed. `why`: the dialog's first
 * sentence, one of CONFIRM_WHY's (a phrase marked for the catalog: the dialog translates it as it draws it).
 */
export async function withConfirm<T>(why: string, send: () => Promise<T>): Promise<T> {
  try {
    return await send()
  } catch (err) {
    if (!asksFirst(err)) throw err
    const asked = queue.then(() => new Promise<boolean>((answer) => {
      useAsking.setState({ asking: { why, twoFactor: !!err.body.twoFactor, hasPassword: err.body.hasPassword !== false, stranded: err.body.stranded === true, emailOn: err.body.emailOn === true, answer } })
    }))
    queue = asked.catch(() => undefined)
    if (!(await asked)) throw err
    return send()
  }
}

/** The dialog withConfirm opens, drawn once for the whole app (App.tsx), over whatever dialog asked. */
export function ConfirmFirstHost() {
  const { t } = useTranslation()
  const asking = useAsking((s) => s.asking)
  if (!asking) return null
  const why = t(asking.why)
  const done = (confirmed: boolean) => { useAsking.setState({ asking: null }); asking.answer(confirmed) }
  if (!asking.hasPassword) {
    return (
      <Modal title={asking.stranded ? t('Set a password first') : t('Sign in again first')} onClose={() => done(false)}>
        <p className="text-sm leading-normal text-muted">
          {why}{' '}
          {!asking.stranded
            ? t('Your account has no password, so there is nothing to ask for here. Sign out, sign in again the way you usually do, and come back within 5 minutes.')
            : asking.emailOn
              ? t('Your account has no password and nothing left to sign in with. Set a password under Security: a link to choose one goes to your email address.')
              : t('Your account has no password and nothing left to sign in with. Ask an Admin for a reset link, choose a password with it, and come back.')}
        </p>
        <div className="mt-5 flex justify-end">
          <button type="button" className={primaryButton} onClick={() => done(false)}>{t('Close')}</button>
        </div>
      </Modal>
    )
  }
  return <ConfirmItsYouDialog why={why} twoFactor={asking.twoFactor} onConfirmed={() => done(true)} onClose={() => done(false)} />
}

/** The first sentence of each, saying why it is asked (marked for the catalog; the dialog translates it). */
export const CONFIRM_WHY = {
  bot: tk('A bot’s token lets whoever holds it act as the bot, even after you sign out everywhere.'),
  addBot: tk('Adding a bot lets whoever holds its token act in this server, even after you sign out everywhere.'),
  adminRole: tk('A role with admin permissions is a way into the Control panel for everyone who holds it.'),
  giveAdminRole: tk('This role runs the instance: whoever holds it can open the Control panel.'),
  creator: tk('Handing the instance on gives someone else everything you hold here.'),
  resetLink: tk('A reset link lets whoever holds it choose a new password for that account.'),
  twoFactorOff: tk('With 2FA off, their password alone signs them in.'),
  approveDevice: tk('Approving a device hands it the keys to your encrypted conversations.'),
  startOver: tk('Starting over signs out every other device of yours and takes them out of your encrypted conversations.'),
  removeDevice: tk('Removing a device signs it out and takes it out of your encrypted conversations.'),
  newRecoveryKey: tk('A new recovery key changes the key your encrypted conversations are backed up with.'),
  claimStorage: tk('Once the storage is this instance’s, cleaning up removes files this instance’s database doesn’t name.'),
}
