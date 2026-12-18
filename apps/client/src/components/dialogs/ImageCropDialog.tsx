import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { unitWords } from '../../lib/clock'
import { storageSize } from '../../lib/bytes'
import { fileSize } from '../../lib/uploads'

const TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] // i18n-english: file types
const NUDGE = 10

export type CropKind = 'avatar' | 'icon' | 'banner' | 'serverBanner' | 'preview'
type Kind = CropKind
// Each kind's crop area (px), upload limit, and previews (0.7.7: banners; GIFs stay animated). 0.9.18: a server's
// banner, one 3 : 1 crop; a preview image for shared links, 1.91 : 1 and still, refused here when too small to show
// large (`min`, in the picture's own pixels).
const KINDS: Record<Kind, { w: number; h: number; maxMb: number; seconds: number; previews: { w: number; h: number; label: string }[]; min?: [number, number]; still?: boolean }> = {
  avatar: { w: 280, h: 280, maxMb: 8, seconds: 10, previews: [{ w: 88, h: 88, label: tk('Profile') }, { w: 40, h: 40, label: tk('Next to messages') }, { w: 32, h: 32, label: tk('Member lists') }] },
  icon: { w: 280, h: 280, maxMb: 8, seconds: 10, previews: [{ w: 88, h: 88, label: tk('Server settings') }, { w: 48, h: 48, label: tk('Server menu') }, { w: 40, h: 40, label: tk('Invites') }] },
  banner: { w: 500, h: 200, maxMb: 10, seconds: 10, previews: [{ w: 300, h: 120, label: tk('Your profile card') }] },
  serverBanner: { w: 510, h: 170, maxMb: 10, seconds: 10, previews: [{ w: 300, h: 100, label: tk('Its page and cards') }, { w: 120, h: 40, label: tk('The channel list') }] },
  preview: { w: 516, h: 270, maxMb: 8, seconds: 0, still: true, min: [600, 315], previews: [{ w: 300, h: 157, label: tk('A shared link') }] },
}
const WIDE: Kind[] = ['banner', 'serverBanner', 'preview']
const CROP_TITLES: Record<Kind, string> = {
  avatar: tk('Change your avatar'), icon: tk('Change the server icon'), banner: tk('Change your banner'),
  serverBanner: tk('Change the server banner'), preview: tk('Choose a preview image'),
}
/** The file types a kind takes, for a file input that comes before the crop (0103-first-hour-2: the server icon's button is the picker). */
export const cropAccept = (kind: CropKind) => (KINDS[kind].still ? TYPES.filter((type) => type !== 'image/gif') : TYPES).join(',')
export interface CroppedImage { file: Blob; crop: { x: number; y: number; w: number; h: number }; preview: Blob }

interface Loaded {
  url: string
  width: number
  height: number
  gif: boolean
}

/**
 * Change an avatar, server icon or banner (5.3, 0.7.7): pick an image, drag
 * and zoom it into the frame, check the previews, save. The original goes
 * up with where to crop it, so an animated GIF stays animated; a still
 * preview is made here too, for showing it before it's saved. `file`: one
 * already chosen (the server icon's button is the file picker itself), read
 * once as it opens, as if chosen here: a file it can't take shows its error
 * here, beside its own Choose button.
 */
