import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { api, ApiError, inBackground } from '../../lib/api'
import type { ServerSummary } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { ImageCropDialog, type CroppedImage } from './ImageCropDialog'
import { ServerIconEditor, type IconChoice } from './ServerIconEditor'
import { ServerIconColors } from '@slandr/shared'
import { unlessArrived } from '../../lib/leaveGuard'

export function CreateServerDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The icon (4.1): letters on a color (a new server starts on a random one),
  // or an image, cropped before the server exists and uploaded after.
  const [choice, setChoice] = useState<IconChoice>(() => ({ iconColor: ServerIconColors[Math.floor(Math.random() * ServerIconColors.length)], iconLabel: null, iconStyle: 'made' }))
  const [icon, setIcon] = useState<{ image: CroppedImage; url: string } | null>(null)
  // The picture chosen with the icon's button (the file picker itself), in the crop until it's saved or cancelled
  const [cropFile, setCropFile] = useState<File | null>(null)
  const addServer = useServerStore((s) => s.addServer)
  const loadOwnership = useServerStore((s) => s.loadOwnership)
  const navigate = useNavigate()
  // Created (0103-first-hour-2): the dialog stays, "Creating…", until the new server's #chat is the page drawn; closing
  // it first would draw the page it was opened on, at the new address, while #chat's code arrives. Opened from Home, it
  // leaves with Home; opened from the server menu, whose page stays, it closes itself once its address is the one shown.
  const location = useLocation()
  const [goingTo, setGoingTo] = useState<string | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => { if (goingTo && location.pathname === goingTo) close.current() }, [goingTo, location.pathname])
  // (fix 1) …and if the step isn't taken (unsaved changes on the page, and the person chose Keep editing), it closes all
  // the same: the server is made and in the list, and they stay where they were
  const watching = useRef<(() => void) | null>(null)
  // (fix 2) …and one closed while "Creating…" (Cancel, Escape) takes nobody anywhere when the server comes: its watch
  // would otherwise start after the close and later close the next Create dialog
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; watching.current?.() }
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { server, defaultChannelId } = await api.post<{ server: ServerSummary; defaultChannelId: string }>(
        '/api/servers',
        { name: name.trim(), iconColor: choice.iconColor ?? undefined, iconLabel: choice.iconLabel }
      )
      let created = server
      if (icon && choice.iconStyle === 'upload') {
        // The server exists either way; a failed icon can be added later.
        created = await api.uploadImage<{ server: ServerSummary }>(`/api/servers/${server.id}/icon`, icon.image).then((r) => r.server, () => server)
      }
      addServer(created)
      inBackground(loadOwnership())
      // Cancelled while it was being made: the server stays made and in the list, and the person stays where they are
      if (!mounted.current) return
      const to = `/channels/${server.id}/${defaultChannelId}`
      setGoingTo(to)
      navigate(to)
      watching.current = unlessArrived(() => window.location.pathname === to, () => close.current())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not create the server'))
      setBusy(false)
    }
  }

  if (cropFile) {
    return (
      <ImageCropDialog kind="icon" file={cropFile} onClose={() => setCropFile(null)}
        onSave={async (image) => { if (icon) URL.revokeObjectURL(icon.url); setIcon({ image, url: URL.createObjectURL(image.preview) }) }} />
    )
  }

  return (
    <Modal title={t('Create a server')} onClose={onClose} width={560}>
      <p className="mb-5 text-sm text-muted">{t('Your server is where you and the people you invite hang out. It starts with a #chat channel.')}</p>
      <form onSubmit={submit}>
        <ServerIconEditor name={name.trim()} value={choice} imageUrl={icon?.url ?? null}
          onChange={(change) => setChoice((c) => ({ ...c, ...change }))} onChooseImage={setCropFile}
          nameField={<>
            <label htmlFor="server-name" className={labelClass}>{t('Server name')}</label>
            <input id="server-name" className={inputClass} placeholder={t('e.g. Tile Swap')} value={name} maxLength={100}
              onChange={(e) => setName(e.target.value)} required />
          </>} />
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || !name.trim()}>{busy ? t('Creating…') : t('Create server')}</button>
        </div>
      </form>
      {/* Bringing one over from another instance (0.9.2). */}
      <p className="mt-5 border-t border-line pt-4 text-sm text-muted"><Trans t={t}>Moving a server here? <Link to="/import?from=discord" className="block w-fit py-3 font-semibold text-accent md:inline md:py-0">Import from Discord</Link><span aria-hidden="true" className="hidden md:inline"> · </span><Link to="/import" className="block w-fit py-3 font-semibold text-accent md:inline md:py-0">Import from an archive</Link></Trans></p>
    </Modal>
  )
}
