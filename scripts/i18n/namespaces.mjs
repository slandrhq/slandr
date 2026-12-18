// check.mjs's rule 9 (0.9.20): every phrase is read from a namespace that has it. i18next-cli extracts a phrase into the
// namespace of the place it is written (a page that asks for `admin`, the shared package's `shared`, the server's
// `server`), but a call is read at run time through whatever its `t` is bound to; a phrase extracted into one namespace
// and read from another falls back to English in every other language, and no other check sees it (M7's Bans.tsx did).
// Kept apart so a test can read it (packages/shared/test/i18nCodeRules.test.mjs). From the second reader's nsread.mjs
// (M8b's read), with the server and the shared package added:
//   the app (apps/client/src)   a t from useTranslation('admin') reads admin, then app, then shared; from
//                               useTranslation() or i18n.t, app then shared (lib/i18n.ts's fallbackNS); a t passed as a
//                               parameter is followed to the calls in its file
//   the server (apps/server/src) request.t, req.t, tFor(…)/htmlFor(…) bound to a const t, a Translate parameter t, the
//                               askerT() wrapper: all read server, then shared (lib/i18n.ts's defaultNS and fallbackNS)
//   packages/shared, interface   a t parameter given by either side: only what both read, shared
// Only a literal key is checked: a computed one (t(WORDS.a), t(X[key]), storedWords' i18n.t(reason)) isn't, so a
// table of phrases must be read through the namespace its phrases are extracted into.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const SUFFIX = ['', '_zero', '_one', '_two', '_few', '_many', '_other', '_ordinal_zero', '_ordinal_one', '_ordinal_two', '_ordinal_few', '_ordinal_many', '_ordinal_other']
const CHAIN = { app: ['app', 'shared'], admin: ['admin', 'app', 'shared'], server: ['server', 'shared'], shared: ['shared'] }

/** Which side of Slandr a file is on, by where it lives (null: not one this check reads) */
export function sideOf(file, root) {
  const rel = path.relative(root, file).split(path.sep).join('/')
  if (rel.startsWith('apps/client/src/')) return 'app'
  if (rel.startsWith('apps/server/src/')) return 'server'
  if (rel.startsWith('packages/shared/src/') || rel.startsWith('packages/interface/src/')) return 'shared'
  return null
}

/**
 * The calls in these files whose phrase (with its context) isn't in a namespace their `t` reads at run time.
 * `catalogs` is { app: {…}, admin: {…}, shared: {…}, server: {…} } (English). Returns [{ where, ns, why, key, found }].
 */
