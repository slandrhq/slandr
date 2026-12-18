// scripts/check-advisories.mjs's rules (0.10.0 K6), on made-up files (CI's check job runs it on the repository's own).
//   node --test scripts/check-advisories.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { check, readIgnoreGhsas } from './check-advisories.mjs'

const today = '2026-11-08'
const entry = (id, until, reason = 'dev only: the client build; k6f bumps vite') =>
  `[[IgnoredVulns]]\nid = "${id}"\n${until === null ? '' : `ignoreUntil = ${until}\n`}${reason === null ? '' : `reason = "${reason}"\n`}`
const workspace = (...ids) => `packages:\n  - 'apps/*'\n\nauditConfig:\n  ignoreGhsas:\n    # a group\n${ids.map((i) => `    - ${i}\n`).join('')}`
const run = (over) => check({ osvToml: '', workspaceYaml: '', trivyIgnore: '', today, ...over })

test('entries with a reason and a date within 90 days pass', () => {
  assert.deepEqual(run({ osvToml: `# heading\n${entry('GHSA-aaaa-bbbb-cccc', '2026-12-31')}\n${entry('GHSA-dddd-eeee-ffff', '2027-02-06')}`, workspaceYaml: workspace('GHSA-aaaa-bbbb-cccc') }), [])
})

test('an entry with no date, no reason or an empty reason fails', () => {
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', null) }).join('\n'), /no ignoreUntil/)
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-12-31', null) }).join('\n'), /no reason/)
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-12-31', '  ') }).join('\n'), /no reason/)
})

test('a date past, more than 90 days out, or not a date fails', () => {
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-11-07') }).join('\n'), /has passed/)
  assert.deepEqual(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-11-08') }), [])
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2027-02-07') }).join('\n'), /more than 90 days out/)
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '"soon"') }).join('\n'), /isn't a date/)
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-13-01') }).join('\n'), /isn't a date|has passed|more than/)
})

test('a package ignored whole, a duplicate, or a stray line fails', () => {
  assert.match(run({ osvToml: '[[PackageOverrides]]\nname = "vite"\nignore = true\n' }).join('\n'), /only \[\[IgnoredVulns\]\]/)
  assert.match(run({ osvToml: `${entry('GHSA-aaaa-bbbb-cccc', '2026-12-31')}${entry('GHSA-aaaa-bbbb-cccc', '2026-12-31')}` }).join('\n'), /named twice/)
  assert.match(run({ osvToml: 'id = "GHSA-aaaa-bbbb-cccc"\n' }).join('\n'), /not an entry's key = value/)
})

test("pnpm's ignoreGhsas must each be in osv-scanner.toml and not past its date", () => {
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-12-31'), workspaceYaml: workspace('GHSA-zzzz-zzzz-zzzz') }).join('\n'), /names GHSA-zzzz-zzzz-zzzz, which osv-scanner.toml doesn't/)
  assert.match(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-10-01'), workspaceYaml: workspace('GHSA-aaaa-bbbb-cccc') }).join('\n'), /whose osv-scanner.toml entry fails/)
  assert.deepEqual(readIgnoreGhsas(`${workspace('GHSA-1', 'GHSA-2')}\nonlyBuiltDependencies:\n  - electron\n`), ['GHSA-1', 'GHSA-2'])
})

test("pnpm's auditConfig holds ignoreGhsas alone, as a block, and package.json names none", () => {
  assert.deepEqual(run({ osvToml: entry('GHSA-aaaa-bbbb-cccc', '2026-12-31'), workspaceYaml: workspace('GHSA-aaaa-bbbb-cccc') }), [])
  assert.match(run({ workspaceYaml: `${workspace()}  ignoreCves:\n    - CVE-2026-0001\n` }).join('\n'), /auditConfig\.ignoreCves: only ignoreGhsas belongs here/)
  assert.match(run({ workspaceYaml: 'auditConfig:\n  ignoreGhsas: []\n  ignoreGhsas2: x\n' }).join('\n'), /auditConfig\.ignoreGhsas2/)
  assert.match(run({ workspaceYaml: "auditConfig: { ignoreCves: ['CVE-2026-0001'] }\n" }).join('\n'), /auditConfig as a block/)
  assert.match(run({ packageJson: JSON.stringify({ pnpm: { auditConfig: { ignoreCves: ['CVE-2026-0001'] } } }) }).join('\n'), /package\.json: pnpm\.auditConfig/)
  assert.deepEqual(run({ packageJson: JSON.stringify({ name: 'x', pnpm: { overrides: {} } }) }), [])
})

test('.trivyignore.yaml entries need paths, a statement and a date within 90 days', () => {
  const t = (fields) => `vulnerabilities:\n  # a group\n  - id: CVE-2026-0001\n${fields}`
  const paths = '    paths:\n      - "usr/local/bin/gosu"\n'
  assert.deepEqual(run({ trivyIgnore: t(`${paths}    statement: "gosu, never run"\n    expired_at: 2026-12-01\n`) }), [])
  assert.match(run({ trivyIgnore: t('    statement: "everywhere"\n    expired_at: 2026-12-01\n') }).join('\n'), /no paths/)
  assert.match(run({ trivyIgnore: t(`${paths}    expired_at: 2026-12-01\n`) }).join('\n'), /no statement/)
  assert.match(run({ trivyIgnore: t(`${paths}    statement: "why"\n`) }).join('\n'), /no expired_at/)
  assert.match(run({ trivyIgnore: t(`${paths}    statement: "why"\n    expired_at: 2027-06-01\n`) }).join('\n'), /more than 90 days out/)
  assert.match(run({ trivyIgnore: t(`${paths}    statement: "why"\n    expired_at: 2026-11-01\n`) }).join('\n'), /has passed/)
  assert.match(run({ trivyIgnore: t(`    purls:\n      - "pkg:npm/vite"\n    statement: "why"\n    expired_at: 2026-12-01\n`) }).join('\n'), /not part of an entry/)
})
