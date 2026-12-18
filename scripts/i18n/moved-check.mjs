// The second reader's mechanical check of a move (0.9.20): a batch's files, before and after their phrases moved into
// the catalogs. Run it after `pnpm i18n` on the tree with the batch applied.
//   node scripts/i18n/moved-check.mjs [--base <commit>] [--notes <file>] [--tmp <dir>] <dir or file>...
// --base   the commit before the move (HEAD by default: run it with the batch uncommitted)
// --tmp    where the base commit's copy of the files goes for the run (default: node_modules/.cache/moved-check in the
//          repository, on disk: /tmp is memory on the machines this is built on)
// --notes  the patch's notes: the new English it wrote on purpose, one phrase a line (a sentence that was built from
//          pieces, now one message), each read by the second reader
// It checks:
//   (a) nothing a person reads is left outside t(), i18n.t(), req.t(), tk() and <Trans> in those files, but the names
//       that stay as they are (ALLOWED below)
//   (b) every phrase found there before the move is in the English catalog now (`${x}` read as {{x}}, a count's forms
//       as one, a piece of a sentence inside the longer message it became)
//   (c) the catalog's new English (keys and values the base commit's catalog hadn't got) is made only of what those
//       files said before (in their string literals and JSX text: never a comment's or a name's words), unless the
//       notes list it
// What's left for the reader's own judgment: the plurals, the sentences put together from pieces, the <Trans> trees.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { catalogsOf, pluralOf, root } from './shared.mjs'

const argv = process.argv.slice(2)
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const base = option('--base', 'HEAD')
const notesFile = option('--notes', null)
const tmpRoot = option('--tmp', path.join(root, 'node_modules/.cache/moved-check'))
mkdirSync(tmpRoot, { recursive: true })
const targets = argv.filter((a, i) => !a.startsWith('--') && !['--base', '--notes', '--tmp'].includes(argv[i - 1]))
if (!targets.length) { console.error('Name the batch’s directories or files.'); process.exit(2) }

// Names and words that stay as they are in every language
const ALLOWED = new Set(['Slandr', 'Candr', 'Candr Pay', 'Discord', 'Google', 'GitHub', 'Klipy', 'LiveKit', 'OpenID Connect', 'Stripe', 'WebRTC', 'SMTP', 'DNS', '@everyone', '@here', 'GIF'])

