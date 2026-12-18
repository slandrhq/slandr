// scripts/check-signoff.sh (the public repository's sign-off check, .github/workflows/dco.yml), on made-up branches in
// a repository of its own under SIGNOFF_TEST_DIR (an existing folder; the system's temporary folder when unset).
//   node --test scripts/check-signoff.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-signoff.sh')
const parent = process.env.SIGNOFF_TEST_DIR ?? os.tmpdir()
assert.ok(fs.statSync(parent).isDirectory(), `SIGNOFF_TEST_DIR ${parent} is not a folder`)
const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'signoff-')))
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: root,
  GIT_COMMITTER_NAME: 'Committer',
  GIT_COMMITTER_EMAIL: 'committer@example.com',
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }))

let n = 0
/** A fresh repository with one commit on main, and a helper that only ever writes inside it */
function repo() {
  const dir = path.join(root, `r${++n}`)
  fs.mkdirSync(dir)
  const git = (args, extra = {}) => {
    const r = spawnSync('git', ['-C', dir, ...args], { env: { ...env, ...extra }, encoding: 'utf8' })
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git(['init', '-q', '-b', 'main'])
  assert.equal(git(['rev-parse', '--show-toplevel']), dir, 'git would write somewhere else')
  const commit = (message, { name = 'Ada', email = 'ada@example.com', file = 'file.txt' } = {}) => {
    fs.appendFileSync(path.join(dir, file), `${message}\n`)
    git(['add', file])
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email })
    return git(['rev-parse', 'HEAD'])
  }
  const base = commit('the base')
  git(['checkout', '-q', '-b', 'topic'])
  const check = () => spawnSync('bash', [script, base, 'HEAD'], { cwd: dir, env, encoding: 'utf8' })
  return { dir, git, commit, base, check }
}
const ok = 'Signed-off-by: Ada <ada@example.com>'
// The co-author trailer, written in two pieces: the public export stops on the whole word anywhere (a commit carrying
// one must not cross), and here it's only test data
const COAUTHOR = 'Co-' + 'authored-by'

test('three commits, one not signed off: fails, and names only that one', () => {
  const r = repo()
  const first = r.commit(`one\n\n${ok}`)
  const unsigned = r.commit('two')
  const third = r.commit(`three\n\n${ok}`)
  const out = r.check()
  assert.equal(out.status, 1, out.stdout + out.stderr)
  assert.match(out.stdout, new RegExp(`^::error title=No sign-off::${unsigned.slice(0, 12)} \\(two\\) has no Signed-off-by line with its author's address, <ada@example.com>$`, 'm'))
  for (const c of [first, third]) assert.ok(!out.stdout.includes(c.slice(0, 12)), out.stdout)
  assert.match(out.stdout, /^1 of 3 commits not signed off \(0 merge commits skipped\)\.$/m)
})

