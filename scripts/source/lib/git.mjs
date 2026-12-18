// Reading one commit for a source archive: read-only git commands and nothing else. Nothing here reads the working
// tree's files or writes to the repository.
import { spawnSync } from 'node:child_process'

const READ_ONLY = new Set(['rev-parse', 'ls-tree', 'cat-file', 'log'])

export class StopError extends Error {
  /** `code` is the exit code: 1 a refused archive, 2 a usage error */
  constructor(message, code = 1) { super(message); this.code = code }
}

/** git's environment for reading `repo` alone: no GIT_DIR or index from a hook, no replace refs */
function readEnv() {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete env[k]
  return env
}

export function readGit(repo, args, input) {
  if (!READ_ONLY.has(args[0])) throw new Error(`a source archive reads git with read-only commands only; refused: git ${args[0]}`)
  const r = spawnSync('git', ['-C', repo, ...args], { input, maxBuffer: Infinity, env: readEnv() })
  if (r.error) throw r.error
  if (r.status !== 0) throw new StopError(`git ${args[0]} failed in ${repo}: ${String(r.stderr).trim().split('\n')[0]}`, 2)
  return r.stdout
}

const text = (repo, args) => readGit(repo, args).toString('utf8').trim()

export function topLevel(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', env: readEnv() })
  return r.status === 0 ? r.stdout.trim() : null
}

/** The commit a ref names: its id, tree, committer time (seconds) and date (ISO, the committer's zone) */
export function resolveCommit(repo, ref) {
  const r = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { encoding: 'utf8', env: readEnv() })
  if (r.status !== 0) throw new StopError(`--ref ${ref}: no such commit in ${repo}`, 2)
  const commit = r.stdout.trim()
  const [time, date] = text(repo, ['log', '-1', '--format=%ct%x09%cI', commit]).split('\t')
  return { commit, tree: text(repo, ['rev-parse', `${commit}^{tree}`]), time: Number(time), date }
}

/**
 * The entries under `paths` at `commit` as { mode, type, id, path }: with `recursive`, every file below each path;
 * without, a folder's own children (a path ending in /) or the entry itself. Only the paths named are listed.
 */
export function lsTree(repo, commit, paths, recursive = true) {
  if (!paths.length) return []
  const out = readGit(repo, ['ls-tree', '-z', ...(recursive ? ['-r'] : []), '--full-tree', commit, '--', ...paths])
  const entries = []
  let at = 0
  while (at < out.length) {
    const end = out.indexOf(0, at), tab = out.indexOf(9, at)
    const [mode, type, id] = out.subarray(at, tab).toString('latin1').split(' ')
    const raw = out.subarray(tab + 1, end), name = raw.toString('utf8')
    entries.push({ mode, type, id, path: name, badName: !Buffer.from(name, 'utf8').equals(raw) })
    at = end + 1
  }
  return entries
}

/** The blobs with these ids, in one `git cat-file --batch`: Map id → Buffer */
export function readBlobs(repo, ids) {
  const unique = [...new Set(ids)]
  const blobs = new Map()
  if (!unique.length) return blobs
  const out = readGit(repo, ['cat-file', '--batch'], unique.join('\n') + '\n')
  let at = 0
  for (const id of unique) {
    const nl = out.indexOf(10, at)
    const [gotId, type, size] = out.subarray(at, nl).toString('latin1').split(' ')
    if (gotId !== id || type !== 'blob') throw new StopError(`git cat-file: ${id} is not a blob`, 1)
    const n = Number(size)
    blobs.set(id, Buffer.from(out.subarray(nl + 1, nl + 1 + n)))
    at = nl + 1 + n + 1
  }
  return blobs
}

/** One file at the commit, or null when it isn't there */
export function readFileAt(repo, commit, path) {
  const [e] = lsTree(repo, commit, [path], false).filter((x) => x.path === path && x.type === 'blob')
  return e ? readBlobs(repo, [e.id]).get(e.id) : null
}
