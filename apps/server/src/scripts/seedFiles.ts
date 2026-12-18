/**
 * Reading a showcase seed's files (0.9.19, src/scripts/showcase.ts). A seed's folder may be anyone's, mounted
 * read-only into the server's container, so only plain files inside it are read: no symbolic link anywhere on the way
 * (one could point at the container's secrets, /proc/self/environ), nothing whose real place is outside the folder,
 * nothing larger than it should be, and a file's words are never printed.
 *
 * A file is checked when the seed is read and read minutes later, when it's uploaded: in between, whatever writes to
 * the folder on the host (a pull, a sync) could swap it for a link. So the read goes through a handle opened without
 * following a link, which must be the very file checked (its device and inode), and stops at the size it may have,
 * whatever the file says its size is (a /proc file says 0).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import path from 'node:path'

/** A refusal whose words are said as they are (no stack) */
export class Refused extends Error {}

/** A file that passed the checks: where it is, which file it was, and the most that may be read of it */
export interface CheckedFile { path: string; rel: string; dev: number; ino: number; max: number }

/** A plain file `rel` inside the folder `root` (a real path, `/` too), at most `max` bytes, or Refused */
export function plainFile(root: string, rel: string, max: number): CheckedFile {
  const at = path.join(root, rel)
  const inside = path.relative(root, at)
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Refused(`${rel}: outside the seed's folder`)
  let stat
  try { stat = lstatSync(at) } catch { throw new Refused(`${rel} isn’t in ${root}`) }
  if (stat.isSymbolicLink()) throw new Refused(`${rel} is a symbolic link: a seed's files are plain files inside its folder`)
  if (!stat.isFile()) throw new Refused(`${rel} isn’t a plain file`)
  // A folder on the way that's a link: the file's real place isn't where it's named
  let real
  try { real = realpathSync(at) } catch { throw new Refused(`${rel} isn’t in ${root}`) }
  if (real !== at) throw new Refused(`${rel} is reached through a symbolic link: a seed's files are plain files inside its folder`)
  if (stat.size > max) throw new Refused(`${rel} is ${(stat.size / 1048576).toFixed(1)} MB: at most ${max / 1048576} MB`)
  return { path: at, rel, dev: stat.dev, ino: stat.ino, max }
}

/**
 * The bytes of a checked file, read through one handle: opened without following a link, the same file (device and
 * inode) as was checked, a plain file still, and no more than its limit however much there is to read.
 */
export function readChecked(file: CheckedFile): Buffer {
  let fd: number
  try { fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    throw new Refused(code === 'ELOOP' || code === 'EMLINK' ? `${file.rel} is a symbolic link now: a seed's files are plain files inside its folder` : `${file.rel} can’t be read now (${code})`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino) throw new Refused(`${file.rel} isn’t the file that was checked any more: it changed while the tool ran`)
    const chunks: Buffer[] = []
    let total = 0
    const chunk = Buffer.alloc(64 * 1024)
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null)
      if (n === 0) break
      total += n
      if (total > file.max) throw new Refused(`${file.rel} is more than ${file.max / 1048576} MB now: it grew while the tool ran`)
      chunks.push(Buffer.from(chunk.subarray(0, n)))
    }
    return Buffer.concat(chunks, total)
  } finally {
    closeSync(fd)
  }
}

/** JSON from a checked file, saying only where it stopped being JSON (never what the file says there) */
export function jsonOf(file: CheckedFile, label: string): unknown {
  const text = readChecked(file).toString('utf8')
  try { return JSON.parse(text) as unknown } catch (e) {
    const where = /line (\d+) column (\d+)/.exec((e as Error).message) ?? /position (\d+)/.exec((e as Error).message)
    throw new Refused(`${label} isn’t JSON${where ? (where[2] ? ` (line ${where[1]}, column ${where[2]})` : ` (at character ${where[1]})`) : ''}`)
  }
}
