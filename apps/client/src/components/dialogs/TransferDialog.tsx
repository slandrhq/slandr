import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TRANSFER_EXPIRY_DAYS, phraseMatches, relinquishPhrase } from '@slandr/shared'
import type { TFunction } from 'i18next'
import { api, ApiError } from '../../lib/api'
import type { Role, Transfer, TransferCandidate } from '../../lib/types'
import { Avatar } from '../ui/Avatar'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { monthYear, unitWords } from '../../lib/clock'
import { byTitle, useOwnerTitle } from '../../lib/ownerTitle'

const slotsAfter = (c: TransferCandidate, t: TFunction) =>
  c.limit === null ? t('No server limit') : t('{{owned}} of {{limit}} server slots used, {{after}} of {{limit}} after', { owned: c.owned, limit: c.limit, after: c.owned + 1 })

/** The roles one may keep (0.9.21): every role of the server's but @everyone, highest first. */
const keepable = (roles: Role[]) => roles.filter((r) => !r.isEveryone && r.position > 0).sort((a, b) => b.position - a.position)

/**
 * Transfer ownership (4.4): choose who, then confirm with the sentence and
 * your password, and the role you keep (0.9.21: the Provost by default, any
 * other role, or none). They still have to accept.
 */
export function TransferDialog({ serverId, serverName, onSent, onClose }: {
  serverId: string
  serverName: string
  onSent: (transfer: Transfer) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  // The new Principal, in the server's own word for its owner (0.9.20)
  const titled = useOwnerTitle(serverId)
  const [candidates, setCandidates] = useState<TransferCandidate[] | null>(null)
  const [picked, setPicked] = useState<TransferCandidate | null>(null)
  const [step, setStep] = useState<'choose' | 'confirm'>('choose')
  const [phrase, setPhrase] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The role you keep: a role's id, or 'none'. Starts on the Provost (the role the server was set up with, by its
  // mark), else the highest role, else none
  const [roles, setRoles] = useState<Role[]>([])
  const [keep, setKeep] = useState<string>('')
  // The roles couldn't be read: the list says so (not "Loading" for good), and the server's default applies
  const [rolesFailed, setRolesFailed] = useState(false)

  useEffect(() => {
    api.get<{ candidates: TransferCandidate[] }>(`/api/servers/${serverId}/transfer/candidates`)
      .then(({ candidates }) => setCandidates(candidates))
      .catch(() => setError(t('Could not load the members.')))
    api.get<{ roles: Role[] }>(`/api/servers/${serverId}/roles`)
      .then(({ roles }) => {
        const list = keepable(roles)
        setRoles(list)
        setKeep((list.find((r) => r.seeded === 'provost') ?? list[0])?.id ?? 'none')
      })
      // Not loaded: nothing is sent, and the server keeps its default (the Provost, else the highest role)
      .catch(() => { setKeep(''); setRolesFailed(true) })
  }, [serverId]) // eslint-disable-line react-hooks/exhaustive-deps

  const kept = roles.find((r) => r.id === keep) ?? null

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!picked) return
    setBusy(true)
    setError('')
    try {
      const { transfer } = await api.post<{ transfer: Transfer }>(`/api/servers/${serverId}/transfer`, { toUserId: picked.id, phrase, password, ...(keep && { keepRoleId: keep }) })
      onSent(transfer)
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not send the request.'))
      setBusy(false)
    }
  }

  return (
    <Modal title={t('Transfer {{server}}', { server: serverName })} onClose={onClose} width={560}>
      {step === 'choose' ? (
        <>
          <p className="mb-4 text-[15px] text-muted">{byTitle(titled, () => t('Choose the new Principal.'), (title) => t('Choose the new {{title}}.', { title }))}</p>
          {candidates?.length === 0 && <p className="text-sm text-muted">{t("There's nobody else in {{server}} yet.", { server: serverName })}</p>}
          <div role="radiogroup" aria-label={byTitle(titled, () => t('New Principal'), (title) => t('New {{title}}', { title }))} className="max-h-80 space-y-1 overflow-y-auto">
            {candidates?.map((c) => (
              <label key={c.id} className={`flex items-center gap-3 rounded-10 px-3 py-2.5 ${c.eligible ? 'cursor-pointer hover:bg-hover' : 'cursor-not-allowed opacity-55'} ${picked?.id === c.id ? 'bg-selected' : ''}`}>
                <input type="radio" name="new-master" className="h-4 w-4 accent-accent" disabled={!c.eligible}
                  checked={picked?.id === c.id} onChange={() => setPicked(c)} aria-label={`${c.name}. ${c.reason}`} />
                <Avatar id={c.id} name={c.name} image={c.image} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold">{c.name}</span>
                  <span className="block text-[13px] text-muted">{c.reason}</span>
                </span>
              </label>
            ))}
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
            <button className={primaryButton} disabled={!picked} onClick={() => setStep('confirm')}>{t('Continue')}</button>
          </div>
        </>
      ) : picked && (
        <form onSubmit={send}>
          <ul className="list-disc space-y-1.5 pl-5 text-[15px]">
            <li>{byTitle(titled,
              () => t('{{name}} has to accept. Until then you stay Principal and can cancel.', { name: picked.name }),
              (title) => t('{{name}} has to accept. Until then you stay {{title}} and can cancel.', { name: picked.name, title }))}</li>
            <li>{kept
              ? t('Once they accept, you have the {{role}} role, and only that one.', { role: kept.name })
              : keep === 'none' ? t('Once they accept, you keep no role in {{server}}: a member like any other.', { server: serverName })
                : t('Once they accept, you have the role {{server}} was set up with, or else its highest role.', { server: serverName })}</li>
            <li>{t('The request expires after {{length}}.', { length: unitWords(TRANSFER_EXPIRY_DAYS, 'day') })}</li>
          </ul>
          <div className="mt-4 flex items-center gap-3 rounded-14 border border-line bg-surface p-3.5">
            <Avatar id={picked.id} name={picked.name} image={picked.image} size={40} />
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold">{picked.name}</span>
              <span className="block text-[13px] text-muted">
                {t('Joined {{date}}', { date: monthYear(picked.joinedAt) })} · {slotsAfter(picked, t)}
              </span>
            </span>
          </div>
          <label htmlFor="keep-role" className={`${labelClass} mt-5`}>{t('The role you keep')}</label>
          {/* Board 21.4-2: each role with its colour and how many hold it, the Provost marked; None apart, last */}
          <Select id="keep-role" variant="field" className="w-full" label={t('The role you keep')} value={keep} onChange={setKeep} disabled={rolesFailed} placeholder={rolesFailed ? t('The roles couldn’t be loaded') : t('Loading roles…')}
            options={[
              ...roles.map((r) => ({ value: r.id, label: r.name, dot: r.color ?? 'ring',
                hint: r.seeded === 'provost' ? t('The role {{server}} was set up with', { server: serverName }) : t('{{count}} people', { count: r.memberCount, defaultValue_one: '{{count}} person' }) })),
              { value: 'none', label: t('None'), dot: 'ring', hint: t('Step back entirely: you keep only what Members have'), apart: true },
            ]} />
          <p className="mt-1.5 text-[13px] text-muted">{byTitle(titled,
            () => t('Any role, or none. The new Principal can change it later, as for anyone.'),
            (title) => t('Any role, or none. The new {{title}} can change it later, as for anyone.', { title }))}</p>
          <label htmlFor="relinquish" className={`${labelClass} mt-5`}>{t('Type "{{phrase}}"', { phrase: relinquishPhrase(picked.name) })}</label>
          <input id="relinquish" className={inputClass} autoComplete="off" value={phrase} onChange={(e) => setPhrase(e.target.value)} />
          <label htmlFor="transfer-password" className={`${labelClass} mt-4`}>{t('Your password')}</label>
          <input id="transfer-password" type="password" autoComplete="current-password" className={inputClass}
            value={password} onChange={(e) => setPassword(e.target.value)} required />
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" className={secondaryButton} onClick={() => { setStep('choose'); setError('') }}>{t('Back')}</button>
            <button type="submit" className={dangerButton}
              disabled={busy || !password || !phraseMatches(phrase, picked.name)}>
              {t('Send request')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