export function ImageCropDialog({ kind, file, onSave, onRemove, onClose }: {
  kind: Kind
  file?: File | null
  onSave: (image: CroppedImage) => Promise<void>
  // Avatars only: go back to your initial
  onRemove?: () => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [image, setImage] = useState<Loaded | null>(null)
  const [zoom, setZoom] = useState(100)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const fileRef = useRef<File | null>(null)
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null)
  const { w: FW, h: FH, maxMb, seconds, previews, min, still } = KINDS[kind]
  const types = still ? TYPES.filter((type) => type !== 'image/gif') : TYPES
  const shapeClass = kind === 'avatar' ? 'rounded-avatar' : kind === 'icon' ? 'rounded-[var(--corner-avatar,28%)]' : 'rounded-xl'

  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url) }, [image])

  // The image covers the frame at 100%, and can never leave a gap.
  const scale = image ? Math.max(FW / image.width, FH / image.height) * (zoom / 100) : 1
  const clamp = (p: { x: number; y: number }, s = scale) => {
    if (!image) return p
    const minX = FW - image.width * s, minY = FH - image.height * s
    return { x: Math.min(0, Math.max(minX, p.x)), y: Math.min(0, Math.max(minY, p.y)) }
  }

  const pick = (file: File | undefined) => {
    setError('')
    if (!file) return
    if (!types.includes(file.type)) return setError(still ? t('That file is not a picture this takes. Try a JPG, PNG or WebP.') : t('That file is not an image. Try a JPG, PNG, GIF or WebP.'))
    if (file.size > maxMb * 1024 * 1024) return setError(t('That image is {{size}}. The limit is {{limit}}.', { size: fileSize(file.size, true), limit: storageSize(maxMb * 1024 * 1024) }))
    fileRef.current = file
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      // Too small to show large in a shared link: said in sizes, before any cropping
      if (min && (img.naturalWidth < min[0] || img.naturalHeight < min[1])) {
        URL.revokeObjectURL(url)
        setError(t('That picture is {{width}} × {{height}} pixels. A preview image needs at least {{minWidth}} × {{minHeight}}; 1200 × 630 shows large in most apps.', { width: img.naturalWidth, height: img.naturalHeight, minWidth: min[0], minHeight: min[1] }))
        return
      }
      imgRef.current = img
      const s = Math.max(FW / img.naturalWidth, FH / img.naturalHeight)
      setZoom(100)
      setOffset({ x: (FW - img.naturalWidth * s) / 2, y: (FH - img.naturalHeight * s) / 2 })
      setImage({ url, width: img.naturalWidth, height: img.naturalHeight, gif: file.type === 'image/gif' })
    }
    img.onerror = () => { URL.revokeObjectURL(url); setError(t("That image couldn't be read. Try another one.")) }
    img.src = url
  }

  // A file chosen before the dialog opened: read once (a ref, so a second effect run in development doesn't read it twice)
  const given = useRef(file)
  useEffect(() => {
    if (!given.current) return
    const first = given.current
    given.current = null
    pick(first)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Zoom around the middle of the frame.
  const zoomTo = (next: number) => {
    if (!image) return
    const nextScale = Math.max(FW / image.width, FH / image.height) * (next / 100)
    const cx = (FW / 2 - offset.x) / scale, cy = (FH / 2 - offset.y) / scale
    setZoom(next)
    setOffset(clamp({ x: FW / 2 - cx * nextScale, y: FH / 2 - cy * nextScale }, nextScale))
  }

  const save = async () => {
    if (!image || !imgRef.current) return
    setBusy(true)
    setError('')
    // Where to crop, as fractions of the original (the server does it, so animation survives).
    const crop = { x: -offset.x / scale / image.width, y: -offset.y / scale / image.height, w: FW / scale / image.width, h: FH / scale / image.height }
    if (min && (FW / scale < min[0] - 0.5 || FH / scale < min[1] - 0.5)) {
      setBusy(false)
      return setError(t('Zoomed in that far, the part kept is {{width}} × {{height}} pixels. A preview image needs at least {{minWidth}} × {{minHeight}}: zoom out a little.', { width: Math.round(FW / scale), height: Math.round(FH / scale), minWidth: min[0], minHeight: min[1] }))
    }
    const canvas = document.createElement('canvas')
    canvas.width = FW * 2; canvas.height = FH * 2
    canvas.getContext('2d')!.drawImage(imgRef.current, -offset.x / scale, -offset.y / scale, FW / scale, FH / scale, 0, 0, canvas.width, canvas.height)
    const preview = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    try {
      if (!preview || !fileRef.current) throw new Error()
      await onSave({ file: fileRef.current, crop, preview })
      onClose()
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('Could not save the image.'))
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!onRemove) return
    setBusy(true)
    try {
      await onRemove()
      onClose()
    } catch {
      setError(t('Could not remove it.'))
      setBusy(false)
    }
  }

  // What it takes, and for a server's banner what looks sharpest: two sentences side by side
  const limit = storageSize(maxMb * 1024 * 1024)
  const takes = [
    still ? t('JPG, PNG or WebP, up to {{size}}, at least {{minWidth}} × {{minHeight}} pixels.', { size: limit, minWidth: min?.[0], minHeight: min?.[1] }) : t('JPG, PNG, GIF or WebP, up to {{size}}.', { size: limit }),
    kind === 'serverBanner' && t('1500 × 500 or larger looks sharpest.'),
  ].filter(Boolean).join(' ')

  const placed = (size: number) => {
    const k = size / FW
    return image && (
      <img src={image.url} alt="" draggable={false} className="pointer-events-none absolute max-w-none select-none"
        style={{ width: image.width * scale * k, height: image.height * scale * k, left: offset.x * k, top: offset.y * k }} />
    )
  }

  return (
    <Modal title={t(CROP_TITLES[kind])} onClose={onClose} width={WIDE.includes(kind) ? 640 : 620}>
      <div className={`flex flex-col gap-6 ${WIDE.includes(kind) ? '' : 'sm:flex-row'}`}>
        <div>
          <div
            role="group"
            tabIndex={image ? 0 : -1}
            aria-label={image ? t('Crop area. Drag, or use the arrow keys, to move the image.') : t('No image chosen')}
            className={`relative shrink-0 touch-none overflow-hidden bg-sidebar outline-offset-2 ${image ? 'cursor-grab active:cursor-grabbing' : ''}`}
            style={{ width: FW, height: FH, maxWidth: '100%' }}
            onPointerDown={(e) => { if (!image) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, from: offset } }}
            onPointerMove={(e) => { if (drag.current) setOffset(clamp({ x: drag.current.from.x + e.clientX - drag.current.x, y: drag.current.from.y + e.clientY - drag.current.y })) }}
            onPointerUp={() => { drag.current = null }}
            onKeyDown={(e) => {
              const d = { ArrowLeft: [NUDGE, 0], ArrowRight: [-NUDGE, 0], ArrowUp: [0, NUDGE], ArrowDown: [0, -NUDGE] }[e.key]
              if (!d || !image) return
              e.preventDefault()
              setOffset(clamp({ x: offset.x + d[0], y: offset.y + d[1] }))
            }}
          >
            {placed(FW)}
            {/* Dim what gets cut off: outside the circle, or the rounded corners. */}
            {image && (
              <div className={`pointer-events-none absolute inset-0 ${shapeClass}`}
                style={{ boxShadow: '0 0 0 400px rgba(35,33,29,.45)', outline: '2px solid rgba(255,255,255,.8)' }} />
            )}
            {!image && (
              <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted">{t('Choose an image to start.')}</div>
            )}
          </div>
          <label className="mt-4 block">
            <span className="mb-1 block text-[13px] font-semibold text-muted">{t('Zoom')}</span>
            <input type="range" min={100} max={300} value={zoom} disabled={!image} aria-label={t('Zoom')}
              onChange={(e) => zoomTo(Number(e.target.value))} className="w-full accent-accent" />
          </label>
        </div>

        <div className="min-w-0 flex-1">
          <label className={`${secondaryButton} cursor-pointer`}>
            {image ? t('Choose another image') : t('Choose an image')}
            <input type="file" accept={types.join(',')} className="sr-only" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
          </label>
          <p className="mt-2 text-[13px] text-muted">{takes}</p>
          {image?.gif && !still && <p className="mt-2 text-[13px] text-muted">{kind === 'serverBanner'
            ? <Trans t={t}><strong className="text-ink">It stays animated</strong>, for up to {{ length: unitWords(seconds, 'second') }} in the app; on its page and in shared links it stands still. People who turned animation off see it still.</Trans>
            : <Trans t={t}><strong className="text-ink">It stays animated</strong>, for up to {{ length: unitWords(seconds, 'second') }}. People who turned animation off see it still.</Trans>}</p>}
          {image && (
            <div className="mt-5">
              <div className="mb-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Preview')}</div>
              <div className="flex items-end gap-4">
                {previews.map((p) => (
                  <figure key={p.w} className="flex flex-col items-center gap-1.5">
                    <div className={`relative overflow-hidden bg-sidebar ${shapeClass}`} style={{ width: p.w, height: p.h }}>
                      {placed(p.w)}
                    </div>
                    <figcaption className="text-center text-[11px] leading-tight text-muted">{t(p.label)}</figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        {onRemove && (
          <button className={`${secondaryButton} !text-danger`} disabled={busy} onClick={() => void remove()}>{kind === 'banner' ? t('Remove banner') : kind === 'icon' ? t('Remove icon') : t('Remove avatar')}</button>
        )}
        <div className="flex-1" />
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={!image || busy} onClick={() => void save()}>{busy ? t('Saving…') : t('Save')}</button>
      </div>
    </Modal>
  )
}
