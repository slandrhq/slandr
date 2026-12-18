// Every permission bit is tested both ways (0.10.0, K2 A7): for each server bit (Permissions) and instance bit
// (InstancePermissions) of the Interface Definitions, some API suite asks as someone holding it and is answered (granted),
// and asks as someone without it and is refused (refused). A suite says so with a marker directly above the check:
//
//   // bit: server MANAGE_ROLES granted
//   check('a Ministrator renames the Moderator role', 200, …)
//
// (`server` or `instance`, since MANAGE_ROLES is both; several markers may stand above one check, and a note may follow
// the side after a space.) The access matrix's BIT_CASES (apps/server/test/integration/access-matrix.expect.mjs, 0.10.0
// K3: a bit, a side, a route and who asks it, each asserted by the matrix) count the same way. Fails on a bit with a side
// neither covers, a marker naming no bit, a marker with no check( within two lines below it, and a BIT_CASES entry naming
// no bit or a route test/routes.json doesn't have. Only suites git tracks count (the browser suites aren't in git, so a
// local file never passes what CI fails). Candr's reserved instance bits (24–30) aren't Slandr's: they aren't in
// InstancePermissions.
// What a marker gate can't see: a check that asks the wrong side (a "refused" marker over a check expecting success),
// one that never runs (inside a block nothing reaches, a suite that skips itself), or one that proves the bit only by
// the way. The markers say where a reader looks; the reader judges them.
//   pnpm check:bits      (after pnpm --filter shared build, which builds @slandr/interface)
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const started = performance.now()
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { Permissions, InstancePermissions } = await import(path.join(repo, 'packages/interface/dist/index.js'))
const BITS = { server: Object.keys(Permissions), instance: Object.keys(InstancePermissions) }
const SIDES = ['granted', 'refused']

const MARKER = /^\s*\/\/\s*bit:(.*)$/
const SHAPE = /^\s+(server|instance)\s+([A-Z][A-Z0-9_]*)\s+(granted|refused)(\s.*)?$/
const CALL = /^\s*(await\s+)?check\(/

/** The markers in one suite's text: those that cover, and what's wrong with the rest. */
function markersIn(file, text) {
  const lines = text.split('\n')
  const found = [], problems = []
  lines.forEach((line, i) => {
    const m = MARKER.exec(line)
    if (!m) return
    const where = `${file}:${i + 1}`
    const shape = SHAPE.exec(m[1])
    if (!shape) return problems.push(`${where}: not a marker ("// bit: server|instance NAME granted|refused"): ${line.trim()}`)
    const [, kind, name, side] = shape
    if (!BITS[kind].includes(name)) return problems.push(`${where}: ${kind} ${name} is no ${kind} permission`)
    // The check it marks: within two lines below, past any other markers over the same check
    let j = i + 1
    while (j < lines.length && MARKER.test(lines[j])) j++
    // (a real call that starts its line: not a commented-out one, nor `check(` inside a string or another call)
    if (!lines.slice(j, j + 2).some((l) => CALL.test(l))) {
      return problems.push(`${where}: ${kind} ${name} ${side} marks no check( (it goes directly above one)`)
    }
    found.push({ kind, name, side, where })
  })
  return { found, problems }
}

const tracked = execFileSync('git', ['ls-files', 'apps/server/test/integration/*.test.mjs'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean)
const covered = new Map(), problems = []
for (const file of tracked) {
  const { found, problems: wrong } = markersIn(file, readFileSync(path.join(repo, file), 'utf8'))
  problems.push(...wrong)
  for (const f of found) covered.set(`${f.kind} ${f.name} ${f.side}`, [...(covered.get(`${f.kind} ${f.name} ${f.side}`) ?? []), f.where])
}
// The access matrix's bit cases (a data file, imported: nothing in it runs against a server here)
const MATRIX = 'apps/server/test/integration/access-matrix.expect.mjs'
const { BIT_CASES } = await import(path.join(repo, MATRIX))
const routeKeys = new Set(JSON.parse(readFileSync(path.join(repo, 'apps/server/test/routes.json'), 'utf8')).routes.map((r) => `${r.method} ${r.path}`))
let fromMatrix = 0
for (const [i, [kind, name, side, route, who]] of BIT_CASES.entries()) {
  const where = `${MATRIX} BIT_CASES[${i}] (${route} as ${who})`
  if (!BITS[kind]?.includes(name) || !SIDES.includes(side)) { problems.push(`${where}: ${kind} ${name} ${side} is no bit and side`); continue }
  if (!routeKeys.has(route)) { problems.push(`${where}: ${route} is not in apps/server/test/routes.json`); continue }
  const key = `${kind} ${name} ${side}`
  covered.set(key, [...(covered.get(key) ?? []), where])
  fromMatrix++
}
const missing = []
for (const kind of ['server', 'instance']) for (const name of BITS[kind]) for (const side of SIDES) if (!covered.has(`${kind} ${name} ${side}`)) missing.push(`${kind} ${name} ${side}`)
const total = (BITS.server.length + BITS.instance.length) * 2
for (const p of problems) console.log(`FAIL  ${p}`)
for (const m of missing) console.log(`FAIL  ${m}: no suite checks it (mark a check "// bit: ${m}", or add a BIT_CASES entry the access matrix asks)`)
const ms = (performance.now() - started).toFixed(0)
console.log(`${BITS.server.length} server and ${BITS.instance.length} instance bits, ${total} sides: ${total - missing.length} covered (by markers in ${tracked.length} suites and ${fromMatrix} of the access matrix's bit cases), ${missing.length} missing; ${problems.length} problem(s) (${ms} ms)`)
process.exit(missing.length || problems.length ? 1 : 0)
