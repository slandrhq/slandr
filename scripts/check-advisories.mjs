// The accepted advisories, each with a reason and a date it's read again (0.10.0 K6). CI's check job runs pnpm audit
// --prod (a moderate or worse advisory in a production dependency fails) and OSV-Scanner over pnpm-lock.yaml (any
// advisory, development ones too, fails), and the release's Trivy scan fails on a fixable High or Critical in an image.
// Each of the three takes an accepted one from its own file; this holds the rules all three files keep:
//   - osv-scanner.toml: every [[IgnoredVulns]] has an id, a reason and an ignoreUntil that isn't past and is at most
//     90 days out (OSV-Scanner reports an entry again once its date has passed, so an accepted one comes back to be
//     read); no [[PackageOverrides]] (a whole package ignored would never come back);
//   - pnpm-workspace.yaml's auditConfig.ignoreGhsas: every GHSA is in osv-scanner.toml, not past its date (pnpm's own
//     list has no dates: this is where they come from);
//   - .trivyignore.yaml: every entry has an id, the paths it's accepted at (never an id everywhere: the same CVE in
//     another binary or package still fails), a statement saying why, and an expired_at within the same 90 days.
//   pnpm check:advisories      (no network; the scanners themselves run in CI)
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_DAYS = 90
const DATE = /^\d{4}-\d{2}-\d{2}$/

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

function checkDate(where, value, today, problems) {
  if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) return problems.push(`${where}: "${value}" isn't a date (YYYY-MM-DD)`)
  const days = daysBetween(today, value)
  if (days < 0) problems.push(`${where}: its date ${value} has passed; read it again, then fix it, or give it a new reason and date`)
  else if (days > MAX_DAYS) problems.push(`${where}: its date ${value} is more than ${MAX_DAYS} days out (by ${today})`)
}

/** osv-scanner.toml's entries, read from the small part of TOML the file uses: [[IgnoredVulns]] tables of key = value. */
export function readOsvConfig(text) {
  const entries = [], problems = []
  let entry = null
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/^\s+|\s+$/g, '')
    const at = `osv-scanner.toml:${i + 1}`
    if (line === '' || line.startsWith('#')) return
    if (line === '[[IgnoredVulns]]') { entry = { line: i + 1 }; entries.push(entry); return }
    if (line.startsWith('[')) { problems.push(`${at}: only [[IgnoredVulns]] entries belong here (${line}): a package ignored whole never comes back to be read`); entry = null; return }
    const kv = /^([A-Za-z]+)\s*=\s*(.*?)\s*(#.*)?$/.exec(line)
    if (!kv || !entry) { problems.push(`${at}: not an entry's key = value`); return }
    let value = kv[2]
    const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(value)
    if (quoted) value = quoted[1].replace(/\\(.)/g, '$1')
    else if (kv[1] !== 'ignoreUntil') { problems.push(`${at}: ${kv[1]} should be a quoted string`); return }
    if (kv[1] in entry) problems.push(`${at}: ${kv[1]} twice in one entry`)
    entry[kv[1]] = value
  })
  return { entries, problems }
}

