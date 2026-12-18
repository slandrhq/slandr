import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { api, ApiError, inBackground } from '../../lib/api'
import type { Transfer } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { useTransferStore } from '../../stores/transferStore'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { shortDate } from '../../lib/clock'
import { byTitle } from '../../lib/ownerTitle'

const day = shortDate

/** "Become Principal of <server>?" (4.4, the recipient's side), in the server's own word for its owner (0.9.20). */
function ReviewTransfer({ transfer, onClose }: { transfer: Transfer; onClose: () => void }) {
  const { t } = useTranslation()
  const ownership = useServerStore((s) => s.ownership)
  const loadOwnership = useServerStore((s) => s.loadOwnership)
  const loadServers = useServerStore((s) => s.loadServers)
  const loadAccess = useServerStore((s) => s.loadAccess)
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { inBackground(loadOwnership()) }, [loadOwnership])

  const answer = async (accept: boolean) => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/servers/${transfer.server.id}/transfer/${accept ? 'accept' : 'decline'}`)
      onClose()
      if (accept) {
        await Promise.all([loadServers(), loadAccess(transfer.server.id), loadOwnership()])
        navigate(`/channels/${transfer.server.id}`)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Something went wrong. Try again.'))
      setBusy(false)
    }
  }

  const slotLine = !ownership ? null
    : ownership.limit === null ? t('You have no server limit.')
    : t('It uses one of your server slots: {{used}} of {{limit}} used after.', { used: ownership.owned + 1, limit: ownership.limit })

  return (
    <Modal title={byTitle(transfer.server.ownerTitle,
      () => t('Become Principal of {{server}}?', { server: transfer.server.name }),
      (title) => t('Become {{title}} of {{server}}?', { title, server: transfer.server.name }))} onClose={onClose}>
      <p className="text-[15px] text-muted">{t('{{from}} wants to hand {{server}} to you.', { from: transfer.from.name, server: transfer.server.name })}</p>
      <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[15px]">
        <li>{t("You'll own it: every permission, and only you can delete it or hand it on.")}</li>
        {slotLine && <li>{slotLine}</li>}
        <li className="font-semibold">{transfer.keep.kind === 'role' && transfer.keep.role
          ? (transfer.keep.role.administrator
            ? t('{{from}} keeps the {{role}} role, which holds Administrator.', { from: transfer.from.name, role: transfer.keep.role.name })
            : t('{{from}} keeps the {{role}} role.', { from: transfer.from.name, role: transfer.keep.role.name }))
          : t('{{from}} keeps no role there.', { from: transfer.from.name })}</li>
      </ul>
      <p className="mt-4 text-[13px] text-muted">{t('This request expires on {{date}}.', { date: day(transfer.expiresAt) })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void answer(false)}>{t('Decline')}</button>
        <button className={primaryButton} disabled={busy} onClick={() => void answer(true)}>{t('Accept')}</button>
      </div>
    </Modal>
  )
}

/**
 * How your request ended when it was accepted, with the role you kept (0.9.21): the one you chose, none, or none
 * because the role you chose was deleted before they accepted.
 */
function Accepted({ transfer: one }: { transfer: Transfer }) {
  const { t } = useTranslation()
  const to = one.to.name, server = one.server.name, role = one.keep.role?.name ?? ''
  if (one.keep.kind === 'role') return byTitle(one.server.ownerTitle,
    () => t("{{to}} accepted. They're now Principal of {{server}}, and you have the {{role}} role.", { to, server, role }),
    (title) => t("{{to}} accepted. They're now {{title}} of {{server}}, and you have the {{role}} role.", { to, title, server, role }))
  if (one.keep.kind === 'gone' && role) return byTitle(one.server.ownerTitle,
    () => t("{{to}} accepted. They're now Principal of {{server}}. The {{role}} role you chose was deleted before they accepted, so you have no role there.", { to, server, role }),
    (title) => t("{{to}} accepted. They're now {{title}} of {{server}}. The {{role}} role you chose was deleted before they accepted, so you have no role there.", { to, title, server, role }))
  return byTitle(one.server.ownerTitle,
    () => t("{{to}} accepted. They're now Principal of {{server}}, and you keep no role there.", { to, server }),
    (title) => t("{{to}} accepted. They're now {{title}} of {{server}}, and you keep no role there.", { to, title, server }))
}

/**
 * Ownership transfers that need you: requests to answer, and how your own
 * requests ended. Shown under the header wherever you are.
 */
export function TransferNotices() {
  const { t } = useTranslation()
  const incoming = useTransferStore((s) => s.incoming)
  const outcomes = useTransferStore((s) => s.outcomes)
  const loadIncoming = useTransferStore((s) => s.loadIncoming)
  const dismiss = useTransferStore((s) => s.dismiss)
  const [reviewing, setReviewing] = useState<Transfer | null>(null)
  useEffect(() => { inBackground(loadIncoming()) }, [loadIncoming])

  if (incoming.length === 0 && outcomes.length === 0) return null
  return (
    <div className="shrink-0 space-y-px border-b border-line">
      {incoming.map((one) => (
        <div key={one.id} role="status" className="flex items-center gap-4 bg-accent-soft px-6 py-2.5 text-sm text-accent-ink">
          <span className="flex-1">
            {one.server.ownerTitle
              ? <Trans t={t}>{{ from: one.from.name }} wants to make you {{ title: one.server.ownerTitle }} of <strong>{{ server: one.server.name }}</strong>.</Trans>
              : <Trans t={t}>{{ from: one.from.name }} wants to make you Principal of <strong>{{ server: one.server.name }}</strong>.</Trans>}
          </span>
          <button className="h-9 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-dark" onClick={() => setReviewing(one)}>{t('Review')}</button>
        </div>
      ))}
      {outcomes.map((one) => (
        <div key={one.id} role="status" className="flex items-center gap-4 bg-sidebar px-6 py-2.5 text-sm">
          <span className="flex-1">
            {one.status === 'accepted'
              ? <Accepted transfer={one} />
              : byTitle(one.server.ownerTitle,
                () => t('{{to}} declined. You stay Principal of {{server}}.', { to: one.to.name, server: one.server.name }),
                (title) => t('{{to}} declined. You stay {{title}} of {{server}}.', { to: one.to.name, title, server: one.server.name }))}
          </span>
          <button aria-label={t('Dismiss')} className="flex h-8 w-8 items-center justify-center rounded-pill hover:bg-hover" onClick={() => dismiss(one.id)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      ))}
      {reviewing && <ReviewTransfer transfer={reviewing} onClose={() => setReviewing(null)} />}
    </div>
  )
}
