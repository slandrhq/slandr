#!/usr/bin/env node
// 1.0.0 ships without end-to-end encrypted messages: their code waits in history and returns in a later version. This
// checks that what is built carries none of it, by the marks the code leaves in a build: the labels its keys and
// signatures were derived with, the MLS cipher suite's name, ts-mls's own labels, its libraries' names (ts-mls, HPKE,
// the curves' fallback, as a bundle's chunks and imports carry them), and LiveKit's frame encryption (its manager, key
// providers and worker, which the client's build cuts out: apps/client/livekit-e2ee-cuts.mjs), and LiveKit's Go server
// SDK's (its e2ee packages and any of its names that say encrypt, decrypt, cryptor or key provider, wherever in the SDK:
// the video meter's build cuts them out, apps/meter/patches/PATCHES.md).
//
//   node scripts/check-no-e2ee.mjs                        the client's, the server's and shared's builds (each must exist)
//   node scripts/check-no-e2ee.mjs <folder|file> ...      those (an .asar file is read member by member)
//   node scripts/check-no-e2ee.mjs --desktop <unpacked>   a packaged desktop app (linux-unpacked, win-unpacked): its
//                                                         resources/app.asar, app.asar.unpacked and resources/client
//   node scripts/check-no-e2ee.mjs <slandr-meter>         the video meter's binary, copied out of its image (CI and the
//                                                         release run do; its build checks it too: apps/meter/patches/check.sh)
//
// Exit 0 when nothing is found, 1 naming each file and mark found, 2 when there is nothing to read (a build missing:
// the check never passes on an empty folder). Run it after a clean build: an old dist/ left beside a new one is read too.
// The public export stops the same code in the source, by its own rules ("Encrypted messages").
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** What the code leaves in a build. Written so this file holds none of them as they appear in the code. */
export const MARKS = [
  { name: 'a label of the encryption', re: /slandr (?:message key|message|message sig|event sig|frank|recovery|backup verifier|call key|file|epoch keys?|signers|approval|commit|restart|device list|device bind|device grant|rotation grant|grant|safety|mls identity) v\d|slandr e3-1 [a-z0-9]+ self-test/ },
  { name: 'the MLS cipher suite', re: /MLS_128_DHKEM/ },
  { name: "ts-mls's labels", re: /MLS 1\.0 / },
  { name: 'a library of the encryption by name', re: /['"`](?:ts-mls|@hpke\/[a-z-]+|@noble\/curves)(?:\/[^'"`]*)?['"`]/ },
  { name: "LiveKit's frame encryption", re: /LKFrameEncryptionKey|E2EEManager|ExternalE2EEKeyProvider|BaseKeyProvider/ },
  { name: "LiveKit's frame-encryption worker", re: /e2ee[.-]worker/ },
  { name: "LiveKit's Go SDK's end-to-end encryption", re: /server-sdk-go\/v2[\w/.()*]*(?:e2ee|[Ee]ncrypt|[Dd]ecrypt|[Cc]ryptor|KeyProvider)/ },
]
/** A file whose name is the worker's chunk */
const WORKER_FILE = /e2ee[.-]worker/i

const TEXT = /\.(?:m?js|cjs|map|json|html|css|txt|ts|wasm)$/i

/** Each member of an .asar archive ({ path, buf }), and the names of the members kept beside it unpacked */
export function asarMembers(file) {
  const buf = readFileSync(file)
  // Chromium's pickle: [4][size of the header's pickle], then that pickle: [payload size][string length][JSON]
  if (buf.length < 16 || buf.readUInt32LE(0) !== 4) throw new Error(`${file} is not an asar archive`)
  const headerSize = buf.readUInt32LE(4)
  const jsonLength = buf.readUInt32LE(12)
  const header = JSON.parse(buf.subarray(16, 16 + jsonLength).toString('utf8'))
  const start = 8 + headerSize
  const members = [], unpacked = []
  const walk = (node, at) => {
    for (const [name, n] of Object.entries(node.files ?? {})) {
      const p = at ? `${at}/${name}` : name
      if (n.files) walk(n, p)
      else if (n.unpacked) unpacked.push(p)
      else if (n.offset !== undefined) {
        const from = start + Number(n.offset)
        members.push({ path: p, buf: buf.subarray(from, from + Number(n.size)) })
      }
    }
  }
  walk(header, '')
  return { members, unpacked }
}

/** Every file under a folder (or the file itself), as { path, read() } with an .asar's members in place of it */
function* filesOf(target, shown = target) {
  const st = statSync(target)
  if (st.isDirectory()) {
    for (const name of readdirSync(target).sort()) yield* filesOf(path.join(target, name), path.join(shown, name))
    return
  }
  if (/\.asar$/i.test(target)) {
    const { members } = asarMembers(target)
    for (const m of members) yield { path: `${shown}:${m.path}`, read: () => m.buf }
    return
  }
  yield { path: shown, read: () => readFileSync(target) }
}

/** The marks found under each target: [{ file, mark }] */
export function findMarks(targets) {
  const found = []
  let files = 0
  for (const t of targets) {
    for (const f of filesOf(t)) {
      files++
      if (WORKER_FILE.test(path.basename(f.path))) found.push({ file: f.path, mark: "LiveKit's frame-encryption worker (its file)" })
      const buf = f.read()
      // Text as it is; anything else by its printable runs (a binary can carry a string as well)
      const text = TEXT.test(f.path) ? buf.toString('utf8') : buf.toString('latin1')
      for (const m of MARKS) if (m.re.test(text)) found.push({ file: f.path, mark: m.name })
    }
  }
  return { found, files }
}

function main(argv) {
  let targets = []
  const di = argv.indexOf('--desktop')
  if (di >= 0) {
    const unpacked = argv[di + 1]
    if (!unpacked) return { code: 2, out: 'Usage: node scripts/check-no-e2ee.mjs --desktop <the unpacked package, e.g. apps/dist/linux-unpacked>' }
    const res = path.join(unpacked, 'resources')
    const need = [path.join(res, 'app.asar'), path.join(res, 'client')]
    const missing = need.filter((p) => !existsSync(p))
    if (missing.length) return { code: 2, out: `Not a packaged desktop app: ${missing.join(', ')} missing` }
    targets.push(...need)
    if (existsSync(path.join(res, 'app.asar.unpacked'))) targets.push(path.join(res, 'app.asar.unpacked'))
    argv = argv.filter((_, i) => i !== di && i !== di + 1)
  }
  const named = argv.filter((a) => !a.startsWith('--'))
  if (named.length) {
    const missing = named.filter((p) => !existsSync(p))
    if (missing.length) return { code: 2, out: `Nothing to read at ${missing.join(', ')}` }
    targets.push(...named)
  } else if (di < 0) {
    const builds = ['apps/client/dist', 'apps/server/dist', 'packages/shared/dist'].map((p) => path.join(repo, p))
    const missing = builds.filter((p) => !existsSync(p))
    if (missing.length) return { code: 2, out: `Build first (pnpm --filter shared build, then the client's and the server's): ${missing.map((p) => path.relative(repo, p)).join(', ')} missing` }
    targets = builds
  }
  const { found, files } = findMarks(targets)
  if (!files) return { code: 2, out: `No files under ${targets.join(', ')}` }
  const shown = (p) => (path.isAbsolute(p) ? path.relative(process.cwd(), p) || p : p)
  if (!found.length) return { code: 0, out: `No encrypted-messages code in ${files} files (${targets.map(shown).join(', ')})` }
  return { code: 1, out: [`Encrypted-messages code in what is built (${found.length} in ${new Set(found.map((f) => f.file)).size} files):`, ...found.map((f) => `  ${shown(f.file)}: ${f.mark}`)].join('\n') }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, out } = main(process.argv.slice(2))
  ;(code ? console.error : console.log)(out)
  process.exit(code)
}
