// Everything Slandr runs or builds from elsewhere, pinned and in step (0.10.0 K6). Dependabot, where a repository
// has it set up, moves most of it; this holds what it can't, and what a person moving a line by hand must keep:
//   1. every `uses:` in .github/workflows/ and .github/actions/ names a commit (40 hex characters) with a `# vX.Y.Z` comment saying which
//      release it is: a tag can be moved under us, a commit can't (S54);
//   2. every image from elsewhere, on a FROM or image: line in a Dockerfile, a Compose file or a workflow, and in a
//      workflow's or a script's command line (LiveKit, the tunnel, Mailpit, SeaweedFS, the scanners, Postgres, Redis,
//      nginx, Node, Caddy, Debian, Alpine), a workflow's `container:`, a Dockerfile's `COPY --from=` and `--mount=…from=`,
//      and an image a test (.mjs under a test/ folder) runs or builds, is `name:<version>@sha256:<digest>`: a tag
//      always beside the digest, so rule 3 can compare versions and a person can read which release it is; a FROM is
//      never built from a variable, which Dependabot can't read (W12 N6). Slandr's own images (slandr-*) and a
//      Dockerfile's own stages are left out;
//   3. one version and digest per image everywhere it's named: CI's Postgres, Redis, Mailpit and LiveKit, the calls
//      harness's LiveKit and the dev docker-compose.yml move with deploy/compose.yml's (no updater sees CI's or the
//      harness's), the backup stage's Postgres is the database's (its pg_dump must be the database's own), and an
//      image named with two variants (caddy:<v>-builder and caddy:<v>-alpine) names one version in both;
//   4. Caddy's build takes no version of its own: xcaddy builds the builder image's (its CADDY_VERSION), so moving
//      the two FROM lines moves Caddy;
//   5. release.yml reads no CI cache: no `type=gha` and no setup-node `cache:` (S100);
//   6. Slandr's LiveKit image is tagged by LiveKit's version and Slandr's patch (docker/livekit/TAG, 0.10.0 k11f), not
//      Slandr's version, so an update makes LiveKit's container again only when that tag changes: every Compose file
//      under deploy/ names that tag, the tag starts with the LiveKit release go.mod builds, and the sha256 TAG records is
//      the image's inputs' (the files its Dockerfile copies), so changing any of them without a new tag fails.
//   7. wrangler, which deploys docs.slandr.dev and get.slandr.dev with the Cloudflare token (1.0.0), is sites/'s own:
//      sites/package.json names each of its packages at one exact version, sites/package-lock.json resolves those
//      versions and holds every package it installs by its sha512 from npm's registry, and a workflow that runs
//      wrangler runs that copy (`npx --no-install wrangler`, after `npm ci`), never one fetched by name
//      (`npx wrangler@…`, `npm exec`, `pnpm dlx`, `npm install wrangler`, cloudflare/wrangler-action); each `npm ci`
//      for sites/ carries `--ignore-scripts` on its own line.
//   One commit and one release per action everywhere (rule 1). Not checked: that a `# vX.Y.Z` comment is the release
//   its commit is, which needs the network (each action's tags); Dependabot writes both together, and a commit moved
//   by hand is checked with
//   `git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag>` (CONTRIBUTING.md, Checks and tests).
//   pnpm check:pins            (no network, no dependencies; CI's check job)
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIGEST = /@sha256:[0-9a-f]{64}(?![0-9a-f])/
const COMMIT = /^[^@\s]+@[0-9a-f]{40}$/
// Images named inside a command line rather than on a FROM or image: line. The official ones only with a version-shaped
// tag (16.15-alpine, 1.30.6, or a bare major below 100: node:24), or a digest with no tag, so redis:6379, caddy:443 or
// --chown=node:node aren't read as images.
const OFFICIAL = 'postgres|redis|nginx|node|caddy|debian|alpine|busybox|ubuntu'
const NAMED = new RegExp(`(?<![\\w./@:-])((?:[\\w-]+(?:\\.[\\w-]+)+\\/)?(?:livekit\\/livekit-server|cloudflare\\/cloudflared|axllent\\/mailpit|chrislusf\\/seaweedfs|aquasec\\/trivy|semgrep\\/semgrep|google\\/osv-scanner)(?::[^\\s"'\`)]+|@sha256:[0-9a-f]{64})|(?:${OFFICIAL})(?::v?\\d+[.-][^\\s"'\`)]*|:v?\\d{1,2}(?![\\w.:-])|@sha256:[0-9a-f]{64}))`, 'g')
// Node's own modules (`import v8 from 'node:v8'`) look like the node image at a bare major: never an image
const NODE_MODULES = new Set(builtinModules.map((m) => `node:${m}`))
// The test whose fixtures are the rules' own cases
const OWN_CASES = new Set(['scripts/check-pins.test.mjs'])
const SLANDR_OWN = new Set(['server', 'web', 'backup', 'caddy', 'video', 'livekit', 'meter'])

