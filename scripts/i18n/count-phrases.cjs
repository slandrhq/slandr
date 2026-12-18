/* eslint-disable @typescript-eslint/no-require-imports, no-useless-escape -- a CommonJS script, its patterns as the planner wrote and measured them */
// The phrases left outside the catalogs (0.9.20): every string a person reads that isn't wrapped in t(), i18n.t(),
// req.t(), tk() or <Trans>, found by TypeScript's own parser (the planner's counter, 2026-10-27). JSX text, human
// attributes (aria-label, title, placeholder, alt), label:/description:-style properties, toasts and errors, zod
// messages; not class names, ids, addresses, SQL or logs. A heuristic: read its numbers as ±5%.
//   node scripts/i18n/count-phrases.cjs <label> <dir or file>...           a summary as JSON
//   node scripts/i18n/count-phrases.cjs <label> <dir or file>... --list    each phrase: file:line, kind, text, place, words
//   --root <dir>   read the files under another tree (a copy of the repository at an older commit), paths relative to it
//   --kept         list only what a file keeps in English on purpose: a phrase on a line marked `i18n-english` (in a
//                  comment on that line, or on a line of its own just above it), the words a report sends for whoever
//                  reads it, a log's (they're left out of everything else)
// moved-check.mjs runs it before and after a batch's move.
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
const rootAt = argv.indexOf('--root')
const root = rootAt >= 0 ? path.resolve(argv[rootAt + 1]) : path.resolve(__dirname, '../..')
const ts = require(path.resolve(__dirname, '../../node_modules/typescript'))
const plain = argv.filter((a, i) => !a.startsWith('--') && !(rootAt >= 0 && i === rootAt + 1))
const label = plain[0]
const targets = plain.slice(1)
const LIST = argv.includes('--list')
const KEPT = argv.includes('--kept')
// What marks a phrase for the catalogs: its first argument is the English, already in them
const MARKS = /^(t|tk|i18n\.t|i18next\.t|req\.t|request\.t|reply\.request\.t|[A-Za-z_$][\w$]*\.t|tFor\([^)]*\))$/
// Inside a marked call's arguments (a count's defaultValue_one, a context): part of that phrase, already in the catalog
const insideMarked = (node) => { for (let q = node.parent; q && !ts.isFunctionLike(q) && !ts.isSourceFile(q); q = q.parent) { if (ts.isCallExpression(q)) return MARKS.test(q.expression.getText()) } return false }
const insideTrans = (node) => { for (let q = node.parent; q; q = q.parent) { if (ts.isJsxElement(q) && /^Trans$/.test(q.openingElement.tagName.getText())) return true } return false }

const HUMAN_ATTR = /^(title|aria-label|aria-description|aria-valuetext|placeholder|alt|label|description|hint|heading|text|message|confirmLabel|cancelLabel|subtitle|caption|empty|emptyText|note|tooltip|tip|summary|body|action|actionLabel|prompt|question|warning|detail|lead|name)$/i
const SKIP_ATTR = /^(className|class|style|href|to|id|key|type|role|src|srcSet|htmlFor|name|value|data-.*|ref|target|rel|method|autoComplete|inputMode|pattern|accept|form|d|viewBox|fill|stroke.*|xmlns|sizes|loading|decoding|lang|dir|tabIndex|variant|size|tone|kind|icon|glyph|testid|path|anchor|as|mode|aria-keyshortcuts)$/
const HUMAN_PROP = /^(label|title|description|hint|heading|text|message|placeholder|summary|body|subtitle|caption|empty|note|tip|tooltip|prompt|question|warning|detail|lead|error|confirm|confirmLabel|cancel|action|actionLabel|aria|ariaLabel|alt|short|long|words|say|shortLabel|longLabel|help|explain|why|reason|blurb|intro|line|sentence|plural|singular|one|other|none|button|cta)$/i
const SKIP_CALL = /^(console\.|require$|import$|fetch$|api\.|apiFetch|socket\.(emit|on|off)|new URL|URL|querySelector|getElementById|classList|setAttribute|addEventListener|removeEventListener|localStorage|sessionStorage|matchMedia|createElement|log\.|logger\.|req\.log|app\.log|fastify\.log|db\.|sql|eq$|and$|or$|ilike|startsWith|endsWith|includes|split|replace|test|match|join|has|get$|set$|delete$|emit|on$|off$|navigate|postMessage|Symbol|RegExp|dispatch|cn$|clsx|twMerge)/

