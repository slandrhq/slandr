#!/usr/bin/env node
// The Public Interface's manifest (0.9.21): interface/manifest.json, generated from the code, never edited by hand. It
// lists what Slandr designates for programs that extend it, each with the release it has been part of the interface
// since and the date that release was designated (from CHANGELOG.md's headings; null until the release is cut):
//   entryPoints  every export of @slandr/plugin/server, /client, /tailwind and @slandr/interface, with its signature
//   operations   the members of the Plugin API's PluginContext (PluginContext.counts.senders…)
//   events       the plugin bus's (PluginEvents), the socket's (PublicEvents) and outgoing webhooks' (WebhookEvents)
//   routes       PUBLIC_ROUTES in @slandr/interface: the REST routes of the public API
//   schemas      the theme file's format and the webhook payload's version
// Each export carries a TSDoc `@since x.y.z` tag (an operation or event may take its type's), and one without fails.
//
//   node scripts/interface/manifest.mjs            write interface/manifest.json
//   node scripts/interface/manifest.mjs --check    fail when the committed manifest isn't what the code says (CI)
//   node scripts/interface/manifest.mjs --against [file]
//        compare with a released manifest (the newest in interface/manifests/ when no file is named; none yet: says so,
//        passes). An addition is allowed when it says `@since` the coming release: a new export, or a new member of an
//        exported type or value (a field, a permission bit, an event, a theme token: each its own tag); on the Plugin
//        API's side it also needs the minor version raised. A zod object's keys (a theme schema's fields) are members
//        too, each with its own tag, and a new one must be optional (`.optional()` or a `.default()`), since a file
//        written before it doesn't have it. A removal or a changed signature (a member's, or a module helper's it uses)
//        must have been `@deprecated` in that release, or (on the Plugin API's side) come with a new major. A helper is
//        read as what it is, not by its name: renaming one changes nothing. THEME_FORMAT and WEBHOOK_PAYLOAD_VERSION
//        only rise, as does the Plugin API's version. A function is compared as declared, not as the types it names
//        expand, so a parameter added to one, optional or not, is a changed signature; a socket event by its name.
//        One narrow exception (0.10.0): in a release whose THEME_FORMAT rose, ThemeFileSchema's `slandrTheme` member may
//        take more formats (every one the released schema took, THEME_FORMAT read as the released number, and only
//        new ones besides), and its frame may gain refinements (a `.refine` or `.superRefine` holding a new feature to
//        its format; no other new link): each of the released frame's links is still there word for word and in its
//        order, but for its unknown-keys mode (.strict()), which may only loosen. Every other member keeps every rule above. What no rule on the text can
//        see is a new refinement that tightens a field already there (`.refine((t) => t.name.length <= 8)`): the
//        unit suites that load a file of every older format (packages/shared/test/themeFormat6.test.mjs, with
//        themeLook, themeSheets and themeContrast's packs) are what stops that. (CI)
//   node scripts/interface/manifest.mjs --archive  also write interface/manifests/<version>.json (cutting a release)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
const args = process.argv.slice(2)
const OUT = path.join(ROOT, 'interface/manifest.json')
const ARCHIVE = path.join(ROOT, 'interface/manifests')
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8')
const fail = (lines) => { for (const l of [].concat(lines)) console.error(l); process.exit(1) }

// ---------------------------------------------------------------- versions and dates

const semver = (v) => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null)
const cmp = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
/** Each release's date, from CHANGELOG.md's `## [x.y.z] - yyyy-mm-dd` headings. */
const released = Object.fromEntries([...read('CHANGELOG.md').matchAll(/^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})/gm)].map((m) => [m[1], m[2]]))
const SLANDR = JSON.parse(read('package.json')).version
const INTERFACE = JSON.parse(read('packages/interface/package.json')).version
const PLUGIN_PACKAGE = JSON.parse(read('packages/plugin/package.json')).version

// ---------------------------------------------------------------- reading the code

const ENTRIES = {
  '@slandr/plugin/server': 'packages/plugin/src/server.ts',
  '@slandr/plugin/client': 'packages/plugin/src/client.ts',
  '@slandr/plugin/tailwind': 'packages/plugin/tailwind.d.ts',
  '@slandr/interface': 'packages/interface/src/index.ts',
}
const LICENSES = { '@slandr/plugin': JSON.parse(read('packages/plugin/package.json')).license, '@slandr/interface': JSON.parse(read('packages/interface/package.json')).license }
const program = ts.createProgram(Object.values(ENTRIES).map((f) => path.join(ROOT, f)), {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX, strict: true, skipLibCheck: true, noEmit: true,
  // @slandr/interface as its source, wherever it's imported from
  baseUrl: ROOT, paths: { '@slandr/interface': ['packages/interface/src/index.ts'] },
})
const checker = program.getTypeChecker()
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
const flat = (text) => text.replace(/\s+/g, ' ').trim()
const isExported = (node) => (node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)

