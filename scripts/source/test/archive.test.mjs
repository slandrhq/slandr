// scripts/source/archive.mjs on throwaway repositories: what goes in and what never does, the same bytes twice,
// the refusals (a link, a submodule, a path that escapes, an output inside the repository), two runs at once, and
// the index. Every repository is made under SOURCE_TEST_DIR (an existing folder; the system's temporary folder when
// unset), and every git command that writes names a folder inside it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readTar, writeTar, gzip } from '../lib/tar.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ARCHIVE = path.resolve(HERE, '../archive.mjs')
const PATHS = path.resolve(HERE, '../paths.json')
const sha256 = (b) => createHash('sha256').update(b).digest('hex')
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep)
const HOME_REPO = spawnSync('git', ['-C', HERE, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim()

const base = process.env.SOURCE_TEST_DIR || os.tmpdir()
assert.ok(fs.existsSync(base), `SOURCE_TEST_DIR (${base}) must be an existing folder`)
const ROOT = fs.mkdtempSync(path.join(fs.realpathSync(base), 'source-archive-'))
assert.ok(!HOME_REPO || !inside(ROOT, fs.realpathSync(HOME_REPO)), 'SOURCE_TEST_DIR must be outside the repository')
let n = 0

const env = { PATH: process.env.PATH, HOME: ROOT, LANG: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: ROOT,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_AUTHOR_DATE: '2026-03-04T05:06:07Z', GIT_COMMITTER_DATE: '2026-03-04T05:06:07Z' }
function git(dir, args) {
  assert.ok(inside(fs.realpathSync(dir), ROOT) && fs.realpathSync(dir) !== ROOT, `git ${args[0]} outside the test folder`)
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

const TREE = {
  'package.json': JSON.stringify({ name: 'slandr', version: '1.2.3', license: 'AGPL-3.0-or-later', engines: { node: '>=24' } }),
  'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'\n  - docs\n",
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  '.nvmrc': '24\n',
  LICENSE: 'the licence\n',
  'PLANS.md': 'private plans\n',
  'private-notes/notes.md': 'private\n',
  'apps/client/package.json': JSON.stringify({ name: '@slandr/client', version: '1.2.3' }),
  'apps/client/src/main.tsx': 'export {}\n',
  'apps/client/build.sh': '#!/bin/sh\n',
  'apps/server/package.json': JSON.stringify({ name: '@slandr/server', version: '1.2.3' }),
  'apps/server/src/index.ts': 'the server, never handed out\n',
  'apps/claude-bot/package.json': JSON.stringify({ name: 'claude-bot' }),
  'apps/claude-bot/src/bot.ts': 'the bot\n',
  'docs/package.json': JSON.stringify({ name: 'docs' }),
  'docs/index.md': '# docs\n',
  'packages/shared/package.json': JSON.stringify({ name: '@slandr/shared', version: '1.2.3' }),
  'packages/shared/src/index.ts': 'export {}\n',
  [`apps/client/src/${'deep/'.repeat(30)}long-name-${'x'.repeat(120)}.ts`]: 'a long path\n',
  '.github/workflows/ci.yml': '      - uses: pnpm/action-setup@v4\n        with:\n          version: 10.30.3\n',
}

function makeRepo(files = TREE, { tag = 'v1.2.3', setup } = {}) {
  const dir = path.join(ROOT, `repo-${++n}`)
  fs.mkdirSync(dir)
  git(dir, ['init', '-q', '-b', 'main'])
  for (const [p, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), body) }
  fs.chmodSync(path.join(dir, 'apps/client/build.sh'), 0o755)
  setup?.(dir)
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'the commit'])
  if (tag) git(dir, ['tag', tag])
  return dir
}

const run = (repo, args) => spawnSync(process.execPath, [ARCHIVE, '--repo', repo, ...args], { encoding: 'utf8', env })
const outDir = () => { const d = path.join(ROOT, `out-${++n}`); fs.mkdirSync(d); return d }
const members = (file) => readTar(fs.readFileSync(file))