const kind = (file) => {
  const base = path.posix.basename(file)
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file) || /^\.github\/actions\/.+\/action\.ya?ml$/.test(file)) return 'workflow'
  if (/^Dockerfile(\..+)?$/.test(base) || base.endsWith('.Dockerfile')) return 'dockerfile'
  if (/compose[^/]*\.ya?ml$/.test(base)) return 'compose'
  if (/\.sh$/.test(base) && !/(^|\/)test\//.test(file)) return 'script'
  // a test's own images (backup-service builds one): CI runs them. A test beside what it tests (a *.test.mjs outside a
  // test/ folder) is read too, so its stand-in image moves with the Dockerfile's
  if (/\.m?js$/.test(base) && (/(^|\/)test\//.test(file) || /\.test\.m?js$/.test(base)) && !OWN_CASES.has(file)) return 'test'
  return null
}

/**
 * The files the check reads, from `git ls-files` (tracked ones only). A checkout may list folders of its own that
 * aren't Slandr's build in .private-paths at its root, each marked "unchecked"; Slandr's repository has no such file.
 */
export function listFiles(root) {
  const out = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const own = path.join(root, '.private-paths')
  const unchecked = !existsSync(own) ? [] : readFileSync(own, 'utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter(([p, flag]) => p && !p.startsWith('#') && flag === 'unchecked').map(([p]) => p)
  return out.split('\0').filter((f) => f && !unchecked.some((p) => f.startsWith(p)) && kind(f))
}

/** name:tag@digest → { name, tag, version, variant, digest } (the name without docker.io/library/). */
export function parseRef(ref) {
  const at = ref.indexOf('@')
  const digest = at >= 0 ? ref.slice(at + 1) : ''
  const nameTag = at >= 0 ? ref.slice(0, at) : ref
  const colon = nameTag.lastIndexOf(':')
  const hasTag = colon > nameTag.lastIndexOf('/')
  const name = (hasTag ? nameTag.slice(0, colon) : nameTag).replace(/^(docker\.io\/)?(library\/)?/, '')
  const tag = hasTag ? nameTag.slice(colon + 1) : ''
  const v = /^v?\d+(?:\.\d+)*/.exec(tag)
  return { name, tag, version: v ? v[0] : '', variant: v ? tag.slice(v[0].length) : tag, digest }
}

// ${VAR:-default} → default: what Compose runs when the variable isn't set (the calls harness's LIVEKIT_TAG)
const withDefaults = (s) => s.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*:?-([^}]*)\}/g, '$1')

/**
 * The rules, on { path: text } (paths relative to the repository, as git prints them). Returns { problems, counts }.
 */
