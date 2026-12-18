// The keys folder's files (0.10.0 DA, DA-D6): the folder and each instance's folder in it are the person's only
// (0700), and each file in them too (0600), whatever the computer's umask; a folder or file an older app made with the
// usual 0755 and 0644 is tightened when the app starts and again at each write. On Windows the data folder is the
// person's own already, and Node changes only the read-only flag, which these modes leave off. Plain functions, so the
// tests can run them without Electron.
import { chmodSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const FOLDER_MODE = 0o700
export const FILE_MODE = 0o600

const tightenOne = (at, mode) => { try { if ((statSync(at).mode & 0o777) !== mode) chmodSync(at, mode) } catch { /* gone meanwhile */ } }

/** A folder made, or kept, as the person's only (and its parents up to root, if root is given). */
export function ownFolder(dir, root = null) {
  mkdirSync(dir, { recursive: true, mode: FOLDER_MODE })
  for (let at = dir; ; at = path.dirname(at)) {
    tightenOne(at, FOLDER_MODE)
    if (!root || at === root || path.dirname(at) === at || !at.startsWith(root)) break
  }
}

/** Writes a file only the person can read, in a folder only they can open. */
export function writeOwn(file, text, root = null) {
  ownFolder(path.dirname(file), root)
  writeFileSync(file, text, { mode: FILE_MODE })
  tightenOne(file, FILE_MODE)
}

/** Every folder under root (root too) to 0700 and every file to 0600; what it changed, counted. */
export function tightenAll(root) {
  const changed = { folders: 0, files: 0 }
  const walk = (dir) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const at = path.join(dir, e.name)
      if (e.isDirectory()) walk(at)
      else if (e.isFile()) changed.files += change(at, FILE_MODE)
    }
    changed.folders += change(dir, FOLDER_MODE)
  }
  const change = (at, mode) => { try { if ((statSync(at).mode & 0o777) === mode) return 0; chmodSync(at, mode); return 1 } catch { return 0 } }
  walk(root)
  return changed
}
