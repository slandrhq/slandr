import type { Readable } from 'node:stream'
import { createInflateRaw } from 'node:zlib'
import yauzl from 'yauzl'

/**
 * Reading a zip somebody else made (0.10.0 F6, S70): its directory first, with nothing unpacked, then only the entries
 * the caller wants. Each is inflated by zlib on the thread pool, never on the event loop, and stopped the moment it
 * passes the size the directory gives for it: a deflate stream that would unpack to a gigabyte costs what its declared
 * size costs and is refused. The caller's own cap on an entry is checked against that declared size first.
 *
 * yauzl reads the directory: it refuses absolute paths and ".." in names (strictFileNames refuses backslashes too),
 * a stored entry whose two sizes differ, and an entry that runs past the end of the zip. What it doesn't do here is
 * inflate: lib/zipEntries does that itself so the inflater is stopped and freed when an entry runs long (yauzl's own
 * stream only unhooks it).
 */
export class ZipDamaged extends Error {}

const OPTIONS: yauzl.Options = { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }

/** Every entry of a zip held in memory, in the zip's order, read from its directory. Throws ZipDamaged. The caller closes `zip`. */
export async function zipDirectory(data: Buffer): Promise<{ zip: yauzl.ZipFile; entries: yauzl.Entry[] }> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(data, OPTIONS, (err, z) => (err || !z ? reject(new ZipDamaged(err?.message)) : resolve(z))))
  const entries: yauzl.Entry[] = []
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('error', (err: Error) => reject(new ZipDamaged(err.message)))
      zip.on('end', () => resolve())
      zip.on('entry', (entry: yauzl.Entry) => { entries.push(entry); zip.readEntry() })
      zip.readEntry()
    })
  } catch (err) {
    zip.close()
    throw err
  }
  return { zip, entries }
}

/**
 * One entry's bytes, or 'too-large' when its directory says it's over `max` (nothing is read then). Stored (method 0)
 * and deflated (8) entries only; an encrypted entry, any other method, a stream that ends short of its declared size
 * or runs past it, and a damaged stream all throw ZipDamaged.
 */
export async function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry, max: number): Promise<Buffer | 'too-large'> {
  if (entry.isEncrypted() || (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)) throw new ZipDamaged('encrypted, or not stored or deflated')
  if (entry.uncompressedSize > max) return 'too-large'
  const declared = entry.uncompressedSize
  // The entry's bytes as they are in the zip (yauzl bounds them by the directory's compressed size), inflated here
  const raw = await new Promise<Readable>((resolve, reject) =>
    zip.openReadStream(entry, { decodeFileData: false }, (err, s) => (err || !s ? reject(new ZipDamaged(err?.message)) : resolve(s))))
  const inflate = entry.compressionMethod === 8 ? createInflateRaw() : null
  if (inflate) {
    raw.on('error', (err) => inflate.destroy(err))
    raw.pipe(inflate)
  }
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of (inflate ?? raw) as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > declared) throw new ZipDamaged('unpacks past its declared size')
      chunks.push(chunk)
    }
  } catch (err) {
    throw err instanceof ZipDamaged ? err : new ZipDamaged((err as Error)?.message)
  } finally {
    inflate?.destroy()
    raw.destroy()
  }
  if (size !== declared) throw new ZipDamaged('ends short of its declared size')
  return Buffer.concat(chunks, size)
}