/**
 * A module-level helper of `sf` (declared there, not exported, not an import) that `symbol` names: a schema's `percent`,
 * a type an exported one uses.
 */
function helperOf(symbol, sf) {
  const decl = symbol?.declarations?.[0]
  if (!decl || decl.getSourceFile() !== sf || ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl) || ts.isParameter(decl)) return null
  const top = ts.isVariableDeclaration(decl) ? decl.parent?.parent : decl
  if (top?.parent !== sf || isExported(top)) return null
  return decl
}
/** A helper as what it is, without its name: a const's value (and type), a function's or a type's text */
function helperText(decl, stack) {
  if (ts.isVariableDeclaration(decl)) return `${decl.type ? `${print(decl.type, stack)}${decl.initializer ? ' = ' : ''}` : ''}${decl.initializer ? print(decl.initializer, stack) : ''}`
  if (ts.isTypeAliasDeclaration(decl)) return `${decl.typeParameters?.length ? `<${decl.typeParameters.map((t) => print(t, stack)).join(', ')}> ` : ''}${print(decl.type, stack)}`
  return print(decl, stack).replace(/^(declare )?(function|interface|class|enum|const enum)\s+[\w$]+/, '$2')
}
/**
 * A node printed, comments left out, with each module helper it uses written in its place as what it is (⟨…⟩),
 * followed through helpers that use others: so narrowing a helper changes everything that uses it, and renaming one
 * changes nothing. `swap` replaces given nodes with given text (a zod object's keys, read as members instead).
 */
function print(node, stack = [], swap = null) {
  const sf = node.getSourceFile()
  const inline = (decl) => ts.factory.createIdentifier(stack.includes(decl) ? '⟨…⟩' : `⟨${helperText(decl, [...stack, decl])}⟩`)
  const visit = (n) => {
    if (swap?.has(n)) return ts.factory.createIdentifier(swap.get(n))
    if (ts.isShorthandPropertyAssignment(n)) {
      const decl = helperOf(checker.getShorthandAssignmentValueSymbol(n), sf)
      if (decl) return ts.factory.createPropertyAssignment(n.name.text, inline(decl))
    }
    if (ts.isIdentifier(n)) {
      const decl = helperOf(checker.getSymbolAtLocation(n), sf)
      if (decl && decl !== node) return inline(decl)
      return n
    }
    return ts.visitEachChild(n, visit, ts.nullTransformationContext)
  }
  return flat(printer.printNode(ts.EmitHint.Unspecified, visit(node), sf))
}
const where = (node) => { const sf = node.getSourceFile(); const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf)); return `${path.relative(ROOT, sf.fileName)}:${line + 1}` }
const tag = (node, name) => {
  if (!node) return null
  const found = ts.getJSDocTags(node).find((t) => t.tagName.text === name)
  if (!found) return null
  const text = typeof found.comment === 'string' ? found.comment : ts.getTextOfJSDocComment(found.comment) ?? ''
  return flat(text) || true
}
const untagged = []
/** An entry's since (its own tag, else the first of `fallbacks` that has one), and its deprecation if any. */
function dated(label, node, ...fallbacks) {
  const since = [node, ...fallbacks].map((n) => tag(n, 'since')).find((v) => typeof v === 'string') ?? null
  if (!since || !semver(since)) untagged.push(`${label} (${node ? where(node) : '?'}): no @since x.y.z`)
  const deprecated = tag(node, 'deprecated')
  return { since, designated: released[since] ?? null, ...(deprecated && { deprecated: deprecated === true ? '' : deprecated }) }
}
const unwrap = (e) => { while (e && (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression; return e }

/**
 * A function's signature as it's declared (its type parameters, parameters and return type as written; an unwritten
 * return type as the checker infers it), not the checker's expansion of each type it names, so a type that grows
 * doesn't change every function that takes it.
 */
function declared(fn) {
  const typeParameters = fn.typeParameters?.length ? `<${fn.typeParameters.map((n) => print(n)).join(', ')}>` : ''
  const returns = fn.type ? print(fn.type) : flat(checker.typeToString(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)), undefined, ts.TypeFormatFlags.NoTruncation))
  return `${typeParameters}(${fn.parameters.map((n) => print(n)).join(', ')}): ${returns}`
}

/** A JSDoc-like tag in the comments right before a node that TypeScript doesn't attach docs to (an array's element). */
const leadingTag = (node, name) => {
  const text = node.getSourceFile().text.slice(node.getFullStart(), node.getStart())
  const m = text.match(new RegExp(`@${name}\\b\\s*([^*\\n]*)`))
  return m ? flat(m[1]) || true : null
}

