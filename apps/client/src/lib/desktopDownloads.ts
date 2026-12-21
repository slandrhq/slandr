import { useEffect, useState } from 'react'
import { PRODUCT_SITE } from './brand'

/**
 * The desktop app's packages, when this instance hands them out (0.9.7):
 * /desktop/desktop.json, written beside the packages by the app's
 * scripts/upload.mjs. An instance without the folder answers 404 (or the
 * app's page), and the Install page names Slandr's own downloads instead (1.0.1).
 */
export type DesktopKind = 'windows' | 'appimage' | 'deb'
export interface DesktopFile { kind: DesktopKind; name: string; size: number; version: string }
/** The source of the version offered (1.0.0): an archive in /desktop/source/, which anyone may fetch. */
export interface DesktopSource { name: string; size: number; version: string }
export interface DesktopDownloads {
  files: DesktopFile[]
  // Not signed yet: Windows warns before the installer runs, and the page says how to go on.
  unsigned: boolean
  source: DesktopSource | null
}

const KINDS: DesktopKind[] = ['windows', 'appimage', 'deb']
// A file's name only: nothing that could point outside the folder.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** desktop.json's source (upload.mjs, 1.0.0): a plain name in source/, or none. */
function readSource(body: unknown): DesktopSource | null {
  const s = (body as { source?: unknown }).source as Partial<DesktopSource> | null | undefined
  if (!s || typeof s !== 'object' || typeof s.name !== 'string' || !NAME.test(s.name)) return null
  return { name: s.name, size: Number(s.size) || 0, version: typeof s.version === 'string' ? s.version : '' }
}

function read(body: unknown): DesktopDownloads | null {
  if (!body || typeof body !== 'object') return null
  const list = (body as { files?: unknown }).files
  if (!Array.isArray(list)) return null
  const files: DesktopFile[] = []
  for (const f of list as Partial<DesktopFile>[]) {
    if (!f || !KINDS.includes(f.kind as DesktopKind) || typeof f.name !== 'string' || !NAME.test(f.name)) continue
    if (files.some((have) => have.kind === f.kind)) continue
    files.push({ kind: f.kind as DesktopKind, name: f.name, size: Number(f.size) || 0, version: typeof f.version === 'string' ? f.version : '' })
  }
  return files.length ? { files, unsigned: (body as { unsigned?: unknown }).unsigned !== false, source: readSource(body) } : null
}

let asked: Promise<DesktopDownloads | null> | null = null
const load = () => asked ??= fetch('/desktop/desktop.json', { cache: 'no-cache' })
  .then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null))
  .then(read)
  .catch(() => null)

/** The packages this instance offers: null when it has none (or didn't say), undefined while asking. */
export function useDesktopDownloads(): DesktopDownloads | null | undefined {
  const [downloads, setDownloads] = useState<DesktopDownloads | null>()
  useEffect(() => {
    let on = true
    void load().then((d) => { if (on) setDownloads(d) })
    return () => { on = false }
  }, [])
  return downloads
}

export const desktopHref = (file: DesktopFile) => `/desktop/${file.name}`
export const desktopSourceHref = (source: DesktopSource) => `/desktop/source/${source.name}`
/** Slandr's own downloads, for an instance that hands out none (1.0.1). */
export const DESKTOP_SITE = `${PRODUCT_SITE}/app`
/** Every version's source, the folder's own page (open to anyone). */
export const DESKTOP_SOURCE_INDEX = '/desktop/source/'

/** The computer this browser runs on, for which package to offer first. */
export function desktopPlatform(): 'windows' | 'linux' | 'other' {
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
  const hint = `${data?.platform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent}`
  if (/android|iphone|ipad|ipod|cros/i.test(hint)) return 'other'
  if (/win/i.test(`${data?.platform ?? ''} ${navigator.platform ?? ''}`) || /Windows NT/.test(navigator.userAgent)) return 'windows'
  if (/linux/i.test(hint)) return 'linux'
  return 'other'
}
