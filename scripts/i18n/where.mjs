// Where each catalog phrase is drawn (0.9.20), for the translators and the review sheets: its file and line, the
// function or component around it, and the line itself. Read from the code by TypeScript's own parser, as the
// extraction reads it: a t('…'), x.t('…'), tk('…') call's first argument (with its context, when it has one), and a
// <Trans>'s text. A phrase the parser can't place exactly (a <Trans> key i18next-cli built from the JSX) is looked for by
// its longest run of plain words.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pluralOf } from './shared.mjs'
import { isOrdinal } from './rules.mjs'

/** Where each namespace's phrases are written */
export const AREAS = { app: ['apps/client/src'], admin: ['apps/client/src'], shared: ['packages/shared/src', 'packages/interface/src'], server: ['apps/server/src'] }

const MARKS = /^(t|tk|i18n\.t|i18next\.t|req\.t|request\.t|reply\.request\.t|[A-Za-z_$][\w$]*\.t)$/

const codeFiles = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  if (d.isDirectory()) return d.name === 'node_modules' || d.name === 'dist' || d.name === 'test' ? [] : codeFiles(path.join(dir, d.name))
  return /\.(ts|tsx)$/.test(d.name) && !/\.d\.ts$|\.test\./.test(d.name) ? [path.join(dir, d.name)] : []
}) : [])

/** Every marked phrase, and every piece of text, in an area's files */
function readArea(root, dirs, ts) {
  const calls = new Map() // English → [{ context, file, line, fn, snippet }]
  const texts = [] // { text, file, line, fn, snippet }
  for (const file of dirs.flatMap((d) => codeFiles(path.join(root, d)))) {
    const src = readFileSync(file, 'utf8')
    const lines = src.split('\n')
    const rel = path.relative(root, file)
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const at = (node) => {
      const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
      // The line around the phrase: a little before it, more after
      const from = Math.max(0, character - 50)
      return { file: rel, line: line + 1, fn: enclosing(node, ts), snippet: `${from ? '…' : ''}${lines[line].slice(from, character + 110).trim()}` }
    }
    const visit = (node) => {
      if (ts.isCallExpression(node) && MARKS.test(node.expression.getText(sf)) && node.arguments.length) {
        const first = node.arguments[0]
        if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
          let context = null
          const options = node.arguments[1]
          if (options && ts.isObjectLiteralExpression(options)) {
            for (const p of options.properties) {
              if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'context' && (ts.isStringLiteral(p.initializer) || ts.isNoSubstitutionTemplateLiteral(p.initializer))) context = p.initializer.text
            }
          }
          const list = calls.get(first.text) ?? []
          list.push({ context, ...at(node) })
          calls.set(first.text, list)
        }
      } else if (ts.isJsxText(node) && /[A-Za-z]{2,}/.test(node.text)) texts.push({ text: node.text.replace(/\s+/g, ' ').trim(), ...at(node) })
      else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { if (/[A-Za-z]{3,}\s/.test(node.text)) texts.push({ text: node.text, ...at(node) }) }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return { calls, texts }
}

/** The name of the function, component or method a node is in */
function enclosing(node, ts) {
  for (let q = node.parent; q; q = q.parent) {
    if ((ts.isFunctionDeclaration(q) || ts.isMethodDeclaration(q) || ts.isClassDeclaration(q)) && q.name) return q.name.getText()
    if ((ts.isArrowFunction(q) || ts.isFunctionExpression(q)) && q.parent && ts.isVariableDeclaration(q.parent)) return q.parent.name.getText()
  }
  return null
}

/**
 * A phrase's English as the code writes it, and its context: a catalog key's base (no plural form) is its English,
 * or its English, `_` and a context ("Open_state"); which one is settled by what the code calls.
 */
export function splitGroup(group, calls) {
  const bare = isOrdinal(group) ? group.slice(0, -'_ordinal'.length) : group
  if (calls.has(bare)) return { text: bare, context: null }
  for (let i = bare.lastIndexOf('_'); i > 0; i = bare.lastIndexOf('_', i - 1)) {
    const context = bare.slice(i + 1), text = bare.slice(0, i)
    if (/^[A-Za-z0-9_]+$/.test(context) && calls.get(text)?.some((c) => c.context === context)) return { text, context }
  }
  return { text: bare, context: null }
}

/**
 * For each namespace, each phrase's (a key without its plural form) places: { ns: Map(group → { text, context,
 * places: [{ file, line, fn, snippet }] }) }, the first place the one to show.
 */
export function wherePhrases(root, english) {
  const ts = createRequire(import.meta.url)(path.join(root, 'node_modules/typescript'))
  const areas = new Map()
  const out = {}
  for (const [ns, catalog] of Object.entries(english)) {
    const dirs = AREAS[ns] ?? []
    const key = dirs.join(',')
    if (!areas.has(key)) areas.set(key, readArea(root, dirs, ts))
    const { calls, texts } = areas.get(key)
    const map = new Map()
    for (const k of Object.keys(catalog)) {
      const group = pluralOf(k)[0]
      if (map.has(group)) continue
      const { text, context } = splitGroup(group, calls)
      let places = calls.get(text)?.filter((c) => c.context === context) ?? []
      if (!places.length) places = calls.get(text) ?? []
      if (!places.length) {
        // A <Trans>'s key, or a phrase put together where it's written: its longest run of plain words
        const runs = text.split(/\{\{[^}]*\}\}|<[^>]*>|\$t\([^)]*\)/).map((r) => r.trim()).filter((r) => r.length >= 6).sort((a, b) => b.length - a.length)
        if (runs.length) places = texts.filter((t) => t.text.includes(runs[0])).slice(0, 3)
      }
      map.set(group, { text, context, places: places.map(({ file, line, fn, snippet }) => ({ file, line, fn, snippet })) })
    }
    out[ns] = map
  }
  return out
}