test('an archive holds the listed paths at the tag and the other members\' package.json, nothing private, the same bytes twice', () => {
  const repo = makeRepo()
  // An uncommitted change in the working tree never reaches the archive
  fs.writeFileSync(path.join(repo, 'apps/client/src/main.tsx'), 'NOT COMMITTED\n')
  const a = outDir(), b = outDir()
  const r1 = run(repo, ['--ref', 'v1.2.3', '--out', a]), r2 = run(repo, ['--ref', 'v1.2.3', '--out', b])
  assert.equal(r1.status, 0, r1.stderr)
  assert.equal(r2.status, 0, r2.stderr)
  const fa = fs.readFileSync(path.join(a, 'slandr-1.2.3-source.tar.gz')), fb = fs.readFileSync(path.join(b, 'slandr-1.2.3-source.tar.gz'))
  assert.equal(sha256(fa), sha256(fb), 'two runs of one tag give one SHA-256')
  assert.equal(fs.readFileSync(path.join(a, 'slandr-1.2.3-source.tar.gz.sha256'), 'utf8'), `${sha256(fa)}  slandr-1.2.3-source.tar.gz\n`)
  const m = members(path.join(a, 'slandr-1.2.3-source.tar.gz'))
  const paths = m.map((x) => x.path)
  assert.equal(paths[0], 'slandr-1.2.3/SOURCE-INFO.txt', 'SOURCE-INFO.txt comes first')
  for (const p of ['apps/client/src/main.tsx', 'packages/shared/src/index.ts', 'apps/server/package.json', 'docs/package.json', 'pnpm-lock.yaml', 'LICENSE', '.nvmrc']) assert.ok(paths.includes(`slandr-1.2.3/${p}`), `${p} is in it`)
  for (const p of ['apps/server/src/index.ts', 'apps/claude-bot/package.json', 'apps/claude-bot/src/bot.ts', 'docs/index.md', 'PLANS.md', 'private-notes/notes.md', '.github/workflows/ci.yml']) assert.ok(!paths.includes(`slandr-1.2.3/${p}`), `${p} is not`)
  assert.ok(paths.some((p) => p.length > 255), 'a path longer than ustar holds (a pax header)')
  assert.equal(m.find((x) => x.path.endsWith('/main.tsx')).buf.toString(), 'export {}\n', 'the commit\'s bytes, not the working tree\'s')
  assert.equal(m.find((x) => x.path.endsWith('/build.sh')).mode, 0o755)
  assert.equal(m.find((x) => x.path.endsWith('/LICENSE')).mode, 0o644)
  assert.ok(m.every((x) => x.mtime === Date.parse('2026-03-04T05:06:07Z') / 1000), 'every entry has the commit\'s time')
  const info = m[0].buf.toString()
  assert.match(info, /^Commit: [0-9a-f]{40}$/m)
  assert.match(info, /^Licence: AGPL-3\.0-or-later$/m)
  assert.match(info, /^pnpm: 10\.30\.3 /m)
  assert.match(info, /corepack pnpm@10\.30\.3 install --frozen-lockfile/)
  assert.match(info, /Not here at all: apps\/claude-bot\/package\.json/)
  // The system's tar reads it the same way (the long path too)
  const listed = spawnSync('tar', ['-tzf', path.join(a, 'slandr-1.2.3-source.tar.gz')], { encoding: 'utf8' })
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(listed.stdout.trim().split('\n'), paths)
})

test('a desktop dependency list goes in as apps/desktop/desktop-dependencies.json and SOURCE-INFO.txt names its package', () => {
  const repo = makeRepo({ ...TREE, 'apps/desktop/package.json': JSON.stringify({ name: '@slandr/desktop', version: '1.2.3' }) })
  const deps = path.join(ROOT, `deps-${++n}.json`)
  fs.writeFileSync(deps, JSON.stringify({ reconstructedFrom: { file: 'slandr-1.2.3-x86_64.AppImage', sha256: 'a'.repeat(64) }, packages: [] }))
  const out = outDir()
  const r = run(repo, ['--ref', 'v1.2.3', '--out', out, '--deps', deps])
  assert.equal(r.status, 0, r.stderr)
  const m = members(path.join(out, 'slandr-1.2.3-source.tar.gz'))
  assert.ok(m.some((x) => x.path === 'slandr-1.2.3/apps/desktop/desktop-dependencies.json'))
  assert.match(m[0].buf.toString(), /^Desktop dependencies: apps\/desktop\/desktop-dependencies\.json, from slandr-1\.2\.3-x86_64\.AppImage \(SHA-256 a{64}\)$/m)
  const bad = path.join(ROOT, `deps-${++n}.json`)
  fs.writeFileSync(bad, '{"packages": []}')
  assert.equal(run(repo, ['--ref', 'v1.2.3', '--out', outDir(), '--deps', bad]).status, 2, 'a list that names no package is refused')
})