const files = []
function walk(p) {
  if (!fs.existsSync(p)) return
  const st = fs.statSync(p)
  if (st.isDirectory()) { for (const f of fs.readdirSync(p)) { if (f === 'node_modules' || f === 'dist' || f === 'test') continue; walk(path.join(p, f)) } }
  else if (/\.(tsx?|mts)$/.test(p) && !/\.d\.ts$/.test(p) && !/\.test\./.test(p)) files.push(p)
}
for (const t of targets) walk(path.resolve(root, t))

const proseish = (s) => {
  const t = s.trim()
  if (!/[A-Za-z]{2,}/.test(t)) return false
  if (/^(https?:|\/|\.\/|#|@|[a-z]+:\/\/)/.test(t)) return false
  if (/^[a-z0-9_.\-]+$/i.test(t) && !/^[A-Z][a-z]+$/.test(t)) return false // identifiers, keys
  if (/^[a-z][a-zA-Z0-9]*$/.test(t)) return false // camelCase ids
  if (/^[A-Z0-9_]+$/.test(t)) return false // CONSTANTS
  const words = t.split(/\s+/)
  // tailwind / css class strings
  if (words.every((w) => /^[!a-z0-9\-:\[\]\/\.#%_()&>@*,'=+~]+$/.test(w)) && words.some((w) => /[-:\[]/.test(w))) return false
  if (/^(SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER)\b/.test(t)) return false
  if (/[{};]\s*$/.test(t) && /[:{]/.test(t) && !/[.!?]$/.test(t)) return false // css/code
  if (/^[a-z-]+\s*:\s*[^ ]+;?$/.test(t)) return false // css decl
  if (/^(M|m)[\d.\s,-]+/.test(t)) return false // svg path
  if (/^[a-z]+(\.[a-z]+)+$/i.test(t)) return false
  return true
}
const strongProse = (s) => { const t = s.trim(); return proseish(t) && (/\s/.test(t) && /^[A-Z“"‘']/.test(t) || /[.!?…:]$/.test(t) && /\s/.test(t) || /^[A-Z][a-z]+(\s[a-z]+)+/.test(t) || /\s[a-z]+\s/.test(t) && /[A-Z]/.test(t[0])) }
const words = (s) => (s.replace(/\$\{[^}]*\}/g, ' ').match(/[A-Za-z’'][A-Za-z’'-]*/g) || []).length

const out = { label, files: 0, filesWithPhrases: 0, jsxText: 0, jsxAttr: 0, prop: 0, call: 0, other: 0, phrases: 0, words: 0, plurals: 0, interpolated: 0, perFile: {} }
const list = []
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  let n = 0
  // Lines that keep their English on purpose (i18n-english), and the line under such a comment on its own
  const keptLines = new Set()
  src.split('\n').forEach((line, i) => { if (/i18n-english/.test(line)) { keptLines.add(i + 1); if (/^\s*(\/\/|\/?\*)/.test(line)) keptLines.add(i + 2) } })
  const add = (kind, text, node, interp) => {
    if (insideMarked(node)) return
    const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1
    if (keptLines.has(line) !== KEPT) return
    out[kind]++; out.phrases++; n++; out.words += words(text)
    if (interp) out.interpolated++
    if (/\b(=== ?1|!== ?1|> ?1)\s*\?/.test(node.parent?.getText?.() ?? '') ) out.plurals++
    if (LIST || KEPT) { let q = node.parent; while (q && !ts.isJsxElement(q) && !ts.isSourceFile(q)) q = q.parent; const pk = kind === 'jsxText' && q && ts.isJsxElement(q) ? q.getStart() : node.getStart() + ':' + kind; list.push(`${path.relative(root, f)}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}\t${kind}\t${text.trim().replace(/\s+/g, ' ').slice(0, 140)}\t${pk}\t${words(text)}`) }
  }
  const textOf = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text, false]
    if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map((s) => '${x}' + s.literal.text).join(''), true]
    return [null, false]
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
    if (ts.isJsxElement(node) && /^Trans$/.test(node.openingElement.tagName.getText())) return
    if (ts.isJsxText(node)) { if (insideTrans(node)) return; const t = node.text.trim(); if (/[A-Za-z]{2,}/.test(t) || /^[A-Za-z]$/.test(t) && false) add('jsxText', t, node, false); return }
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText()
      if (SKIP_ATTR.test(name) && !HUMAN_ATTR.test(name) || name === 'name') { /* skip strings in it */ if (name === 'className' || name === 'style') return }
      const init = node.initializer
      if (init && ts.isStringLiteral(init)) { if ((HUMAN_ATTR.test(name) && proseish(init.text)) || (!SKIP_ATTR.test(name) && strongProse(init.text))) add('jsxAttr', init.text, init, false); return }
    }
    const [text, interp] = textOf(node)
    if (text !== null) {
      // where is it?
      let p = node.parent
      while (p && (ts.isParenthesizedExpression(p) || ts.isConditionalExpression(p) || ts.isBinaryExpression(p) && /\|\||\?\?|&&/.test(p.operatorToken.getText()) || ts.isAsExpression(p))) p = p.parent
      if (p && ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent)) {
        const name = p.parent.name.getText()
        if (name === 'className' || name === 'style' || (SKIP_ATTR.test(name) && !HUMAN_ATTR.test(name))) return
        if ((HUMAN_ATTR.test(name) && proseish(text)) || strongProse(text)) add('jsxAttr', text, node, interp)
        return
      }
      if (p && ts.isJsxExpression(p)) { if (proseish(text) && (/\s/.test(text.trim()) || /^[A-Z]/.test(text.trim()))) add('jsxText', text, node, interp); return }
      if (p && ts.isPropertyAssignment(p) && p.initializer === (node.parent === p ? node : p.initializer)) {
        const key = p.name.getText().replace(/['"]/g, '')
        if (/^(className|class|style|id|key|type|path|href|to|icon|glyph|tone|kind|variant|event|route|url|method|accept|code|slug|anchor)$/i.test(key)) return
        if ((HUMAN_PROP.test(key) && proseish(text)) || strongProse(text)) add('prop', text, node, interp)
        return
      }
      if (p && ts.isCallExpression(p)) {
        const callee = p.expression.getText()
        // Marked: the English is the catalog's key (and a ternary's two phrases inside t() are both marked)
        if (MARKS.test(callee)) return
        if (SKIP_CALL.test(callee) || /^(z\.|\.regex|\.startsWith)/.test(callee)) {
          // zod messages: .max(n, 'msg') / .min / .regex(x, 'msg') count
          if (/\.(max|min|regex|refine|length|email|url|nonempty|superRefine)$/.test(callee) && proseish(text)) { add('call', text, node, interp) }
          return
        }
        if (strongProse(text) || (proseish(text) && /^(toast|notify|say|tell|setError|setMessage|setStatus|setNote|confirm|alert|announce|t|setHint|setProblem|fail|refuse|bad|showError|setWarning|setSaved|setDone|ApiError|Error|problem|speak|reply\.send)/.test(callee))) add('call', text, node, interp)
        return
      }
      if (p && ts.isNewExpression(p)) { if (strongProse(text)) add('call', text, node, interp); return }
      if (p && (ts.isBinaryExpression(p) && /^(===|!==|==|!=)$/.test(p.operatorToken.getText()))) return
      if (p && (ts.isCaseClause(p) || ts.isElementAccessExpression(p) || ts.isTypeNode?.(p) || ts.isLiteralTypeNode(p))) return
      if (strongProse(text)) add('other', text, node, interp)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  out.files++
  if (n) { out.filesWithPhrases++; out.perFile[path.relative(root, f)] = n }
}
if (LIST || KEPT) { console.log(list.join('\n')); process.exit(0) }
const top = Object.entries(out.perFile).sort((a, b) => b[1] - a[1])
out.top = top.slice(0, 25)
out.buckets = { '1-10': top.filter(([, n]) => n <= 10).length, '11-30': top.filter(([, n]) => n > 10 && n <= 30).length, '31-80': top.filter(([, n]) => n > 30 && n <= 80).length, '81+': top.filter(([, n]) => n > 80).length }
delete out.perFile
console.log(JSON.stringify(out, null, 1))