/** pnpm-workspace.yaml's auditConfig.ignoreGhsas: the `- GHSA-…` lines under it. */
export function readIgnoreGhsas(text) {
  const ids = []
  let inAudit = false, inList = false
  for (const raw of text.split('\n')) {
    if (/^\S/.test(raw) && !raw.startsWith('#')) { inAudit = /^auditConfig:\s*$/.test(raw); inList = false; continue }
    if (!inAudit) continue
    if (/^ {2}\S/.test(raw) && !/^\s*#/.test(raw)) { inList = /^ {2}ignoreGhsas:\s*$/.test(raw); continue }
    const item = inList && /^\s+-\s+(\S+)\s*(#.*)?$/.exec(raw)
    if (item) ids.push(item[1])
  }
  return ids
}

/**
 * What else pnpm-workspace.yaml (or package.json's "pnpm") could tell `pnpm audit` to let through: anything in
 * auditConfig but ignoreGhsas (ignoreCves, and whatever pnpm adds), and auditConfig in a form this doesn't read (one
 * line, flow style), would pass an advisory with no reason or date (0.10.0 K6 fix round 1).
 */
export function auditConfigProblems(workspaceYaml, packageJson = '') {
  const problems = []
  let inAudit = false
  workspaceYaml.split('\n').forEach((raw, i) => {
    const at = `pnpm-workspace.yaml:${i + 1}`
    if (/^\S/.test(raw) && !raw.startsWith('#')) {
      inAudit = /^auditConfig:/.test(raw)
      if (inAudit && !/^auditConfig:\s*(#.*)?$/.test(raw)) problems.push(`${at}: auditConfig as a block, its one key ignoreGhsas a list beneath it`)
      return
    }
    const key = inAudit && /^\s+([A-Za-z0-9_-]+)\s*:/.exec(raw)
    if (key && /^ {2}\S/.test(raw) && key[1] !== 'ignoreGhsas')
      problems.push(`${at}: auditConfig.${key[1]}: only ignoreGhsas belongs here, each id with its reason and date in osv-scanner.toml`)
  })
  let pkg = null
  try { pkg = packageJson ? JSON.parse(packageJson) : null } catch { problems.push('package.json: not JSON') }
  if (pkg?.pnpm?.auditConfig !== undefined) problems.push('package.json: pnpm.auditConfig: accepted advisories go in pnpm-workspace.yaml\'s ignoreGhsas, each in osv-scanner.toml')
  return problems
}

/** .trivyignore.yaml's entries, from the small part of YAML the file uses: lists of id, paths, statement, expired_at. */
export function readTrivyIgnore(text, problems = []) {
  const entries = []
  let entry = null, inPaths = false
  text.split('\n').forEach((raw, i) => {
    const at = `.trivyignore.yaml:${i + 1}`
    if (/^\s*(#.*)?$/.test(raw)) return
    if (/^(vulnerabilities|secrets):\s*$/.test(raw)) { entry = null; return }
    const unq = (v) => { const q = /^"((?:[^"\\]|\\.)*)"$/.exec(v); return q ? q[1].replace(/\\(.)/g, '$1') : v }
    let m
    if ((m = /^ {2}- id:\s*(\S+)\s*$/.exec(raw))) { entry = { line: i + 1, id: unq(m[1]), paths: [] }; entries.push(entry); inPaths = false; return }
    if (entry && (m = /^ {4}(paths|statement|expired_at):\s*(.*?)\s*$/.exec(raw))) {
      inPaths = m[1] === 'paths'
      if (inPaths) { if (m[2] !== '') problems.push(`${at}: paths is a list, one "- path" a line`) } else entry[m[1]] = unq(m[2])
      return
    }
    if (entry && inPaths && (m = /^ {6}- (.+?)\s*$/.exec(raw))) { entry.paths.push(unq(m[1])); return }
    problems.push(`${at}: not part of an entry (id, paths, statement, expired_at; purls and other kinds of ignore aren't used here)`)
  })
  return entries
}

export function check({ osvToml, workspaceYaml, trivyIgnore, packageJson = '', today }) {
  const { entries, problems } = readOsvConfig(osvToml)
  problems.push(...auditConfigProblems(workspaceYaml, packageJson))
  const live = new Set()
  const seen = new Set()
  for (const e of entries) {
    const at = `osv-scanner.toml:${e.line}${e.id ? ` (${e.id})` : ''}`
    if (!e.id) problems.push(`${at}: an entry with no id`)
    else if (seen.has(e.id)) problems.push(`${at}: named twice`)
    seen.add(e.id)
    if (!e.reason?.trim()) problems.push(`${at}: no reason: say why it's accepted, and what ends it`)
    if (e.ignoreUntil === undefined) problems.push(`${at}: no ignoreUntil: every accepted advisory has a date it's read again`)
    else {
      const before = problems.length
      checkDate(at, e.ignoreUntil, today, problems)
      if (problems.length === before && e.id && e.reason?.trim()) live.add(e.id)
    }
  }
  for (const id of readIgnoreGhsas(workspaceYaml)) {
    if (!seen.has(id)) problems.push(`pnpm-workspace.yaml: ignoreGhsas names ${id}, which osv-scanner.toml doesn't (its reason and date go there)`)
    else if (!live.has(id)) problems.push(`pnpm-workspace.yaml: ignoreGhsas names ${id}, whose osv-scanner.toml entry fails above`)
  }
  for (const e of readTrivyIgnore(trivyIgnore, problems)) {
    const at = `.trivyignore.yaml:${e.line}${e.id ? ` (${e.id})` : ''}`
    if (!e.id) problems.push(`${at}: an entry with no id`)
    if (!e.paths.length) problems.push(`${at}: no paths: name the file it's accepted at, so the same id elsewhere still fails`)
    if (!e.statement?.trim()) problems.push(`${at}: no statement: say why it's accepted, and what ends it`)
    if (e.expired_at === undefined) problems.push(`${at}: no expired_at: every accepted finding has a date it's read again`)
    else checkDate(at, e.expired_at, today, problems)
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const read = (f) => { try { return readFileSync(path.join(repo, f), 'utf8') } catch { return '' } }
  const today = new Date().toISOString().slice(0, 10)
  const problems = check({ osvToml: read('osv-scanner.toml'), workspaceYaml: read('pnpm-workspace.yaml'), trivyIgnore: read('.trivyignore.yaml'), packageJson: read('package.json'), today })
  if (problems.length) {
    for (const p of problems) console.error(p)
    console.error(`\n${problems.length} problem(s) with the accepted advisories (by ${today}, UTC). How to triage one: CONTRIBUTING.md, Checks and tests.`)
    process.exit(1)
  }
  const { entries } = readOsvConfig(read('osv-scanner.toml'))
  console.log(`Accepted advisories: ${entries.length} in osv-scanner.toml, ${readIgnoreGhsas(read('pnpm-workspace.yaml')).length} in pnpm's ignoreGhsas, ${readTrivyIgnore(read('.trivyignore.yaml')).length} in .trivyignore.yaml, each with a reason and a date at most ${MAX_DAYS} days out.`)
}