test('a symbolic link or a submodule under a listed path stops the run, and writes nothing', () => {
  const link = makeRepo(TREE, { setup: (dir) => fs.symlinkSync('../../../private-notes/notes.md', path.join(dir, 'apps/client/src/notes.md')) })
  const o1 = outDir()
  const r1 = run(link, ['--ref', 'v1.2.3', '--out', o1])
  assert.equal(r1.status, 1)
  assert.match(r1.stderr, /symbolic link/)
  assert.deepEqual(fs.readdirSync(o1), [])

  const sub = makeRepo(TREE, { tag: null })
  git(sub, ['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},packages/vendored`])
  git(sub, ['commit', '-q', '-m', 'a submodule'])
  git(sub, ['tag', 'v1.2.3'])
  const r2 = run(sub, ['--ref', 'v1.2.3', '--out', outDir()])
  assert.equal(r2.status, 1)
  assert.match(r2.stderr, /submodule/)
})

test('a path in the list that escapes is refused, and so is an output folder inside the repository', () => {
  const repo = makeRepo()
  for (const bad of ['../outside/', 'apps/../../x', '/etc/passwd', 'apps//client/']) {
    const list = path.join(ROOT, `paths-${++n}.json`)
    const j = JSON.parse(fs.readFileSync(PATHS, 'utf8'))
    if (bad.endsWith('/')) j.folders.push(bad); else j.files.push(bad)
    fs.writeFileSync(list, JSON.stringify(j))
    const r = run(repo, ['--ref', 'v1.2.3', '--out', outDir(), '--paths', list])
    assert.notEqual(r.status, 0, `${bad} is refused`)
    assert.match(r.stderr, /paths\.json/)
  }
  const inRepo = run(repo, ['--ref', 'v1.2.3', '--out', path.join(repo, 'out')])
  assert.equal(inRepo.status, 2)
  assert.ok(!fs.existsSync(path.join(repo, 'out')))
})

test('a listed path under a never-entry stops the run', () => {
  const repo = makeRepo()
  const list = path.join(ROOT, `paths-${++n}.json`)
  const j = JSON.parse(fs.readFileSync(PATHS, 'utf8'))
  j.folders.push('apps/server/')
  fs.writeFileSync(list, JSON.stringify(j))
  const r = run(repo, ['--ref', 'v1.2.3', '--out', outDir(), '--paths', list])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /never goes in an archive/)
})

test('two runs at once into one folder leave one whole archive and no temporary file', async () => {
  const repo = makeRepo()
  const out = outDir()
  const once = () => new Promise((resolve) => { const c = spawn(process.execPath, [ARCHIVE, '--repo', repo, '--ref', 'v1.2.3', '--out', out], { env }); c.on('exit', resolve) })
  const codes = await Promise.all([once(), once(), once(), once()])
  assert.deepEqual(codes, [0, 0, 0, 0])
  assert.deepEqual(fs.readdirSync(out).sort(), ['slandr-1.2.3-source.tar.gz', 'slandr-1.2.3-source.tar.gz.sha256'])
  const buf = fs.readFileSync(path.join(out, 'slandr-1.2.3-source.tar.gz'))
  assert.equal(fs.readFileSync(path.join(out, 'slandr-1.2.3-source.tar.gz.sha256'), 'utf8').slice(0, 64), sha256(buf))
  assert.ok(readTar(buf).length > 5)
})

test('the index: newest first, no script, the ledger\'s public facts only, a second archive in its place, a wrong .sha256 said', () => {
  const repo = makeRepo(TREE, { tag: 'v1.2.3' })
  fs.writeFileSync(path.join(repo, 'apps/client/src/main.tsx'), 'export const x = 1\n')
  git(repo, ['commit', '-q', '-am', 'next'])
  git(repo, ['tag', 'v1.10.0'])
  const out = outDir()
  for (const t of ['v1.2.3', 'v1.10.0']) assert.equal(run(repo, ['--ref', t, '--out', out]).status, 0)
  fs.writeFileSync(path.join(out, 'slandr-app-1.10.0-plugin-client.tar.gz'), gzip(writeTar([{ path: 'x/y', buf: Buffer.from('y'), mode: 0o644 }], 0)))
  fs.writeFileSync(path.join(out, 'ledger.json'), JSON.stringify({ correction: 'The old link <is> private.', versions: {
    '1.10.0': { browser: { where: 'slandr.app', from: '2026-03-05', to: null }, desktop: null, otherArchives: [{ name: 'slandr-app-1.10.0-plugin-client.tar.gz', part: 'plugin', what: 'a plugin compiled in' }], notes: [], sources: ['a private note'] },
    '1.2.3': { browser: { where: 'slandr.app', from: 'unknown', to: 'unknown' }, desktop: { packages: ['deb'], from: 'unknown', to: 'unknown', access: 'open', artifactsExpire: 'run 1: 2027-01-01' }, notes: ['A <b>note</b>.'], sources: [] },
  } }))
  fs.writeFileSync(path.join(out, 'slandr-1.2.3-source.tar.gz.sha256'), `${'0'.repeat(64)}  slandr-1.2.3-source.tar.gz\n`)
  const r = spawnSync(process.execPath, [ARCHIVE, '--index', out], { encoding: 'utf8', env })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /slandr-1\.2\.3-source\.tar\.gz: its bytes' SHA-256 isn't the one/)
  const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'))
  assert.deepEqual(index.versions.map((v) => v.version), ['1.10.0', '1.2.3'], 'newest first, by number')
  assert.equal(index.versions[0].archives[1].name, 'slandr-app-1.10.0-plugin-client.tar.gz')
  assert.equal(index.versions[1].archives[0].sha256Matches, false)
  const all = JSON.stringify(index) + fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.ok(!all.includes('a private note') && !all.includes('2027-01-01'), 'sources and artifact dates stay in the ledger')
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.ok(!/<script/i.test(html), 'no script')
  assert.match(html, /The old link &lt;is&gt; private\./)
  assert.match(html, /A &lt;b&gt;note&lt;\/b&gt;\./)
  assert.ok(html.indexOf('Slandr 1.10.0') < html.indexOf('Slandr 1.2.3'))
  const sums = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8').trim().split('\n')
  assert.equal(sums.length, 3)
  for (const line of sums) { const [sum, name] = line.split('  '); assert.equal(sha256(fs.readFileSync(path.join(out, name))), sum) }
})