// A phrase that is only those names, numbers and punctuation ("· Slandr", "Slandr 0.9.20") reads the same everywhere too
const onlyNames = (text) => { let rest = text; for (const name of [...ALLOWED].sort((a, b) => b.length - a.length)) rest = rest.split(name).join(' '); return !/[A-Za-z]{2,}/.test(rest) }
const counter = path.join(root, 'scripts/i18n/count-phrases.cjs')
const list = (args) => {
  const run = spawnSync(process.execPath, [counter, 'moved', ...args, ...(args.includes('--kept') ? [] : ['--list'])], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (run.status !== 0) { console.error(run.stderr); process.exit(2) }
  return run.stdout.split('\n').filter(Boolean).map((line) => { const [where, kind, text] = line.split('\t'); return { where, kind, text } })
}

// The files as they were: a copy of the base commit's (never links into the repository)
const before = mkdtempSync(path.join(tmpRoot, 'moved-check-'))
try {
  const tar = execFileSync('git', ['-C', root, 'archive', base, '--', ...targets], { maxBuffer: 256 * 1024 * 1024 })
  execFileSync('tar', ['-x', '-C', before], { input: tar })
} catch (e) { console.error(`Couldn’t read ${targets.join(' ')} at ${base}: ${e.message}`); process.exit(2) }

const was = list(['--root', before, ...targets])
const now = list(targets)
/**
 * What a source says: its string literals (a template's text, its \${…} left out) and its JSX text, never its comments,
 * names or regular expressions; each with its line. Read by TypeScript's own parser (the counter's), so an apostrophe
 * in JSX text or a quote inside a regular expression is what it is.
 */
const ts = createRequire(import.meta.url)(path.join(root, 'node_modules/typescript'))
function literals(src, file = 'x.tsx') {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out = []
  const add = (text, node) => out.push({ text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line })
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node.text, node)
    else if (ts.isTemplateExpression(node)) add([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' '), node)
    else if (ts.isJsxText(node)) { if (/[A-Za-z]{2,}/.test(node.text)) add(node.text, node) }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

// Every word the batch's files said before (their string literals and JSX text, not only what the counter found), for
// (c); and what they keep in English on purpose now (the literals on i18n-english lines), for (b)
const sourcesUnder = (dir) => {
  const out = []
  const walk = (p) => {
    if (!existsSync(p)) return
    if (statSync(p).isDirectory()) { for (const f of readdirSync(p)) if (f !== 'node_modules' && f !== 'dist') walk(path.join(p, f)) }
    else if (/\.(tsx?|mts)$/.test(p)) out.push({ file: p, src: readFileSync(p, 'utf8') })
  }
  for (const t of targets) walk(path.join(dir, t))
  return out
}
const baseSource = sourcesUnder(before).flatMap(({ file, src }) => literals(src, file).map((l) => l.text)).join('\n').replace(/\s+/g, ' ')
const keptLines = sourcesUnder(root).flatMap(({ file, src }) => {
  const lines = src.split('\n')
  return literals(src, file).filter((l) => /i18n-english/.test(lines[l.line] ?? '')).map((l) => l.text)
}).join('\n')
rmSync(before, { recursive: true, force: true })

const english = catalogsOf('en')
const baseCatalog = {}
for (const ns of Object.keys(english)) {
  try { baseCatalog[ns] = JSON.parse(execFileSync('git', ['-C', root, 'show', `${base}:packages/shared/locales/en/${ns}.json`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) } catch { baseCatalog[ns] = {} }
}

const squash = (s) => s.replace(/\s+/g, ' ').trim()
const fromCode = (s) => squash(s.replace(/\$\{[^}]*\}/g, '\uE000'))
// What the batch keeps in English on purpose (count-phrases' i18n-english marks): said before, and still said as it was
const kept = new Set(list([...targets, '--kept']).map((p) => fromCode(p.text)))
const fromCatalog = (s) => squash(s.replace(/\{\{[^}]*\}\}/g, '\uE000'))
const plainText = (s) => fromCatalog(s).replace(/<\/?[A-Za-z0-9]+[^>]*>/g, ' ').replace(/\s+/g, ' ')
const keysNow = []
// (a key with a context, "Open_state", is its English and the context: the English is what's compared)
// (an ordinal count's forms, "{{count}}th in line_ordinal_two", are one phrase as a count's are: its English without "_ordinal")
// (a count with a context, "{{count}} files_spoken_one": "a file", is its English too: the _other form's value)
const englishOf = (catalog, plain, value) => {
  if (plain !== value && plain.startsWith(`${value}_`)) return value
  const other = catalog[`${plain}_other`]
  return typeof other === 'string' && plain !== other && plain.startsWith(`${other}_`) ? other : plain
}
for (const [ns, catalog] of Object.entries(english)) for (const [key, value] of Object.entries(catalog)) { const plain = pluralOf(key)[0].replace(/_ordinal$/, ''); keysNow.push({ ns, key, value: String(value), base: englishOf(catalog, plain, String(value)) }) }
const exact = new Set(keysNow.flatMap((k) => [fromCatalog(k.base), fromCatalog(k.value), fromCatalog(k.base.replace(/_[a-z]+$/, ''))]))
const texts = keysNow.map((k) => `${plainText(k.base)}\n${plainText(k.value)}`).join('\n')

const notes = new Set(notesFile ? readFileSync(notesFile, 'utf8').split('\n').map(squash).filter(Boolean) : [])
const problems = { a: [], b: [], c: [] }
const inside = []

// (a)
for (const p of now) if (!onlyNames(p.text)) problems.a.push(`${p.where}  ${p.kind}  ${p.text}`)
// (b)
for (const p of was) {
  const t = fromCode(p.text)
  if (onlyNames(p.text) || exact.has(t) || kept.has(t) || (!/\$\{/.test(p.text) && keptLines.includes(p.text))) continue
  // (each piece without the punctuation that joined it to the next: "· in a call" is "in a call")
  const pieces = t.split('\uE000').map((x) => squash(x).replace(/^[\s·,:;.()–-]+|[\s·,:;()–-]+$/g, '')).filter((x) => /[A-Za-z]{2,}/.test(x))
  if (pieces.length && pieces.every((x) => texts.includes(x))) { inside.push(`${p.where}  ${p.text}`); continue }
  if (notes.has(squash(p.text))) continue
  problems.b.push(`${p.where}  ${p.text}`)
}
// (c): against everything the files said before, so only words written new count (a sentence joined from pieces
// says its joins: ", forum, new posts" was never written whole, and goes in the notes)
const said = baseSource
for (const k of keysNow) {
  const had = baseCatalog[k.ns] ?? {}
  if (k.key in had) continue
  for (const text of new Set([k.base, k.value])) {
    if (notes.has(squash(text))) continue
    const segments = fromCatalog(text).split(/\uE000|<\/?[A-Za-z0-9]+[^>]*>/).map(squash).filter((x) => /[A-Za-z]{2,}/.test(x))
    const fresh = segments.filter((x) => !said.includes(x))
    if (fresh.length) problems.c.push(`${k.ns}: “${text}”  (new: ${fresh.map((f) => `“${f}”`).join(', ')})`)
  }
}

const say = (title, items) => { if (items.length) { console.log(`\n${title} (${items.length})`); for (const i of items) console.log(`  ${i}`) } }
say('(a) Left outside the catalogs', problems.a)
say('(b) Said before the move, not in the catalog now', problems.b)
say('(c) New English in the catalog, not in the notes', problems.c)
say('Pieces now inside a longer message (read these: sentences from pieces, <Trans>, plurals)', inside)
const failed = problems.a.length + problems.b.length + problems.c.length
console.log(`\n${was.length} phrases before, ${now.length} left outside after; ${failed ? `${failed} to look at` : 'nothing to look at'}.`)
process.exit(failed ? 1 : 0)
