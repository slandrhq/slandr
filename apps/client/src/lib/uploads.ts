import { formatLocale, formattedWords } from './clock'
import i18n from 'i18next'
import type { AttachmentInfo, VideoQueuePlace } from '@slandr/shared'
import { recordAction } from './actionTrail'

export class UploadError extends Error {}

/**
 * Upload one file for a message in this channel (3.18), with progress (0–1).
 * XMLHttpRequest, not fetch: only it reports upload progress.
 */
// `lossy` (0.9.18): a PNG the server kept lossy after all, having waited too long for its lossless encode. A video it
// can't copy without its metadata now is refused (0.9.19), with a message to try again in a moment. `queue` (0.9.19,
// part twelve): a video taken at once, waiting its turn to be prepared, and where it stands
export function uploadAttachment(channelId: string, file: File, onProgress: (done: number) => void, signal?: AbortSignal, sealed = false): Promise<AttachmentInfo & { lossy?: boolean; queue?: VideoQueuePlace }> {
  return new Promise((resolve, reject) => {
    // Taken off the tray before it could start (a sealed file is removed while it is being sealed, 0.9.18): it never goes,
    // as a listener added to a signal that has already fired never hears it
    if (signal?.aborted) return reject(new UploadError('Cancelled')) // i18n-english: a mark the tray reads, never shown
    // A file uploaded, for Report a problem's trail (0.9.19, part eleven): that one was, never its name or kind
    recordAction('upload')
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/attachments?channelId=${encodeURIComponent(channelId)}${sealed ? '&encrypted=1' : ''}`)
    xhr.withCredentials = true
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    // All of it has left this device (the caller must not stop it from here: the server may have it).
    xhr.upload.onload = () => onProgress(1)
    xhr.onload = () => {
      const body = xhr.response as { attachment?: AttachmentInfo; lossy?: boolean; queue?: VideoQueuePlace; message?: string; error?: string } | null
      if (xhr.status === 201 && body?.attachment) resolve({ ...body.attachment, ...(body.lossy && { lossy: true }), ...(body.queue && { queue: body.queue }) })
      else reject(new UploadError(body?.message ?? (xhr.status === 413 ? i18n.t('That file is too large.') : i18n.t('Could not upload that file.'))))
    }
    xhr.onerror = () => reject(new UploadError(i18n.t('Could not upload that file. Check your connection.')))
    xhr.onabort = () => reject(new UploadError('Cancelled')) // i18n-english: a mark the tray reads, never shown
    signal?.addEventListener('abort', () => xhr.abort())
    const form = new FormData()
    form.append('file', file, file.name)
    xhr.send(form)
  })
}

/** "2.4 MB", "340 KB"; `exact`: megabytes always with one decimal ("10.3 MB"), for a size said beside a limit */
export function fileSize(bytes: number, exact = false) {
  const MB = 1024 * 1024
  // In another language (0.9.20), its own units and decimal mark by Intl ("2,4 Mo"); English's as they were written
  const locale = formatLocale()
  if (locale && !/^en\b/i.test(locale)) {
    const [value, unit, digits] = bytes >= MB ? [bytes / MB, 'megabyte', bytes >= 10 * MB && !exact ? 0 : 1] : bytes >= 1024 ? [Math.round(bytes / 1024), 'kilobyte', 0] : [bytes, 'byte', 0]
    return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  }
  // (accented in the pseudo-language, as every formatter's words are)
  if (bytes >= MB) return formattedWords(`${(bytes / MB).toFixed(bytes >= 10 * MB && !exact ? 0 : 1)} MB`)
  if (bytes >= 1024) return formattedWords(`${Math.round(bytes / 1024)} KB`)
  return formattedWords(`${bytes} B`)
}

/** A short label for a file card's icon: PDF, ZIP, MOV… */
export function fileKind(name: string) {
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : ''
  return ext && ext.length <= 4 ? ext : 'FILE'
}