/** One member, as a comparison sees it: its signature, and its own since and deprecation when it has them. */
// A tag in a JSDoc before the member, or in a comment on the same line before it (`speed: loop, /** @since x */ fade…`,
// which TypeScript reads as the comma's, not the member's)
const ownTag = (node, name) => tag(node, name) ?? leadingTag(node, name)
const member = (signature, node, tagOf = ownTag, inherited = null) => {
  const own = tagOf(node, 'since'), since = typeof own === 'string' ? own : inherited, deprecated = tagOf(node, 'deprecated')
  return { signature, ...(since && { since }), ...(deprecated && { deprecated: deprecated === true ? '' : deprecated }) }
}

/** A call chain's methods, outermost first, and what it starts from: `z.object({…}).strict()` is [strict, object] on z */
function chain(expr) {
  const calls = []
  let n = unwrap(expr)
  while (n && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) { calls.push(n); n = unwrap(n.expression.expression) }
  return { calls, root: n }
}
const method = (call) => call.expression.name.text
/** Whether a zod value may be left out of what it's in (`.optional()`, `.default()`, `.nullish()`, `.catch()`), a helper followed */
function leftOutable(expr) {
  const e = unwrap(expr)
  if (e && ts.isIdentifier(e)) { const d = helperOf(checker.getSymbolAtLocation(e), e.getSourceFile()); return !!(d && ts.isVariableDeclaration(d) && d.initializer && leftOutable(d.initializer)) }
  return chain(e).calls.some((c) => ['optional', 'default', 'nullish', 'catch'].includes(method(c)))
}

/**
 * A zod object's (or discriminated union's) members: each key of `z.object({…})` (and of an `.extend({…})` on it), a
 * key whose value is a zod object itself giving its own keys too (`margin.weight`), and a discriminated union's options
 * by their discriminator (`type:linear`, its keys `type:linear.color`). Its frame is the chain with the keys left out
 * (`z.object(‹keys›).strict()…`), compared as a whole. A key added is an addition when it's tagged and may be left out;
 * one changed or gone is a change. Null when `expr` isn't one.
 */