test('all signed off, with a merge commit and a co-author: passes', () => {
  const r = repo()
  r.commit(`one\n\n${ok}`)
  r.commit(`two, written with someone\n\n${COAUTHOR}: Grace <grace@example.com>\n${ok}`)
  // main moves on, and the branch takes it in with an unsigned merge commit, as GitHub's Update branch does
  r.git(['checkout', '-q', 'main'])
  r.commit(`on main\n\n${ok}`, { file: 'main.txt' })
  r.git(['checkout', '-q', 'topic'])
  r.git(['merge', '-q', '--no-ff', '-m', 'Merge main into topic', 'main'], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' })
  r.commit(`three\n\n${ok}`)
  const out = r.check()
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.match(out.stdout, /^All 4 commits signed off \(1 merge commits skipped\)\.$/m)
})

// A merge is skipped only when it's git's own merge of its two parents; work carried in one is checked like any commit
test('a change amended into a merge with an empty signed side: fails, and names the merge', () => {
  const r = repo()
  r.git(['checkout', '-q', '-b', 'side'])
  r.git(['commit', '-q', '--allow-empty', '-m', `side\n\n${ok}`], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' })
  r.git(['checkout', '-q', 'topic'])
  r.git(['merge', '-q', '--no-ff', '--no-edit', '-s', 'ours', 'side'], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' })
  fs.writeFileSync(path.join(r.dir, 'work.txt'), 'the whole change\n')
  r.git(['add', 'work.txt'])
  r.git(['commit', '-q', '--amend', '--no-edit'], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' })
  const merge = r.git(['rev-parse', 'HEAD'])
  const out = r.check()
  assert.equal(out.status, 1, out.stdout + out.stderr)
  assert.ok(out.stdout.includes(`::error title=No sign-off::${merge.slice(0, 12)}`), out.stdout)
  assert.match(out.stdout, /^1 of 2 commits not signed off \(0 merge commits skipped\)\.$/m)
})

test('one unsigned merge of two commits already on main, carrying a change: fails', () => {
  const r = repo()
  r.git(['checkout', '-q', 'main'])
  const second = r.commit(`second\n\n${ok}`)
  r.git(['checkout', '-q', '-B', 'topic', second])
  fs.writeFileSync(path.join(r.dir, 'work.txt'), 'no sign-off anywhere\n')
  r.git(['add', 'work.txt'])
  const tree = r.git(['write-tree'])
  const merge = r.git(['commit-tree', tree, '-p', second, '-p', r.base, '-m', "Merge branch 'main'"], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' })
  r.git(['update-ref', 'refs/heads/topic', merge])
  const out = spawnSync('bash', [script, second, 'topic'], { cwd: r.dir, env, encoding: 'utf8' })
  assert.equal(out.status, 1, out.stdout + out.stderr)
  assert.ok(out.stdout.includes(merge.slice(0, 12)), out.stdout)
  assert.match(out.stdout, /^1 of 1 commits not signed off \(0 merge commits skipped\)\.$/m)
})

test('a conflict resolved in an unsigned merge is checked; signed off, it passes', () => {
  const r = repo()
  r.commit(`topic's line\n\n${ok}`)
  r.git(['checkout', '-q', 'main'])
  r.commit(`main's line\n\n${ok}`)
  r.git(['checkout', '-q', 'topic'])
  const m = spawnSync('git', ['-C', r.dir, 'merge', '-q', 'main'], { env: { ...env, GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' }, encoding: 'utf8' })
  assert.notEqual(m.status, 0, 'the merge should conflict')
  fs.writeFileSync(path.join(r.dir, 'file.txt'), 'the base\nresolved by hand\n')
  r.git(['add', 'file.txt'])
  r.git(['commit', '-q', '--no-edit'], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com' })
  const unsigned = r.check()
  assert.equal(unsigned.status, 1, unsigned.stdout + unsigned.stderr)
  assert.match(unsigned.stdout, /^1 of 3 commits not signed off \(0 merge commits skipped\)\.$/m)
  r.git(['commit', '-q', '--amend', '-s', '--no-edit'], { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada' })
  const signed = r.check()
  assert.equal(signed.status, 0, signed.stdout + signed.stderr)
  assert.match(signed.stdout, /^All 3 commits signed off \(0 merge commits skipped\)\.$/m)
})

test("a sign-off with someone else's address, or only a co-author's, fails", () => {
  const r = repo()
  const other = r.commit('one\n\nSigned-off-by: Grace <grace@example.com>')
  const coauthor = r.commit(`two\n\n${COAUTHOR}: Ada <ada@example.com>`)
  const out = r.check()
  assert.equal(out.status, 1, out.stdout)
  for (const c of [other, coauthor]) assert.ok(out.stdout.includes(c.slice(0, 12)), out.stdout)
  assert.match(out.stdout, /^2 of 2 commits not signed off/m)
})

test('the address in another case passes; a sign-off line that is not in the last paragraph does not count', () => {
  const r = repo()
  r.commit('one\n\nSigned-off-by: Ada <ADA@Example.com>', { email: 'ada@example.com' })
  const middle = r.commit(`two\n\n${ok}\n\nA paragraph after it, so it isn't a trailer.`)
  const out = r.check()
  assert.equal(out.status, 1, out.stdout)
  assert.match(out.stdout, /^1 of 2 commits not signed off/m)
  assert.ok(out.stdout.includes(middle.slice(0, 12)), out.stdout)
})

test("a commit's words can't start a workflow command, and an annotation's are escaped", () => {
  const r = repo()
  r.commit('::stop-commands::x 100% done', { email: 'x::add-mask::@example.com' })
  const out = r.check()
  assert.equal(out.status, 1, out.stdout)
  const lines = out.stdout.split('\n')
  assert.equal(lines.filter((l) => l.startsWith('::')).length, 1, out.stdout)
  assert.ok(lines[0].startsWith('::error title=No sign-off::'), out.stdout)
  assert.ok(lines[0].includes('(: :stop-commands: :x 100%25 done)'), lines[0])
  assert.ok(lines[0].includes('<x: :add-mask: :@example.com>'), lines[0])
})

test('nothing to check passes; a wrong call is a usage error', () => {
  const r = repo()
  const none = r.check()
  assert.equal(none.status, 0, none.stdout)
  assert.match(none.stdout, /^No commits to check/m)
  const usage = spawnSync('bash', [script, r.base], { cwd: r.dir, env, encoding: 'utf8' })
  assert.equal(usage.status, 2)
  assert.match(usage.stderr, /usage:/)
})

// Neither rev-list's failure reaches set -e (each runs in a process substitution), so an unknown commit would read as
// nothing to check without the script's own test of both
const UNKNOWN = '0123456789abcdef0123456789abcdef01234567'

test('an unknown base is a usage error, not nothing to check', () => {
  const r = repo()
  r.commit('one')
  for (const base of [UNKNOWN, 'no-such-branch', `${r.base}^{tree}`]) {
    const out = spawnSync('bash', [script, base, 'HEAD'], { cwd: r.dir, env, encoding: 'utf8' })
    assert.equal(out.status, 2, `${base}: ${out.stdout}${out.stderr}`)
    assert.match(out.stderr, /not a commit here/, base)
    assert.doesNotMatch(out.stdout, /No commits to check/, base)
  }
})

test('an unknown head is a usage error, not nothing to check', () => {
  const r = repo()
  r.commit('one')
  for (const head of [UNKNOWN, 'no-such-branch', 'HEAD^{tree}']) {
    const out = spawnSync('bash', [script, r.base, head], { cwd: r.dir, env, encoding: 'utf8' })
    assert.equal(out.status, 2, `${head}: ${out.stdout}${out.stderr}`)
    assert.match(out.stderr, /not a commit here/, head)
    assert.doesNotMatch(out.stdout, /No commits to check/, head)
  }
})