test('fix round 1: the Licence line names the packages with another licence; a lockfile says how to use it; the index names no unpublished file', () => {
  const repo = makeRepo({ ...TREE,
    'apps/desktop/package.json': JSON.stringify({ name: '@slandr/desktop', version: '1.2.3', license: 'AGPL-3.0-or-later' }),
    'packages/interface/package.json': JSON.stringify({ name: '@slandr/interface', version: '1.0.0', license: 'MIT' }),
    'packages/plugin/package.json': JSON.stringify({ name: '@slandr/plugin', version: '1.0.0', license: 'MIT' }) })
  const lock = path.join(ROOT, `lock-${++n}.json`)
  fs.writeFileSync(lock, '{"lockfileVersion":3}\n')
  const out = outDir()
  const r = run(repo, ['--ref', 'v1.2.3', '--out', out, '--lock', lock])
  assert.equal(r.status, 0, r.stderr)
  const info = members(path.join(out, 'slandr-1.2.3-source.tar.gz'))[0].buf.toString()
  assert.match(info, /^Licence: AGPL-3\.0-or-later \(the root package\.json's; packages\/interface and packages\/plugin: MIT, in their own package\.json\)$/m)
  assert.match(info, /copy this file into the staging folder as package-lock\.json and run npm ci --omit=dev --ignore-scripts there/)
  // a tree whose packages all share the root's licence: the line as it was
  const plain = outDir()
  assert.equal(run(makeRepo(), ['--ref', 'v1.2.3', '--out', plain]).status, 0)
  assert.match(members(path.join(plain, 'slandr-1.2.3-source.tar.gz'))[0].buf.toString(), /^Licence: AGPL-3\.0-or-later$/m)
  // ledger.json is never published (it holds the sources), so the index doesn't send anyone to it
  assert.equal(spawnSync(process.execPath, [ARCHIVE, '--index', out], { encoding: 'utf8', env }).status, 0)
  assert.ok(!fs.readFileSync(path.join(out, 'index.json'), 'utf8').includes('ledger.json'))
  assert.ok(!fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes('ledger.json'))
})

test('fix round 1: a pax header is read by its byte lengths, so a long path with letters beyond ASCII comes back whole', () => {
  const long = `slandr-1.2.3/apps/client/src/${'é'.repeat(60)}/${'ü'.repeat(70)}.ts`, wide = `slandr-1.2.3/${'ñ'.repeat(130)}.md`
  const files = [{ path: long, buf: Buffer.from('a\n'), mode: 0o644 }, { path: wide, buf: Buffer.from('b\n'), mode: 0o644 }, { path: 'slandr-1.2.3/after.txt', buf: Buffer.from('c\n'), mode: 0o644 }]
  const back = readTar(gzip(writeTar(files, 0)))
  assert.deepEqual(back.map((x) => x.path), files.map((f) => f.path))
  assert.deepEqual(back.map((x) => x.buf.toString()), ['a\n', 'b\n', 'c\n'])
  // GNU tar reads the same names
  const file = path.join(ROOT, `pax-${++n}.tar.gz`)
  fs.writeFileSync(file, gzip(writeTar(files, 0)))
  const listed = spawnSync('tar', ['-tzf', file], { encoding: 'utf8', env: { ...env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } })
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(listed.stdout.trim().split('\n'), files.map((f) => f.path))
})