export function namespaceProblems(root, files, catalogs) {
  const ts = createRequire(path.join(root, 'package.json'))('typescript')
  const inCat = (ns, key, plural) => { const c = catalogs[ns] ?? {}; return plural ? SUFFIX.some((s) => (key + s) in c) : key in c }
  const where = (key, plural) => Object.keys(catalogs).filter((ns) => inCat(ns, key, plural))
  const out = []
  for (const file of files) {
    const side = sideOf(file, root)
    if (!side) continue
    const text = readFileSync(file, 'utf8')
    if (!/\bt\(|\.t\(/.test(text)) continue
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

    // Scope without a type checker: from a use up to the nearest declaration of its name
    const declsIn = (scope, name) => {
      const found = []
      const visit = (n) => {
        if (n !== scope && ts.isFunctionLike(n)) { if (ts.isFunctionDeclaration(n) && n.name?.text === name) found.push(n); return }
        if (ts.isVariableDeclaration(n)) {
          if (ts.isIdentifier(n.name) && n.name.text === name) found.push(n)
          if (ts.isObjectBindingPattern(n.name)) for (const el of n.name.elements) if (ts.isIdentifier(el.name) && el.name.text === name) found.push(el)
        }
        if (n !== scope && ts.isBlock(n) && !ts.isFunctionLike(n.parent) && n.parent !== scope) return
        ts.forEachChild(n, visit)
      }
      if (ts.isFunctionLike(scope)) {
        for (const p of scope.parameters) {
          if (ts.isIdentifier(p.name) && p.name.text === name) found.push(p)
          if (ts.isObjectBindingPattern(p.name)) for (const el of p.name.elements) if (ts.isIdentifier(el.name) && el.name.text === name) found.push(el)
        }
        if (scope.body) ts.forEachChild(scope.body, visit)
      } else ts.forEachChild(scope, visit)
      return found
    }
    const resolve = (id) => {
      for (let n = id.parent; n; n = n.parent) {
        if (ts.isFunctionLike(n) || ts.isSourceFile(n) || (ts.isBlock(n) && !ts.isFunctionLike(n.parent))) {
          const d = declsIn(n, id.text)
          if (d.length) return d[0]
        }
      }
      return null
    }
    const nsArg = (call) => {
      const a = call.arguments[0]
      if (!a) return 'app'
      if (ts.isStringLiteral(a)) return a.text
      if (ts.isArrayLiteralExpression(a) && a.elements[0] && ts.isStringLiteral(a.elements[0])) return a.elements[0].text
      return '?'
    }
    // the app's: the namespace a `t` declaration reads
    const nsOfDecl = (d, depth = 0) => {
      if (!d) return { ns: '?', why: 'undeclared' }
      if (ts.isBindingElement(d)) {
        const decl = d.parent.parent
        if (ts.isVariableDeclaration(decl) && decl.initializer && ts.isCallExpression(decl.initializer)) {
          const c = decl.initializer
          if (ts.isIdentifier(c.expression) && c.expression.text === 'useTranslation') return { ns: nsArg(c), why: 'useTranslation' }
        }
        if (ts.isParameter(decl)) return paramNs(decl, d.name.text, depth, true)
        return { ns: '?', why: `binding ${decl.getText(sf).slice(0, 60)}` }
      }
      if (ts.isVariableDeclaration(d)) {
        const init = d.initializer
        if (!init) return { ns: '?', why: 'no initializer' }
        const s = init.getText(sf)
        if (/^i18n(ext)?\.t\.bind\(i18n(ext)?\)$/.test(s)) return { ns: 'app', why: 'i18n.t.bind' }
        const m = s.match(/^i18n\.getFixedT\([^,]+,\s*'(\w+)'\s*\)$/)
        if (m) return { ns: m[1], why: 'getFixedT' }
        if (ts.isPropertyAccessExpression(init) && init.name.text === 't' && ts.isCallExpression(init.expression)
          && ts.isIdentifier(init.expression.expression) && init.expression.expression.text === 'useTranslation') return { ns: nsArg(init.expression), why: 'useTranslation().t' }
        if (ts.isIdentifier(init)) return nsOfDecl(resolve(init), depth + 1)
        return { ns: '?', why: `bound to ${s.slice(0, 60)}` }
      }
      if (ts.isParameter(d)) return paramNs(d, d.name.text, depth, false)
      return { ns: '?', why: ts.SyntaxKind[d.kind] }
    }
    // a parameter: the calls to its function in this file
    const paramNs = (p, name, depth, destructured) => {
      const fn = p.parent
      const idx = fn.parameters.indexOf(p)
      let fname = null
      if (ts.isFunctionDeclaration(fn) && fn.name) fname = fn.name.text
      else if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) fname = fn.parent.name.text
      if (!fname || depth > 4) return { ns: '?', why: `a parameter of ${fname ?? 'a function with no name'}` }
      const nss = new Set()
      const visit = (n) => {
        if ((destructured && ts.isJsxSelfClosingElement(n)) || ts.isJsxOpeningElement(n)) {
          if (n.tagName.getText(sf) === fname) for (const at of n.attributes.properties) {
            if (ts.isJsxAttribute(at) && at.name.getText(sf) === name && at.initializer && ts.isJsxExpression(at.initializer) && at.initializer.expression) {
              const e = at.initializer.expression
              nss.add(ts.isIdentifier(e) ? nsOfDecl(resolve(e), depth + 1).ns : '?')
            }
          }
        }
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === fname && !destructured) {
          const a = n.arguments[idx]
          if (a && ts.isIdentifier(a)) nss.add(nsOfDecl(resolve(a), depth + 1).ns)
          else if (a) nss.add('?')
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
      if (!nss.size) return { ns: '?', why: `a parameter of ${fname}, never called here` }
      return { ns: [...nss].join('|'), why: `a parameter of ${fname}` }
    }
    const optionsOf = (call) => {
      const o = call.arguments[1]
      const r = { context: null, plural: false, ns: null }
      if (o && !ts.isObjectLiteralExpression(o)) r.plural = true // options in a variable: may carry a count
      if (o && ts.isObjectLiteralExpression(o)) for (const pr of o.properties) {
        const nm = pr.name?.getText(sf)
        if (nm === 'count' || (ts.isShorthandPropertyAssignment(pr) && pr.name.text === 'count') || ts.isSpreadAssignment(pr)) r.plural = true
        if (nm === 'context' && ts.isPropertyAssignment(pr) && ts.isStringLiteral(pr.initializer)) r.context = pr.initializer.text
        if (nm === 'ns' && ts.isPropertyAssignment(pr) && ts.isStringLiteral(pr.initializer)) r.ns = pr.initializer.text
      }
      return r
    }
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const e = n.expression
        let read = null
        const isT = ts.isIdentifier(e) && e.text === 't'
        const isDotT = ts.isPropertyAccessExpression(e) && e.name.text === 't'
        // the server and the shared package: whatever the t, the side's own chain
        if ((isT || isDotT) && side !== 'app') read = { ns: side, why: side === 'server' ? 'the server’s words' : 'the shared package’s words' }
        else if (isT) read = nsOfDecl(resolve(e))
        else if (isDotT) read = { ns: 'app', why: `${e.expression.getText(sf)}.t` }
        const a = n.arguments[0]
        if (read && a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) {
          const o = optionsOf(n)
          if (o.ns) read = { ns: o.ns, why: `${read.why}, { ns }` }
          const key = a.text + (o.context ? `_${o.context}` : '')
          for (const ns of read.ns.split('|')) {
            const chain = CHAIN[ns]
            if (!chain) { out.push({ where: `${path.relative(root, file)}:${lineOf(n)}`, ns, why: read.why, key: a.text, found: where(key, o.plural) }); continue }
            if (!chain.some((c) => inCat(c, key, o.plural))) out.push({ where: `${path.relative(root, file)}:${lineOf(n)}`, ns, why: read.why, key: key, found: where(key, o.plural) })
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return out
}
