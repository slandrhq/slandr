import { createWriteStream } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { Zip, ZipPassThrough } from 'fflate'
import yauzl from 'yauzl'
import { MEDIA_ZIP_MAX_BYTES, MEDIA_ZIP_MAX_FILES, tk } from '@slandr/shared'
import { getStorage } from './storage.js'
import { readEntry } from './zipEntries.js'

/**
 * Zips of a server's emoji, GIFs or sounds (0.9.12): many uploaded at once,
 * and all of them downloaded as one file. A zip is somebody else's file: it
 * lands on disk (never whole in memory), every entry's size is checked
 * before and while it's read, only so many entries are looked at, and each
 * file then goes through exactly what a single upload goes through.
 */
const UPLOADS = path.join(tmpdir(), 'slandr-media-zips')

/** The zip a form sent, written to a file of its own; or the reply that says why not. The caller removes the file. */
export async function takeZip(request: FastifyRequest, reply: FastifyReply): Promise<{ file: string; name: string } | null> {
  let part
  try { part = await request.file({ limits: { fileSize: MEDIA_ZIP_MAX_BYTES, files: 1, fields: 0 } }) } catch { part = undefined }
  if (!part) { reply.status(400).send({ error: reply.request.t('Bad request'), message: reply.request.t('Send one zip file.') }); return null }
  await mkdir(UPLOADS, { recursive: true, mode: 0o700 })
  const file = path.join(UPLOADS, `${randomUUID()}.zip`)
  try {
    await pipeline(part.file, createWriteStream(file, { mode: 0o600 }))
  } catch {
    await rm(file, { force: true })
    reply.status(400).send({ error: reply.request.t('Bad request'), message: reply.request.t('That upload didn’t arrive whole. Try it again.') })
    return null
  }
  if (part.file.truncated) {
    await rm(file, { force: true })
    reply.status(413).send({ error: reply.request.t('Too large'), code: 'ZIP_TOO_LARGE', message: reply.request.t('That zip is over {{size}} MB. Split it into smaller ones.', { size: MEDIA_ZIP_MAX_BYTES / 1024 / 1024 }) })
    return null
  }
  // (without a NUL, which the audit log can't hold)
  return { file, name: part.filename?.replaceAll('\0', '') || 'the zip' }
}

export class NotAZip extends Error {}

/** What a file that isn't a zip is, by its first bytes: "a RAR archive", "a 7z archive"…, or null for anything else. */
export async function otherArchive(file: string): Promise<string | null> {
  const head = Buffer.alloc(262)
  const handle = await open(file, 'r').catch(() => null)
  if (!handle) return null
  try { await handle.read(head, 0, head.length, 0) } finally { await handle.close() }
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b)
  if (starts(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07)) return tk('a RAR archive')
  if (starts(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return tk('a 7z archive')
  if (starts(0x1f, 0x8b)) return tk('a gzip archive')
  if (starts(0x42, 0x5a, 0x68)) return tk('a bzip2 archive')
  if (starts(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)) return tk('an xz archive')
  if (starts(0x28, 0xb5, 0x2f, 0xfd)) return tk('a zstd archive')
  if (head.subarray(257, 262).toString('latin1') === 'ustar') return tk('a tar archive')
  return null
}

/** A file's own name inside a zip: no folders, no NUL (it goes in no database text), and nothing a computer put there for itself. */
const fileOf = (entry: string) => {
  if (entry.endsWith('/') || /(^|\/)__MACOSX\//.test(entry)) return null
  const name = (entry.split('/').pop() ?? '').replaceAll('\0', '')
  return !name || name.startsWith('.') || /^(thumbs\.db|desktop\.ini)$/i.test(name) ? null : name
}

/**
 * Each file of a zip, in the zip's order, handed to `each` with its bytes (or 'too-large' past `maxFile`).
 * `each` answers 'stop' when nothing more can be taken; the files after that are counted and not read.
 * Looks at MEDIA_ZIP_MAX_FILES files at most. Throws NotAZip for a file that isn't one.
 */
export async function eachZipFile(file: string, maxFile: number, each: (name: string, data: Buffer | 'too-large') => Promise<'stop' | void>): Promise<{ seen: number; notTried: number }> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    // yauzl refuses absolute paths and ".." in names; lib/zipEntries.ts' readEntry stops an entry the moment it passes its declared size.
    yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (err, z) => (err || !z ? reject(new NotAZip()) : resolve(z))))
  try {
    let seen = 0, notTried = 0, stopped = false
    await new Promise<void>((resolve, reject) => {
      zip.on('error', () => reject(new NotAZip()))
      zip.on('end', resolve)
      zip.on('entry', (entry: yauzl.Entry) => {
        void (async () => {
          const name = fileOf(entry.fileName)
          if (name) {
            if (stopped || seen >= MEDIA_ZIP_MAX_FILES) notTried++
            else {
              const data = entry.uncompressedSize > maxFile || entry.isEncrypted() ? 'too-large' as const : await readEntry(zip, entry, maxFile)
              // The file that found the server full wasn't taken either.
              if (await each(name, data) === 'stop') { stopped = true; notTried++ } else seen++
            }
          }
          zip.readEntry()
        })().catch(reject)
      })
      zip.readEntry()
    })
    return { seen, notTried }
  } finally {
    zip.close()
  }
}

/** A name that is safe as a file's, anywhere: letters, numbers, spaces and a few marks. */
export const safeFileName = (name: string, fallback: string) =>
  name.normalize('NFKC').replace(/[^\p{L}\p{N} ._()-]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 80) || fallback

/** Send stored files as one zip, as they are (pictures and sounds don't compress): `files` are names in the zip and storage keys. */
export async function sendZip(reply: FastifyReply, filename: string, files: { name: string; key: string }[]) {
  const storage = getStorage()
  reply.hijack()
  const out = reply.raw
  out.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    // A hijacked answer drops what was set before the route: a renewed session's cookie (plugins/auth.ts) goes along.
    ...(reply.hasHeader('set-cookie') && { 'set-cookie': reply.getHeader('set-cookie') as string | string[] }),
  })
  const zip = new Zip((err, chunk, final) => {
    if (err) { out.destroy(err); return }
    out.write(chunk)
    if (final) out.end()
  })
  for (const f of files) {
    if (out.destroyed) break
    let stream: Readable
    try { stream = await storage.get(f.key) } catch { continue }
    const entry = new ZipPassThrough(f.name)
    zip.add(entry)
    try {
      for await (const chunk of stream) {
        entry.push(chunk as Uint8Array)
        // Not faster than the person downloading can take it.
        if (out.writableNeedDrain) await new Promise((resolve) => out.once('drain', resolve))
      }
    } catch { /* a file that stops midway ends where it stopped: the others still go */ }
    entry.push(new Uint8Array(0), true)
  }
  zip.end()
}

export const removeZip = (file: string) => rm(file, { force: true }).catch(() => undefined)