export function check(files) {
  const problems = []
  const refs = [] // { at, ref } of every image from elsewhere that has a tag and digest, for rule 3
  const actions = [] // { at, name, pin: '<commit> # vX.Y.Z' }, for rule 1's "one release per action"
  let uses = 0, images = 0
  for (const [file, text] of Object.entries(files)) {
    const k = kind(file)
    if (!k) continue
    const lines = text.split('\n')
    const stages = new Set(['scratch'])
    if (k === 'dockerfile') for (const l of lines) { const m = /^\s*FROM\s.*\sAS\s+(\S+)\s*$/i.exec(l); if (m) stages.add(m[1].toLowerCase()) }
    lines.forEach((line, i) => {
      const at = `${file}:${i + 1}`
      if (/^\s*#/.test(line)) return
      // 1. actions by commit
      const u = k === 'workflow' && /^\s*(?:-\s+)?uses:\s*['"]?([^'"\s#]+)['"]?(.*)$/.exec(line)
      if (u) {
        const [, value, rest] = u
        if (value.startsWith('./')) return
        uses++
        if (value.startsWith('docker://')) { if (!DIGEST.test(value)) problems.push(`${at}: ${value} isn't pinned by digest (docker://name:version@sha256:…)`); return }
        if (!COMMIT.test(value)) problems.push(`${at}: ${value} isn't pinned by commit: write it as owner/repo@<40-hex commit> # vX.Y.Z (gh api repos/<owner>/<repo>/git/ref/tags/<tag> gives the commit; an annotated tag's object is the tag, follow it)`)
        else if (!/^\s+#\s*v\d+\.\d+\.\d+\b/.test(rest)) problems.push(`${at}: ${value} has no "# vX.Y.Z" comment saying which release the commit is (Dependabot keeps it up to date)`)
        else actions.push({ at, name: value.split('@')[0], pin: `${value.split('@')[1]} # ${/v\d+\.\d+\.\d+\S*/.exec(rest)[0]}` })
        return
      }
      // 2. images on FROM and image: lines
      const f = ((k === 'dockerfile' || k === 'compose' || k === 'workflow') && /^\s*(?:-\s*)?(FROM|image:)\s+(.*)$/i.exec(line))
        || (k === 'workflow' && /^\s*(container:)\s+(\S.*)$/.exec(line))
        || (k === 'dockerfile' && /^\s*(COPY|ADD|RUN)\s.*?--(?:from=|mount=\S*?\bfrom=)([^\s,]+)/i.exec(line))
      if (f) {
        const isFrom = f[1].toUpperCase() === 'FROM' || /^(COPY|ADD|RUN)$/i.test(f[1])
        const ref = f[2].split(/\s+/).filter((w) => w && !w.startsWith('--'))[0]?.replace(/^['"]|['"]$/g, '') ?? ''
        if (!ref || ref.startsWith('#') || stages.has(ref.toLowerCase()) || /^\d+$/.test(ref) || ref.includes('/slandr-') || ref.startsWith('slandr-') || SLANDR_OWN.has(ref)) return
        if (k === 'workflow' && /^\$\{\{/.test(ref)) return // a matrix's own value (release.yml's images are Slandr's)
        images++
        if (isFrom && ref.includes('$')) { problems.push(`${at}: FROM ${ref} is built from a variable: write the image out (name:<version>@sha256:<digest>), which Dependabot can read and move`); return }
        const plain = withDefaults(ref)
        if (!DIGEST.test(plain)) { problems.push(`${at}: ${ref} isn't pinned by digest: name:<version>@sha256:<digest of its multi-platform list> (CONTRIBUTING.md, Checks and tests)`); return }
        if (!parseRef(plain).tag) { problems.push(`${at}: ${ref} has a digest and no tag: name:<version>@sha256:<digest>, so it can be read and kept in step`); return }
        refs.push({ at, ref: plain })
        return
      }
      // 2. images named in a command line (workflows' run: steps, scripts, a Dockerfile's RUN)
      for (const m of withDefaults(line).matchAll(NAMED)) {
        images++
        const ref = m[1].replace(/[,;]+$/, '')
        if (NODE_MODULES.has(ref)) { images--; continue }
        if (!DIGEST.test(ref)) problems.push(`${at}: ${ref} isn't pinned by digest: name:<version>@sha256:<digest> (no updater sees an image in a command line: move it by hand)`)
        else if (!parseRef(ref).tag) problems.push(`${at}: ${ref} has a digest and no tag: name:<version>@sha256:<digest>`)
        else refs.push({ at, ref })
      }
      // 4. Caddy's own version
      if (k === 'dockerfile' && /^\s*ARG\s+(?:.*\s)?CADDY_VERSION\b/.test(line)) problems.push(`${at}: ARG CADDY_VERSION: xcaddy builds the builder image's own version (its CADDY_VERSION); a second one here can drift from the FROM lines`)
      if (k === 'dockerfile' && /\bxcaddy\s+build\s+v?(?:\d|\$)/.test(line)) problems.push(`${at}: xcaddy build names a version: leave it out, so it builds the builder image's own (the version its FROM lines name)`)
    })
    // 5. the release reads no CI cache
    if (file === '.github/workflows/release.yml') {
      lines.forEach((line, i) => { if (/type=gha\b/.test(line) && !/^\s*#/.test(line)) problems.push(`${file}:${i + 1}: type=gha: the release reads and writes only its own registry cache (S100), never CI's GitHub Actions cache`) })
      lines.forEach((line, i) => {
        if (!/^\s*(?:-\s+)?uses:\s*actions\/setup-node@/.test(line)) return
        let s = i
        while (s > 0 && !/^\s*-\s/.test(lines[s])) s--
        const indent = /^(\s*)/.exec(lines[s])[1].length
        for (let j = s + 1; j < lines.length && (lines[j].trim() === '' || /^(\s*)/.exec(lines[j])[1].length > indent); j++) {
          if (/^\s*cache(-dependency-path)?\s*:/.test(lines[j])) problems.push(`${file}:${j + 1}: setup-node with a cache: the release restores nothing CI saved (S100)`)
        }
      })
    }
  }
  // 1. one commit and one release per action, everywhere it's named: a comment changed on one line (or a commit moved
  // on one) shows as two ways of naming it. Whether the commit is that release isn't checked here (the network).
  const byAction = new Map()
  for (const a of actions) { if (!byAction.has(a.name)) byAction.set(a.name, new Map()); const m = byAction.get(a.name); if (!m.has(a.pin)) m.set(a.pin, []); m.get(a.pin).push(a.at) }
  for (const [name, pins] of byAction) {
    if (pins.size < 2) continue
    problems.push(`${name} is pinned ${pins.size} ways: one commit and one release everywhere (Dependabot moves them together):\n${[...pins].map(([pin, ats]) => `    ${pin.replace(/^([0-9a-f]{12})[0-9a-f]+/, '$1…')}  at ${ats.join(', ')}`).join('\n')}`)
  }
  // 3. one version and digest per image
  const byName = new Map()
  for (const r of refs) {
    const p = parseRef(r.ref)
    if (!byName.has(p.name)) byName.set(p.name, [])
    byName.get(p.name).push({ ...r, ...p })
  }
  for (const [name, list] of byName) {
    const variants = new Map()
    for (const r of list) {
      if (!variants.has(r.variant)) variants.set(r.variant, new Map())
      const values = variants.get(r.variant), v = `${r.tag}@${r.digest}`
      if (!values.has(v)) values.set(v, [])
      values.get(v).push(r.at)
    }
    for (const values of variants.values()) {
      if (values.size < 2) continue
      problems.push(`${name} is named ${values.size} ways: move them together (CI's services and LiveKit, the calls harness and the scanners by hand, since no updater sees them):\n${[...values].map(([v, ats]) => `    ${name}:${v.replace(/@sha256:([0-9a-f]{12})[0-9a-f]+/, '@sha256:$1…')}  at ${ats.join(', ')}`).join('\n')}`)
    }
    const versions = new Map()
    for (const r of list) { if (!versions.has(r.version)) versions.set(r.version, []); versions.get(r.version).push(`${r.at} (${r.tag})`) }
    if (versions.size > 1 && variants.size > 1) {
      problems.push(`${name}'s variants name different versions; they move together:\n${[...versions].map(([v, ats]) => `    ${v || '(none)'}  at ${ats.join(', ')}`).join('\n')}`)
    }
  }
  return { problems, counts: { uses, images, names: byName.size, files: Object.keys(files).filter(kind).length } }
}

// 6. Slandr's LiveKit image's tag (0.10.0 k11f)
/** The files docker/livekit's Dockerfile copies into its build or its image: what its tag stands for */
export const LIVEKIT_INPUTS = ['Dockerfile', 'PATCHES.md', 'go-licenses.sh', 'go.mod', 'go.sum', 'meter.patch', 'source.sh']
/** Their sha256 as `sha256sum <the inputs> | sha256sum` prints it, run in docker/livekit (files: name → Buffer or text) */
export function liveKitInputsSha(files) {
  const listing = LIVEKIT_INPUTS.map((f) => `${createHash('sha256').update(files[f]).digest('hex')}  ${f}\n`).join('')
  return createHash('sha256').update(listing).digest('hex')
}
/**
 * The tag's rule, on docker/livekit's inputs and TAG (`inputs`: name → contents) and the Compose files under deploy/
 * (`composes`: path → text). Returns the problems.
 */
export function checkLiveKitTag(inputs, composes) {
  const problems = []
  const tagFile = String(inputs.TAG ?? '')
  const tag = /^tag=(\S+)$/m.exec(tagFile)?.[1]
  const sha = /^sha256=([0-9a-f]{64})$/m.exec(tagFile)?.[1]
  if (!tag || !sha) return ['docker/livekit/TAG must hold a tag=<LiveKit version>-slandr.<n> line and a sha256=<64 hex> line']
  const lk = /^\s*(?:require\s+)?github\.com\/livekit\/livekit-server v(\d+\.\d+\.\d+)\b/m.exec(String(inputs['go.mod'] ?? ''))?.[1]
  if (!new RegExp(`^${(lk ?? 'none').replace(/\./g, '\\.')}-slandr\\.\\d+$`).test(tag)) problems.push(`docker/livekit/TAG: ${tag} isn't <the LiveKit release go.mod builds (${lk ?? 'none found'})>-slandr.<n>`)
  const missing = LIVEKIT_INPUTS.filter((f) => inputs[f] === undefined)
  if (missing.length) problems.push(`docker/livekit: ${missing.join(', ')} missing`)
  else {
    const now = liveKitInputsSha(inputs)
    if (now !== sha) problems.push(`docker/livekit changed since its image was tagged ${tag} (sha256 ${now.slice(0, 12)}…, TAG says ${sha.slice(0, 12)}…): give it a new tag (${tag.replace(/\d+$/, (n) => String(Number(n) + 1))}) in docker/livekit/TAG and every Compose file under deploy/, with sha256=${now}, so an update makes LiveKit's container again for it`)
  }
  let named = 0
  for (const [file, text] of Object.entries(composes)) {
    String(text).split('\n').forEach((line, i) => {
      const m = /slandr-livekit:([^\s'"]+)/.exec(line)
      if (!m || /^\s*#/.test(line)) return
      named++
      if (m[1] !== tag) problems.push(`${file}:${i + 1}: slandr-livekit:${m[1]}, but docker/livekit/TAG says ${tag} (Slandr's LiveKit is tagged by its own version, not Slandr's)`)
    })
  }
  if (!named) problems.push('No Compose file under deploy/ names slandr-livekit')
  return problems
}

/**
 * Rule 7: sites/'s wrangler (1.0.0). `pkg` and `lock` are sites/package.json and sites/package-lock.json as text
 * (undefined where they aren't), `workflows` is { path: text } of the workflows. Returns { problems, wrangler }.
 */
export function checkSites(pkg, lock, workflows) {
  const problems = []
  const runs = []
  for (const [file, text] of Object.entries(workflows)) {
    const lines = String(text).split('\n')
    let installs = false
    lines.forEach((line, i) => {
      if (/^\s*#/.test(line)) return
      const at = `${file}:${i + 1}`
      if (/\bnpm\s+ci\b/.test(line)) installs = true
      if (/^\s*(?:-\s+)?uses:\s*['"]?cloudflare\/wrangler-action\b/.test(line)) problems.push(`${at}: cloudflare/wrangler-action installs a wrangler of its own: run sites/'s (npm ci in sites/, then npx --no-install wrangler)`)
      if (/\b(?:npx|bunx|pnpx)\b[^#\n]*\bwrangler@|\bnpm\s+(?:exec|x)\b[^#\n]*\bwrangler\b|\bpnpm\s+dlx\b[^#\n]*\bwrangler\b|\b(?:npm|pnpm|yarn)\s+(?:i|install|add)\b[^#\n]*\bwrangler\b/.test(line)) problems.push(`${at}: wrangler fetched by name: run sites/'s, from its lockfile (npm ci in sites/, then npx --no-install wrangler)`)
      else if (/(?<![\w.-])wrangler\s+(?:deploy|delete|rollback|versions|deployments|publish|secret|dev|pages|kv|r2|d1|login|whoami|-)/.test(line) && !/\bnpx\s+--no-install\s+wrangler\b/.test(line)) problems.push(`${at}: wrangler run another way than npx --no-install wrangler (sites/'s own, after npm ci)`)
      else if (/\bnpx\s+--no-install\s+wrangler\b/.test(line)) runs.push(at)
    })
    if (lines.some((l) => !/^\s*#/.test(l) && /\bnpx\s+--no-install\s+wrangler\b/.test(l)) && !installs) problems.push(`${file}: runs wrangler with no npm ci of sites/package-lock.json before it`)
    // Each npm ci for sites/ (a step whose working-directory is sites, or a line naming it) runs no install scripts:
    // wrangler's tree has packages with them, and the deploy job's next step holds the token. Step by step, so the
    // working-directory may come before or after the run
    let step = []
    const flush = () => {
      const inSites = step.some(({ line }) => /^\s*(?:-\s+)?working-directory:\s*['"]?(?:\.\/)?sites(?:\/|['"]?\s*$)/.test(line))
      for (const { line, n } of step) {
        if (/^\s*#/.test(line) || !/\bnpm\s+ci\b/.test(line)) continue
        if ((inSites || /(?<![\w.-])sites\b/.test(line)) && !/\s--ignore-scripts\b/.test(line)) problems.push(`${file}:${n}: npm ci for sites/ without --ignore-scripts on the same line: its packages' install scripts would run (npm ci --ignore-scripts)`)
      }
      step = []
    }
    lines.forEach((line, i) => {
      if (/^\s*-\s+[\w-]+:/.test(line)) flush()
      step.push({ line, n: i + 1 })
    })
    flush()
  }
  if (pkg === undefined && lock === undefined) {
    if (runs.length) problems.push(`sites/package.json isn't here, but ${runs[0]} runs wrangler`)
    return { problems, wrangler: null }
  }
  let p, l
  try { p = JSON.parse(pkg); l = JSON.parse(lock) } catch (e) { return { problems: [...problems, `sites/package.json or sites/package-lock.json doesn't read as JSON (${e.message})`], wrangler: null } }
  const deps = { ...(p.dependencies ?? {}), ...(p.devDependencies ?? {}) }
  if (!deps.wrangler) problems.push('sites/package.json: no wrangler')
  for (const [name, v] of Object.entries(deps)) if (!/^\d+\.\d+\.\d+$/.test(v)) problems.push(`sites/package.json: ${name} is ${v}, not one exact version (x.y.z)`)
  const root = l.packages?.['']
  if (l.lockfileVersion !== 3 || !root) problems.push('sites/package-lock.json: not an npm lockfile of version 3 (npm install --package-lock-only in sites/ writes one)')
  else {
    const locked = { ...(root.dependencies ?? {}), ...(root.devDependencies ?? {}) }
    if (JSON.stringify(Object.entries(locked).sort()) !== JSON.stringify(Object.entries(deps).sort())) problems.push('sites/package-lock.json was written for other versions than sites/package.json names: npm install --package-lock-only in sites/')
    for (const [name, v] of Object.entries(deps)) {
      const got = l.packages[`node_modules/${name}`]?.version
      if (got !== v) problems.push(`sites/package-lock.json: ${name} resolves ${got ?? 'nothing'}, but sites/package.json names ${v}`)
    }
    for (const [at, e] of Object.entries(l.packages)) {
      if (!at || e.link) continue
      if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(e.integrity ?? '')) problems.push(`sites/package-lock.json: ${at} has no sha512 integrity`)
      if (!String(e.resolved ?? '').startsWith('https://registry.npmjs.org/')) problems.push(`sites/package-lock.json: ${at} isn't from https://registry.npmjs.org/ (${e.resolved ?? 'no resolved'})`)
    }
  }
  return { problems, wrangler: deps.wrangler ?? null }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
  const files = Object.fromEntries(listFiles(root).map((f) => [f, readFileSync(path.join(root, f), 'utf8')]))
  const { problems, counts } = check(files)
  const lkDir = path.join(root, 'docker/livekit')
  const inputs = Object.fromEntries([...LIVEKIT_INPUTS, 'TAG'].map((f) => { try { return [f, readFileSync(path.join(lkDir, f))] } catch { return [f, undefined] } }))
  problems.push(...checkLiveKitTag(inputs, Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith('deploy/') && kind(f) === 'compose'))))
  const own = (f) => (existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), 'utf8') : undefined)
  const sites = checkSites(own('sites/package.json'), own('sites/package-lock.json'), Object.fromEntries(Object.entries(files).filter(([f]) => kind(f) === 'workflow')))
  problems.push(...sites.problems)
  if (problems.length) {
    for (const p of problems) console.error(p)
    console.error(`\n${problems.length} problem(s) with what's pinned (CONTRIBUTING.md, Checks and tests, says how to move a version).`)
    process.exit(1)
  }
  console.log(`Pinned and in step: ${counts.uses} actions by commit, ${counts.images} image references by version and digest (${counts.names} images, one version each), in ${counts.files} files; Caddy builds its builder's version; the release reads no CI cache; Slandr's LiveKit is tagged by its own version${sites.wrangler ? `; the sites' wrangler is ${sites.wrangler}, from its lockfile` : ''}.`)
}