function zodMembers(expr, prefix = '', inherited = null) {
  const { calls, root } = chain(expr)
  if (!calls.length || !root || !ts.isIdentifier(root) || root.text !== 'z') return null
  const base = calls.at(-1), swap = new Map(), members = {}
  const add = (key, signature, node, tagOf = ownTag, extra = {}) => {
    const m = member(signature, node, tagOf, inherited)
    members[prefix + key] = { ...m, ...extra }
    return m.since ?? null
  }
  const keysOf = (object) => {
    for (const p of object.properties) {
      if (!p.name) continue
      const key = p.name.getText().replace(/^['"]|['"]$/g, '')
      const shorthand = ts.isShorthandPropertyAssignment(p) ? helperOf(checker.getShorthandAssignmentValueSymbol(p), p.getSourceFile()) : null
      const optional = shorthand ? !!(ts.isVariableDeclaration(shorthand) && shorthand.initializer && leftOutable(shorthand.initializer)) : ts.isPropertyAssignment(p) && leftOutable(p.initializer)
      const inner = ts.isPropertyAssignment(p) ? zodMembers(p.initializer, `${prefix}${key}.`) : null
      const since = add(key, inner ? `${key}: ${inner.frame}` : print(p), p, ownTag, optional ? {} : { required: true })
      if (inner) Object.assign(members, zodMembers(p.initializer, `${prefix}${key}.`, since ?? inherited).members)
    }
  }
  if (method(base) === 'object' && ts.isObjectLiteralExpression(unwrap(base.arguments[0] ?? base))) {
    keysOf(unwrap(base.arguments[0]))
    swap.set(base.arguments[0], '‹keys›')
    for (const c of calls.slice(0, -1)) if (method(c) === 'extend' && c.arguments[0] && ts.isObjectLiteralExpression(unwrap(c.arguments[0]))) { keysOf(unwrap(c.arguments[0])); swap.set(c.arguments[0], '‹keys›') }
  } else if (method(base) === 'discriminatedUnion' && base.arguments.length === 2 && ts.isStringLiteral(base.arguments[0]) && ts.isArrayLiteralExpression(unwrap(base.arguments[1]))) {
    const by = base.arguments[0].text
    for (const option of unwrap(base.arguments[1]).elements) {
      const object = chain(option).calls.at(-1)
      const keys = object && method(object) === 'object' && ts.isObjectLiteralExpression(unwrap(object.arguments[0])) ? unwrap(object.arguments[0]) : null
      const discriminator = keys?.properties.find((p) => p.name?.getText() === by)
      const literal = discriminator && ts.isPropertyAssignment(discriminator) ? chain(discriminator.initializer) : null
      const value = literal?.calls.length === 1 && method(literal.calls[0]) === 'literal' && ts.isStringLiteral(literal.calls[0].arguments[0]) ? literal.calls[0].arguments[0].text : null
      if (!value) return null
      const key = `${by}:${value}`
      const inner = zodMembers(option, `${prefix}${key}.`)
      const since = add(key, `${key}: ${inner.frame}`, option, leadingTag)
      Object.assign(members, zodMembers(option, `${prefix}${key}.`, since ?? inherited).members)
    }
    swap.set(base.arguments[1], '‹options›')
  } else return null
  return { frame: print(expr, [], swap), members }
}

/**
 * A const's members, when its value is an object of keys (`Object.freeze({…})` too) or a list (of names, or of objects
 * with a `name`): a key or an entry added is an addition (with its own @since), one changed or gone a change.
 */
function valueMembers(init) {
  const zod = zodMembers(init)
  if (zod) return zod
  let value = unwrap(init)
  if (value && ts.isCallExpression(value) && value.expression.getText() === 'Object.freeze' && value.arguments.length === 1) value = unwrap(value.arguments[0])
  if (!value) return {}
  if (ts.isObjectLiteralExpression(value)) {
    const members = {}
    for (const p of value.properties) if (p.name) members[p.name.getText().replace(/^['"]|['"]$/g, '')] = member(print(p), p)
    return { members }
  }
  if (ts.isArrayLiteralExpression(value) && value.elements.length) {
    const keyOf = (el) => {
      const e = unwrap(el)
      if (ts.isStringLiteral(e)) return e.text
      if (ts.isObjectLiteralExpression(e)) { const n = e.properties.find((p) => p.name?.getText() === 'name'); return n && ts.isStringLiteral(unwrap(n.initializer)) ? unwrap(n.initializer).text : null }
      return null
    }
    const keys = value.elements.map(keyOf)
    if (keys.some((k) => k === null) || new Set(keys).size !== keys.length) return {}
    return { members: Object.fromEntries(value.elements.map((el, i) => [keys[i], member(print(el), el, leadingTag)])) }
  }
  return {}
}

/** What an export is and what it looks like, comments left out. */
function describe(decl) {
  if (ts.isFunctionDeclaration(decl)) return { kind: 'function', signature: declared(decl) }
  if (ts.isVariableDeclaration(decl)) {
    const init = unwrap(decl.initializer)
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return { kind: 'function', signature: decl.type ? print(decl.type) : declared(init) }
    if (decl.type) return { kind: 'const', signature: print(decl.type) }
    if (!init) return { kind: 'const', signature: flat(checker.typeToString(checker.getTypeAtLocation(decl.name), undefined, ts.TypeFormatFlags.NoTruncation)) }
    return { kind: 'const', signature: print(decl.initializer), ...valueMembers(decl.initializer) }
  }
  const kinds = [[ts.isInterfaceDeclaration, 'interface'], [ts.isTypeAliasDeclaration, 'type'], [ts.isClassDeclaration, 'class'], [ts.isEnumDeclaration, 'enum']]
  for (const [is, kind] of kinds) if (is(decl)) return { kind, signature: print(decl).replace(/^(export )?(declare )?/, ''), ...membersOf(decl) }
  return { kind: ts.SyntaxKind[decl.kind], signature: print(decl) }
}

/**
 * An interface's (or an object type's) members one by one, each with its signature, its own since and a deprecation if
 * any, so a comparison can tell a member added (allowed, with its @since: new fields may appear) from one changed or
 * taken away.
 */
function membersOf(decl) {
  const list = ts.isInterfaceDeclaration(decl) ? decl.members : ts.isTypeAliasDeclaration(decl) && ts.isTypeLiteralNode(decl.type) ? decl.type.members : null
  if (!list) return {}
  const members = {}
  for (const m of list) members[m.name ? m.name.getText() : print(m).replace(/:.*$/, '')] = member(print(m), m)
  return { members }
}

const exportsOf = {}
const entryPoints = Object.entries(ENTRIES).map(([name, file]) => {
  const sf = program.getSourceFile(path.join(ROOT, file))
  const moduleSymbol = checker.getSymbolAtLocation(sf)
  const exports = checker.getExportsOfModule(moduleSymbol).map((sym) => {
    const real = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym
    // A value and a type of one name (a const and its type): the value's declaration first
    const decl = real.valueDeclaration ?? real.declarations?.[0]
    exportsOf[`${name} ${sym.name}`] = { decl, symbol: real }
    return { name: sym.name, ...describe(decl), ...dated(`${name} ${sym.name}`, decl) }
  }).sort((a, b) => (a.name < b.name ? -1 : 1))
  return { name, license: LICENSES[name.startsWith('@slandr/plugin') ? '@slandr/plugin' : '@slandr/interface'], exports }
})
const declOf = (entry, name) => exportsOf[`${entry} ${name}`]?.decl
const inPlugin = (node) => node?.getSourceFile().fileName.startsWith(path.join(ROOT, 'packages/plugin'))

// ---------------------------------------------------------------- the Plugin API's operations

const operations = []
{
  const context = declOf('@slandr/plugin/server', 'PluginContext')
  const type = checker.getTypeAtLocation(context)
  for (const prop of checker.getPropertiesOfType(type)) {
    const decl = prop.valueDeclaration
    const name = `PluginContext.${prop.name}`
    const propType = checker.getTypeOfSymbol(prop)
    // A part made of the plugin package's own members (counts, access, audit…): each member an operation
    const holder = propType.getSymbol()?.declarations?.[0]
    const expand = !ts.isMethodSignature(decl) && holder && inPlugin(holder) && (ts.isInterfaceDeclaration(holder) || ts.isTypeLiteralNode(holder))
    if (!expand) { operations.push({ name, signature: print(decl), ...dated(name, decl, context) }); continue }
    for (const member of checker.getPropertiesOfType(propType)) {
      const m = member.valueDeclaration
      operations.push({ name: `${name}.${member.name}`, signature: print(m), ...dated(`${name}.${member.name}`, m, ts.isInterfaceDeclaration(holder) ? holder : null, decl, context) })
    }
  }
  operations.sort((a, b) => (a.name < b.name ? -1 : 1))
}

// ---------------------------------------------------------------- events

const events = []
{
  // The plugin bus: PluginEvents (and the people events it takes in), each name with what it carries
  const pluginEvents = declOf('@slandr/plugin/server', 'PluginEvents')
  for (const prop of checker.getPropertiesOfType(checker.getTypeAtLocation(pluginEvents))) {
    const decl = prop.valueDeclaration
    const owner = ts.findAncestor(decl, ts.isTypeAliasDeclaration)
    events.push({ surface: 'plugin', name: prop.name, payload: print(decl.type), ...dated(`plugin event ${prop.name}`, decl, owner) })
  }
  // The socket's and outgoing webhooks', from their objects of names
  const members = (entry, object) => {
    const decl = declOf(entry, object)
    return unwrap(decl.initializer).properties.map((p) => ({ p, value: p.initializer.text, owner: decl }))
  }
  for (const { p, value, owner } of members('@slandr/interface', 'PublicEvents')) {
    const doc = ts.getJSDocCommentsAndTags(p).filter(ts.isJSDoc).map((d) => (typeof d.comment === 'string' ? d.comment : ts.getTextOfJSDocComment(d.comment) ?? '')).join(' ')
    events.push({ surface: 'socket', name: value, payload: flat(doc), ...dated(`socket event ${value}`, p, owner) })
  }
  const data = declOf('@slandr/interface', 'WebhookEventData')
  for (const { p, value, owner } of members('@slandr/interface', 'WebhookEvents')) {
    const carried = data.members.find((m) => m.name && (m.name.text ?? m.name.getText()) === value)
    events.push({ surface: 'webhook', name: value, payload: carried ? print(carried.type) : '', ...dated(`webhook event ${value}`, p, owner) })
  }
  events.sort((a, b) => (a.surface + a.name < b.surface + b.name ? -1 : 1))
}

// ---------------------------------------------------------------- routes (PUBLIC_ROUTES, when it's there)

const routes = []
{
  const decl = declOf('@slandr/interface', 'PUBLIC_ROUTES')
  if (decl) {
    for (const el of unwrap(decl.initializer).elements) {
      const field = (key) => unwrap(el.properties.find((p) => p.name.text === key)?.initializer)?.text
      const label = `route ${field('method')} ${field('path')}`
      const since = field('since'), deprecated = field('deprecated')
      if (!semver(since)) untagged.push(`${label} (${where(el)}): no since x.y.z`)
      routes.push({ method: field('method'), path: field('path'), since: since ?? null, designated: released[since] ?? null, ...(deprecated !== undefined && { deprecated }) })
    }
    routes.sort((a, b) => (a.path + a.method < b.path + b.method ? -1 : a.path + a.method > b.path + b.method ? 1 : 0))
  }
}

// ---------------------------------------------------------------- schemas

const constant = (entry, name) => Number(unwrap(declOf(entry, name).initializer).text)
const schemas = [
  { name: 'ThemeFile', format: constant('@slandr/interface', 'THEME_FORMAT'), ...dated('schema ThemeFile', declOf('@slandr/interface', 'ThemeFileSchema')) },
  { name: 'WebhookEvent', version: constant('@slandr/interface', 'WEBHOOK_PAYLOAD_VERSION'), ...dated('schema WebhookEvent', declOf('@slandr/interface', 'WebhookEvent')) },
]

// ---------------------------------------------------------------- checks, then the manifest

const apiVersion = unwrap(declOf('@slandr/plugin/server', 'API_VERSION').initializer).text
const problems = [...untagged]
if (apiVersion !== PLUGIN_PACKAGE) problems.push(`The Plugin API's version is ${apiVersion} (API_VERSION in packages/plugin/src/server.ts) but packages/plugin/package.json says ${PLUGIN_PACKAGE}: make them the same`)
if (Number(apiVersion.split('.')[0]) !== Number(unwrap(declOf('@slandr/plugin/server', 'API_MAJOR').initializer).text)) problems.push(`API_MAJOR isn't API_VERSION's major (${apiVersion})`)
if (problems.length) fail(['The Public Interface’s manifest can’t be made:', ...problems.map((p) => `  ${p}`)])

const manifest = { slandr: SLANDR, released: released[SLANDR] ?? null, pluginApi: apiVersion, interface: INTERFACE, entryPoints, operations, events, routes, schemas }
const text = JSON.stringify(manifest, null, 2) + '\n'

// The Plugin API's own version: its value changes by the rules above, not as a signature
const VERSION_CONSTANTS = ['@slandr/plugin/server API_VERSION', '@slandr/plugin/server API_MAJOR']
// Formats that only rise: a theme file's and a webhook payload's (an older one is still read)
const LEVELS = ['@slandr/interface THEME_FORMAT', '@slandr/interface WEBHOOK_PAYLOAD_VERSION']
// The theme file's format, and its schema: a format that rises may change the schema's format member and frame (--against)
const FORMAT_KEY = '@slandr/interface THEME_FORMAT', THEME_FILE_KEY = '@slandr/interface ThemeFileSchema'

/**
 * The formats a `slandrTheme` member takes, read from its signature: a `z.literal(n)` or a `z.union` of them, with
 * THEME_FORMAT read as `level`. Any other form is null, and is refused: the rule reads it exactly or not at all.
 */
function formatsTaken(signature, level) {
  const lit = String.raw`z\.literal\((?:\d+|THEME_FORMAT)\)`
  if (!new RegExp(String.raw`^slandrTheme: (?:${lit}|z\.union\(\[${lit}(?:, ${lit})*\]\))$`).test(signature)) return null
  return new Set([...signature.matchAll(/z\.literal\((\d+|THEME_FORMAT)\)/g)].map(([, n]) => (n === 'THEME_FORMAT' ? level : Number(n))))
}
/** A zod chain's links at its top level (`.strict()`, `.refine(…)`), read past brackets and strings; null where it can't be read */
function linksOf(chain) {
  const links = []
  let depth = 0, quote = null, start = 0
  for (let i = 0; i < chain.length; i++) {
    const c = chain[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if ('([{⟨‹'.includes(c)) depth++
    else if (')]}⟩›'.includes(c)) { if (--depth < 0) return null }
    else if (c === '.' && depth === 0 && i > start) { links.push(chain.slice(start, i).trim()); start = i }
  }
  if (depth || quote) return null
  links.push(chain.slice(start).trim())
  return links
}
// A zod object's unknown-keys mode, strictest first: it may move down this list (loosen), never up
const KEY_MODES = ['.strict()', '.strip()', '.passthrough()']
// The only links a frame may gain: a refinement (an unknown-keys mode is judged above, by its order)
const NEW_LINK = /^\.(refine|superRefine)\(/
const clip = (link) => (link.length > 160 ? link.slice(0, 160) + '…' : link)
/**
 * Why a frame that gained links in a release whose format rose isn't allowed (null when it is): the released one's links
 * all stay, in order, and every link it gained is a refinement or an unknown-keys mode
 */
function frameLoses(was, now) {
  const [before, after] = [linksOf(was), linksOf(now)]
  if (!before || !after) return 'its frame can’t be read link by link, so it must stay as it was'
  const mode = (links) => { const m = links.find((l) => KEY_MODES.includes(l)); return KEY_MODES.indexOf(m ?? '.strip()') }
  if (mode(after) < mode(before)) return 'its unknown-keys mode tightened'
  let at = 0
  const kept = new Set()
  for (const link of before.filter((l) => !KEY_MODES.includes(l))) {
    const found = after.indexOf(link, at)
    if (found < 0) return `a link of its frame changed or went: ${clip(link)}`
    kept.add(found)
    at = found + 1
  }
  const gained = after.find((l, i) => !kept.has(i) && !KEY_MODES.includes(l) && !NEW_LINK.test(l))
  if (gained !== undefined) return `it gained a link that isn’t a .refine or .superRefine: ${clip(gained)}`
  return null
}

/** Every entry by a key, for comparing two manifests. */
function entriesOf(m) {
  const out = new Map()
  for (const ep of m.entryPoints) {
    for (const e of ep.exports) {
      // A type's or a value's members are compared one by one; what's left of a type (its name, type parameters, what it
      // extends) or of a zod object (its chain: strict, refinements) as a whole. Helpers are inlined where they're used.
      const key = `${ep.name} ${e.name}`
      const shape = e.members ? (e.kind === 'const' ? e.frame ?? '' : e.signature.slice(0, e.signature.indexOf('{')).trim()) : `${e.kind} ${e.signature}`
      out.set(key, { ...e, plugin: ep.name.startsWith('@slandr/plugin'), shape, version: VERSION_CONSTANTS.includes(key), ...(LEVELS.includes(key) && { level: Number(e.signature), shape: '' }) })
    }
  }
  for (const e of m.operations) out.set(`operation ${e.name}`, { ...e, plugin: true, shape: e.signature })
  // A socket event's payload is its doc line, words for a reader: its name is what's compared
  for (const e of m.events) out.set(`${e.surface} event ${e.name}`, { ...e, plugin: e.surface === 'plugin', shape: e.surface === 'socket' ? '' : e.payload })
  for (const e of m.routes) out.set(`route ${e.method} ${e.path}`, { ...e, plugin: false, shape: '' })
  for (const e of m.schemas) out.set(`schema ${e.name}`, { ...e, plugin: false, shape: '', level: e.format ?? e.version })
  return out
}

if (args.includes('--check')) {
  const committed = existsSync(OUT) ? readFileSync(OUT, 'utf8') : ''
  if (committed === text) { console.log(`interface/manifest.json is up to date (${entriesOf(manifest).size} entries)`); process.exit(0) }
  const before = committed ? entriesOf(JSON.parse(committed)) : new Map(), now = entriesOf(manifest)
  const said = []
  for (const [k, e] of now) if (!before.has(k)) said.push(`  new: ${k}`); else if (JSON.stringify(before.get(k)) !== JSON.stringify(e)) said.push(`  changed: ${k}`)
  for (const k of before.keys()) if (!now.has(k)) said.push(`  gone: ${k}`)
  fail(['interface/manifest.json isn’t what the code says: run `node scripts/interface/manifest.mjs` and commit it with the change.', ...(said.length ? said : ['  (its versions or dates)'])])
}

if (args.includes('--against')) {
  const named = args[args.indexOf('--against') + 1]
  let file = named && !named.startsWith('--') ? path.resolve(named) : null
  if (!file) {
    const kept = existsSync(ARCHIVE) ? readdirSync(ARCHIVE).filter((f) => semver(f.replace(/\.json$/, ''))).sort((a, b) => cmp(a.replace(/\.json$/, ''), b.replace(/\.json$/, ''))) : []
    if (!kept.length) { console.log('No released manifest to compare with yet (interface/manifests/ is empty until the first release that carries one).'); process.exit(0) }
    file = path.join(ARCHIVE, kept.at(-1))
  }
  const base = JSON.parse(readFileSync(file, 'utf8'))
  const [was, now] = [entriesOf(base), entriesOf(manifest)]
  const [bMajor, bMinor] = semver(base.pluginApi), [nMajor, nMinor] = semver(manifest.pluginApi)
  const newMajor = nMajor > bMajor, newMinor = newMajor || (nMajor === bMajor && nMinor > bMinor)
  const wrong = []
  // A format that rose (THEME_FORMAT above the released one): the theme file's format member may take more formats, and
  // its frame may gain refinements (see the head of this file)
  const [wasFormat, nowFormat] = [was.get(FORMAT_KEY)?.level ?? 0, now.get(FORMAT_KEY)?.level ?? 0]
  const formatRose = nowFormat > wasFormat
  const isFormatMember = (k, name) => formatRose && k === THEME_FILE_KEY && name === 'slandrTheme'
  if (cmp(manifest.pluginApi, base.pluginApi) < 0) wrong.push(`The Plugin API's version went down: ${base.pluginApi} → ${manifest.pluginApi}`)
  for (const [k, e] of now) {
    const before = was.get(k)
    if (!before) {
      if (!e.since || cmp(e.since, base.slandr) <= 0) wrong.push(`${k} is new since ${base.slandr} but says @since ${e.since}: tag it with the coming release`)
      if (e.plugin && !newMinor) wrong.push(`${k} is new on the Plugin API's side: raise its minor version (API_VERSION and packages/plugin/package.json, now ${manifest.pluginApi})`)
      continue
    }
    if (before.level !== undefined && e.level < before.level) wrong.push(`${k} went back from ${before.level} to ${e.level}`)
    if (e.version) continue
    const excused = before.deprecated !== undefined || (e.plugin && newMajor)
    if (before.members && e.members && !excused) {
      for (const [name, m] of Object.entries(before.members)) {
        const now = e.members[name]
        // (checked even when its words are the same: z.literal(THEME_FORMAT) means another number once the format rose)
        if (now && isFormatMember(k, name) && m.deprecated === undefined) {
          const [took, takes] = [formatsTaken(m.signature, wasFormat), formatsTaken(now.signature, nowFormat)]
          const lost = took && takes ? [...took].filter((n) => !takes.has(n)) : null
          if (lost?.length === 0) continue
          wrong.push(`${k}'s ${name} must still take every format the released one did, and may only add: ${lost ? `it no longer takes ${lost.join(', ')}` : 'read as z.literal(n) or a z.union of them, it isn\u2019t one'}:\n      was: ${m.signature}\n      now: ${now.signature}`)
          continue
        }
        if (now?.signature === m.signature || m.deprecated !== undefined || (e.plugin && newMajor)) continue
        wrong.push(now ? `${k}'s ${name} changed without being deprecated a release ahead${e.plugin ? ' or a new Plugin API major' : ''}:\n      was: ${m.signature}\n      now: ${now.signature}`
          : `${k}'s ${name} is gone without being deprecated a release ahead${e.plugin ? ' or a new Plugin API major' : ''}`)
      }
      const added = Object.keys(e.members).filter((name) => !before.members[name])
      for (const name of added) {
        const since = e.members[name].since
        if (!since || cmp(since, base.slandr) <= 0) wrong.push(`${k}'s ${name} is new since ${base.slandr}${since ? ` but says @since ${since}` : ' and says no @since'}: tag it with the coming release`)
        // A new key of a zod object that was already there must be one a file may leave out (a key inside a new one may not)
        const holder = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : null
        if (e.members[name].required && (holder === null || before.members[holder])) wrong.push(`${k}'s ${name} is new and required: what was written before it doesn't have it, so make it .optional() or give it a .default()`)
      }
      if (added.length && e.plugin && !newMinor) wrong.push(`${k} has new members (${added.join(', ')}) on the Plugin API's side: raise its minor version (now ${manifest.pluginApi})`)
    }
    const lost = before.shape !== e.shape && !excused && formatRose && k === THEME_FILE_KEY ? frameLoses(before.shape, e.shape) : undefined
    if (lost) wrong.push(`${k}'s frame may only gain refinements in a release whose THEME_FORMAT rose (${wasFormat} \u2192 ${nowFormat}), and ${lost}:\n      was: ${before.shape}\n      now: ${e.shape}`)
    else if (before.shape !== e.shape && !excused && lost === undefined) {
      wrong.push(`${k} changed its signature without being deprecated a release ahead${e.plugin ? ' or a new Plugin API major' : ''}:\n      was: ${before.shape}\n      now: ${e.shape}`)
    }
  }
  for (const [k, e] of was) {
    if (now.has(k)) continue
    if (e.deprecated === undefined && !(e.plugin && newMajor)) wrong.push(`${k} is gone without being deprecated a release ahead${e.plugin ? ' or a new Plugin API major' : ''} (mark it @deprecated, say since when and what to use, and remove it a minor release later)`)
  }
  if (wrong.length) fail([`The interface changed against ${path.relative(ROOT, file)} (Slandr ${base.slandr}, Plugin API ${base.pluginApi}) in ways the rules don't allow:`, ...wrong.map((w) => `  ${w}`)])
  console.log(`Against ${path.relative(ROOT, file)}: every change follows the rules (Plugin API ${base.pluginApi} → ${manifest.pluginApi}).`)
  process.exit(0)
}

writeFileSync(OUT, text)
console.log(`interface/manifest.json: ${entriesOf(manifest).size} entries (Slandr ${SLANDR}, Plugin API ${apiVersion})`)
if (args.includes('--archive')) {
  if (!manifest.released) fail(`Slandr ${SLANDR} has no dated heading in CHANGELOG.md yet: cut the release first, then archive its manifest.`)
  mkdirSync(ARCHIVE, { recursive: true })
  writeFileSync(path.join(ARCHIVE, `${SLANDR}.json`), text)
  console.log(`interface/manifests/${SLANDR}.json written`)
}
