// docs.slandr.dev's links and pages, after `pnpm docs:build` (0.10.2). Plain Node, no dependencies:
//   pnpm docs:build && pnpm check:docs        (node scripts/check-docs.mjs [repository]; its tests: scripts/check-docs.test.mjs)
//
// It reads the built site (docs/.vitepress/dist) and the sources, and fails, naming the file and line, when:
//   1. a link to docs.slandr.dev in the repository names no page, or an anchor that page doesn't have. It reads every
//      text file git lists (tracked, or new and not ignored) but those appSources() leaves out: docs/ (case 2 reads its
//      built pages), the folders .private-paths lists (a checkout's own, never shipped), tests and fixtures (their links are made up),
//      .env files, deploy/backups/, node_modules, lockfiles, binaries and media, en-XA's catalogs (made from en) and this
//      file. A path is found as <path>.html or <path>/index.html, as cleanUrls builds them. ${version} is the root
//      package.json's version (the release commit adds docs/releases/<version>.md with it), as is a catalog's
//      {{version}}; ${NAME} is a string constant of the file (in code, below); any other ${...} or {{...}}, a workflow's
//      ${{ ... }} and a printf's %s are unknown templates, to be added here on purpose. In a .json file, \/ and \u
//      escapes are read as JSON reads them. A slandr.dev/docs/ link fails: the docs are at docs.slandr.dev.
//      The convention, which this case enforces in code (JavaScript and TypeScript, Go, shell scripts): a docs link is
//      a string, or a string constant defined in the same file (const GUIDE = 'https://docs.slandr.dev/admins/backups',
//      or another name for one: const LINK = GUIDE) used as `${GUIDE}#keys`, GUIDE + '#keys', GUIDE + OTHER (OTHER a
//      string constant of the file) or new URL('#keys', GUIDE). A string or constant joined after a link is read with
//      it, as far as a link reaches into it ('See ' + GUIDE + ' now' adds nothing), and the next join is read while each
//      is all link. Fails: anything else joined to a link (GUIDE + hash, 'https://docs.slandr.dev/' + p, GUIDE + f(x)), a
//      method on one (GUIDE.concat(...)), a link that ends in # (an anchor added later), a docs constant that's exported
//      (export const, export { }, export default, module.exports, a capitalized Go name), in JavaScript or TypeScript a
//      docs link that's an object's property ({ backups: '...' }, t('...', { url: '...' }): keep it in a constant and
//      write { url: GUIDE }; a key: value in a string's or template's text isn't one), and a docs constant's name
//      defined again in its block with another value. Not followed, so keep docs links out of them: a docs constant
//      passed to a function or put in an array ([GUIDE, '#keys'].join('')), a URL's parts set afterwards
//      (u.hash = ...), and a + in a comment (a line's //, a /* left open, a line of a block comment, and outside
//      JavaScript a # after a space: a link in a comment is read as any other).
//      A constant is read where its name is it: in the block ({ }) it's defined in, from its definition on (one at the
//      file's top level in the whole file), and not where a parameter or variable of the same name hides it (a
//      function's, an arrow's, a method's or catch's parameters, const/let/var, for (const x of ...), Go's := and var);
//      a shell script's in the whole file, the last definition before a use, and NAME="${OTHER:-$NAME}" reads as NAME.
//      The blocks come from a light reading of the code (a ' or " string ends at its line's end, a / is a regex where
//      an expression can start), so a file it misreads gives a block too much or too little. Constants are read in
//      JavaScript and TypeScript (const, let, var), Go (const or var NAME = "..." on one line, and the lines of a
//      const ( ... ) block) and shell scripts (NAME=... used as ${NAME} or $NAME). In every other file (Markdown, YAML,
//      JSON, HTML, the catalogs, Python, ...) a link is read as written: it ends where a link's characters end, and
//      nothing after a closing quote or backtick is read (a sentence may go on after a quoted link).
//   2. a link in a built page (the nav and sidebar too) to the site, written /page, ./page, #id or
//      https://docs.slandr.dev/page, with or without an #id, names a page or file the build didn't make, or an id that
//      page doesn't have (VitePress checks relative links to pages only, not anchors or absolute links).
//   3. a relative link in a page that leaves docs/ names a file that isn't in the repository, or an anchor that file's
//      headings don't make (by docs/.vitepress/slug.mjs, GitHub's rule). A link into a folder .private-paths lists
//      fails: the docs are public and it isn't.
//   4. a page under docs/ (docs/README.md aside: it isn't a page) isn't an item of index.md's lists, which are the sidebar.
//   5. a page's prose, outside fenced blocks and inline code, holds "{{": Vue would read it as its own.
//   6. a built page holds one id twice, or a heading's id is one VitePress uses itself (app, local-search, ...).
//   7. a built page holds an inline <script> whose sha256 isn't in the script-src of the Content-Security-Policy in the
//      output's _headers (docs/.vitepress/config.mjs writes it at each build), or an inline event handler (onclick=) or
//      a javascript: link, which that policy blocks too. _headers must be there, with a CSP for /*, and that header's
//      line 2,000 characters or fewer, its indent and name counted (Cloudflare's limit for one line of _headers).
//   8. a line of the output's _redirects (from docs/public/_redirects) isn't "from to [301|302|303|307|308]", redirects
//      from a path a page is at (hosts differ on which wins), or sends a reader to a page or anchor the site doesn't have
//      (as case 1 finds them). A placeholder or splat (:name, *) fails: this check can't follow it.
//   And the build is older than a file under docs/ (it reads the built site, so a stale one would check the old pages).
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { slugify } from '../docs/.vitepress/slug.mjs'

export const DIST = 'docs/.vitepress/dist'
const HOST = 'docs.slandr.dev'
// The templates a docs link may hold, and what each becomes. A new one goes here on purpose.
const templates = (version) => ({ version })
// Ids VitePress's default theme puts in a page, some only once it runs (the search box, the phone's menu). A heading
// that makes one of them breaks that part of the page, or the link to the heading.
export const VITEPRESS_IDS = new Set([
  'app', 'VPContent', 'VPNavScreen', 'VPSidebarNav', 'local-search', 'localsearch-input', 'localsearch-label',
  'localsearch-list', 'docsearch', 'main-nav-aria-label', 'sidebar-aria-label', 'doc-outline-aria-label',
  'doc-footer-aria-label', 'check-dark-mode', 'check-mac-os',
])

const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|icns|svgz|woff2?|ttf|otf|eot|mp3|mp4|webm|ogg|wav|flac|zip|gz|tgz|xz|br|zst|pdf|wasm|node|exe|dmg|deb|rpm|AppImage|blockmap)$/i
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.turbo', 'coverage'])

/** Every file under root, as git would list it when root is a work tree (tracked, plus new files not ignored). */
export function listFiles(root) {
  try {
    const top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (fs.realpathSync(top) === fs.realpathSync(root)) {
      const out = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      return out.split('\0').filter((f) => f && fs.existsSync(path.join(root, f)))
    }
  } catch { /* not a work tree: walk it */ }
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(rel) } else if (e.isFile()) files.push(rel)
    }
  }
  walk('')
  return files
}

const isTest = (f) => /(^|\/)(test|tests|__tests__|fixtures?|__fixtures__|e2e)\//.test(f) || /\.(test|spec)\.[^/]+$/.test(f)
const isEnv = (f) => /^\.env(\..+)?$/.test(path.posix.basename(f)) && !/\.example$/.test(f)
const LOCKFILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|go\.sum|Cargo\.lock)$/

/**
 * A checkout's own folders and files, from the optional .private-paths at its root (one a line: a folder ending in /, or
 * a file; a word after it is for other readers). They aren't part of Slandr and never ship; Slandr's repository has no
 * such file. A folder comes back ending in / (one written without it too), a file as it is.
 */
export function privatePaths(root) {
  const file = path.join(root, '.private-paths')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((l) => l && !l.startsWith('#'))
    .map((l) => (l.endsWith('/') || !fs.existsSync(path.join(root, l)) || fs.statSync(path.join(root, l)).isDirectory() ? `${l.replace(/\/$/, '')}/` : l))
}

/** Whether a path (a file's, or a link's target) is a listed folder's or a listed file */
const inPrivate = (privates, f) => privates.find((p) => (p.endsWith('/') ? `${f}/`.startsWith(p) : f === p))

/** The files case 1 reads for links to docs.slandr.dev: every text file listed but these. */
export function appSources(files, privates = []) {
  return files.filter((f) => !(
    /^(docs|deploy\/backups)\//.test(f) || inPrivate(privates, f) || /(^|\/)node_modules\//.test(f) || isTest(f) || isEnv(f)
    || LOCKFILE.test(f) || BINARY.test(f) || f.startsWith('packages/shared/locales/en-XA/') || f === 'scripts/check-docs.mjs'
  ))
}

// A string constant: [export] const NAME = '...' (or "...", or `...`), a type after the name allowed
const STRING_CONST = /(?:\b(export)\s+)?\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`)/g
// A shell variable: NAME=value, NAME='...' or NAME="..." at a line's start (export, readonly, local or declare before it)
const SHELL_VAR = /^[ \t]*(?:(?:export|readonly|local|declare(?:[ \t]+-\w+)*)[ \t]+)?([A-Za-z_]\w*)=(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;'"`]+))/gm
const DOCS_START = /^(?:https?:)?\/\/docs\.slandr\.dev(?![\w.-])/i
const LINK_CHARS = '(?:\\$\\{\\{[^}\\n]*\\}\\}|\\$\\{[^}]*\\}|\\{\\{[^}\\n]*\\}\\}|[^\\s"\'`<>()[\\]{}\\\\|^;,])*'
const LINK_PREFIX = new RegExp(`^${LINK_CHARS}`)
const JS_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/
const isShell = (file, text) => /\.(?:sh|bash)$/.test(file) || /^#!.*\b(?:ba|da|z)?sh\b/.test(text)
// What a link may be joined to after the string, template or constant that holds it ends: + 'text' (any quote), + NAME,
// + anything else, or a method (.concat(, .toString(, ...)
const JOIN = /^\s*(?:\+(?![+=])\s*(?:(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1|([A-Za-z_$][\w$]*)(?![\w$.([])|((?:[^\s;,()}\]]|\([^()\n]*\)?)+|\S))|\.\s*([A-Za-z_$][\w$]*)\s*\()/
// The convention a docs link is written by, which case 1 reads; said in each "can't read" problem
const CONVENTION = "write a docs link as a string, or as a constant of the file used as `${NAME}...`, NAME + '...', NAME + OTHER or new URL('...', NAME): scripts/check-docs.mjs's header"
// The whole file, as a docs constant's block when it's in none
const TOP = [-1, Infinity]
// Words before a ( that call or test rather than declare a function's parameters
const NOT_FUNCTIONS = new Set([
  'if', 'for', 'while', 'switch', 'with', 'return', 'typeof', 'await', 'new', 'else', 'do', 'in', 'of', 'delete', 'void',
  'throw', 'case', 'yield', 'super', 'import',
])

/** A JavaScript or Go file read just enough to scope a constant: { pairs: [[open, close]] (its { }s, a template's
 *  ${ } too), quoted: [[start, end]] (strings, a template's text, comments and regexes, in order), closers: Set (the
 *  index of each quote that ends a string or template), balanced } (when its braces don't pair, no blocks). A ' or "
 *  string ends at its line's end, or isn't one (an apostrophe in JSX's text); a / starts a regex where an expression
 *  can, if it ends on its line. */
export function lexCode(text, go) {
  const pairs = [], quoted = [], closers = new Set(), stack = []
  const n = text.length
  let i = 0, prev = '', balanced = true
  // a template's text from j to its ` or ${ (start: where the range starts)
  const tmpl = (j, start) => {
    for (; j < n; j++) {
      if (text[j] === '\\') { j++; continue }
      if (text[j] === '`') { quoted.push([start, j + 1]); closers.add(j); return j + 1 }
      if (text[j] === '$' && text[j + 1] === '{') { quoted.push([start, j]); stack.push({ open: j + 1, tmpl: true }); return j + 2 }
    }
    quoted.push([start, n])
    return n
  }
  while (i < n) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); const end = e < 0 ? n : e; quoted.push([i, end]); i = end; continue }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; quoted.push([i, end]); i = end; continue }
    if (c === "'" || c === '"' || (go && c === '`')) {
      const raw = go && c === '`'
      let j = i + 1
      while (j < n && text[j] !== c && (raw || text[j] !== '\n')) j += text[j] === '\\' && !raw ? 2 : 1
      if (j < n && text[j] === c) { quoted.push([i, j + 1]); closers.add(j); i = j + 1; prev = c; continue }
      prev = c; i++; continue
    }
    if (c === '`') { i = tmpl(i + 1, i); prev = '`'; continue }
    if (c === '/' && !go && (prev === '' || /[(,=:[!&|?{;+\-*%~^]/.test(prev) || /(?:^|[^\w$])(?:return|typeof|case|in|of|void|yield|await|delete|throw|else|do|instanceof|new)\s*$/.test(text.slice(Math.max(0, i - 12), i)))) {
      let j = i + 1, cls = false
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\') j++
        else if (cls) { if (text[j] === ']') cls = false }
        else if (text[j] === '[') cls = true
        else if (text[j] === '/') break
        j++
      }
      if (j < n && text[j] === '/') { quoted.push([i, j + 1]); i = j + 1; prev = '/'; continue }
    }
    if (c === '{') stack.push({ open: i, tmpl: false })
    else if (c === '}') {
      const top = stack.pop()
      if (top) { pairs.push([top.open, i]); if (top.tmpl) { i = tmpl(i + 1, i + 1); prev = '`'; continue } } else balanced = false
    }
    if (!/\s/.test(c)) prev = c
    i++
  }
  // braces it can't pair: it misread the file, so it gives no blocks (every constant is the file's)
  if (stack.length || !balanced) pairs.length = 0
  return { pairs, quoted, closers, balanced: !stack.length && balanced }
}
// Is text[i] in a string, a template's text, a comment or a regex (by lexCode)?
const inQuoted = (lex, i) => {
  if (!lex) return false
  let lo = 0, hi = lex.quoted.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, [s, e] = lex.quoted[mid]
    if (i < s) hi = mid - 1
    else if (i >= e) lo = mid + 1
    else return true
  }
  return false
}
// The ) that closes the ( at text[i], or the ( that opens the ) at text[i]; -1 if none near
const closeParen = (text, i) => { let d = 0; for (let j = i; j < text.length && j < i + 2000; j++) { if (text[j] === '(') d++; else if (text[j] === ')' && --d === 0) return j } return -1 }
const openParen = (text, i) => { let d = 0; for (let j = i; j >= 0 && j > i - 2000; j--) { if (text[j] === ')') d++; else if (text[j] === '(' && --d === 0) return j } return -1 }
// The names a parameter list or a destructuring declares, roughly: not a default's or a type's (after = or :), nor a
// key renamed inside { } (a: b declares b). Go's: each part's first word.
function declaredNames(list, go) {
  if (go) return list.split(',').map((p) => /^\s*([A-Za-z_]\w*)/.exec(p)?.[1]).filter(Boolean)
  const names = []
  let depth = 0
  for (const m of list.matchAll(/[{[(<]|[}\])>]|[A-Za-z_$][\w$]*/g)) {
    if (/^[{[(<]$/.test(m[0])) { depth++; continue }
    if (/^[}\])>]$/.test(m[0])) { depth--; continue }
    const before = list.slice(0, m.index).trimEnd().slice(-1), after = list.slice(m.index + m[0].length).trimStart()[0]
    if (/[=:.+\-*/?&|!%]/.test(before) && !list.slice(0, m.index).trimEnd().endsWith('...')) continue
    if (depth > 0 && after === ':') continue
    names.push(m[0])
  }
  return names
}
// In a .json file, the escapes JSON reads (a translation may write https:\/\/), but none that makes a line end
const jsonText = (s) => s.replace(/\\\//g, '/').replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => (parseInt(h, 16) < 0x20 ? m : String.fromCharCode(parseInt(h, 16))))

const lineAt = (text, index) => text.slice(0, index).split('\n').length
const entities = (s) => s.replace(/&(amp|quot|#39|#x27|lt|gt);/g, (_, e) => ({ amp: '&', quot: '"', '#39': "'", '#x27': "'", lt: '<', gt: '>' })[e])
const decode = (s) => { try { return decodeURIComponent(s) } catch { return s } }

/** The built site: { 'admins/storage.html': { text, ids: Map(id → [line, ...]), headings: Set(id) } }. */
export function readSite(root) {
  const dist = path.join(root, DIST)
  const pages = {}
  if (!fs.existsSync(dist)) return null
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(dist, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) walk(rel)
      else if (e.name.endsWith('.html')) {
        const text = fs.readFileSync(path.join(dist, rel), 'utf8')
        const ids = new Map(), headings = new Set()
        for (const m of text.matchAll(/<([a-zA-Z][\w-]*)\b[^>]*?\sid="([^"]*)"/g)) {
          const id = decode(entities(m[2]))
          if (!ids.has(id)) ids.set(id, [])
          ids.get(id).push(lineAt(text, m.index))
          if (/^h[1-6]$/i.test(m[1])) headings.add(id)
        }
        pages[rel] = { text, ids, headings }
      }
    }
  }
  walk('')
  return pages
}

/** '/admins/storage' → the built file it is, or null. cleanUrls builds a page as <path>.html (or <path>/index.html). */
export function findPage(pages, urlPath) {
  const p = decode(urlPath).replace(/^\/+/, '').replace(/[?].*$/, '')
  const tries = p === '' || p.endsWith('/') ? [`${p}index.html`] : [`${p}.html`, `${p}/index.html`, p]
  return tries.find((t) => pages[t]) ?? null
}

/** A built file's own address: 'admins/storage.html' → '/admins/storage', 'self-hosting/index.html' → '/self-hosting/'. */
const urlOf = (file) => '/' + file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')
const sourceOf = (file) => `docs/${file.replace(/\.html$/, '.md')}`

/** A Markdown file's lines outside fenced blocks: [{ n, line }]. */
function outsideFences(md) {
  const out = []
  let fence = null
  md.split('\n').forEach((line, i) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null
      return
    }
    if (f) { fence = f[1]; return }
    out.push({ n: i + 1, line })
  })
  return out
}

/** Its prose: the lines outside fenced blocks, inline code blanked out. Code running over a line end counts as prose. */
export const proseLines = (md) => outsideFences(md).map(({ n, line }) => ({ n, text: line.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (m) => ' '.repeat(m.length)) }))

/** A heading's text as markdown-it-anchor reads it: link and emphasis marks gone, images gone, code's text kept. */
export function headingText(s) {
  return s
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/`+([^`]*?)`+/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*|\*([^*]+)\*/g, '$1$2')
    .replace(/(^|[^\w])__?([^_]+?)__?(?=[^\w]|$)/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, '$1')
}

/** The ids a Markdown file's headings make, GitHub's way (repeats get -1, -2): Map(id → line). */
export function headingIds(md) {
  const ids = new Map()
  const seen = new Map()
  for (const { n, line } of outsideFences(md)) {
    const h = /^ {0,3}#{1,6}\s+(.*)$/.exec(line)
    if (!h) continue
    let id = slugify(headingText(h[1]))
    if (seen.has(id)) {
      let k = seen.get(id) + 1
      while (ids.has(`${id}-${k}`)) k++
      seen.set(id, k)
      id = `${id}-${k}`
    } else seen.set(id, 0)
    ids.set(id, n)
  }
  return ids
}

// A link to docs.slandr.dev (with a scheme, or bare with a path), and the old address under slandr.dev/docs
// (protocol-relative too; a host is any case)
const DOCS_LINK = /(?:(?:https?:)?\/\/docs\.slandr\.dev(?![\w.-])|(?<![\w./-])docs\.slandr\.dev(?=\/))((?:\$\{\{[^}\n]*\}\}|\$\{[^}\n]*\}|\{\{[^}\n]*\}\}|[^\s"'`<>()[\]{}\\|^;,])*)/gi
const OLD_LINK = /(?<![\w.-])slandr\.dev\/docs(?![\w.-])/gi

/** The checks, on the repository at root. Returns { problems: ['file:line: ...'], counts }. */
export function check(root) {
  const problems = []
  const counts = { appLinks: 0, appFiles: 0, filesRead: 0, anchors: 0, outside: 0, pages: 0, builtPages: 0, inlineScripts: 0, redirects: 0 }
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  const files = listFiles(root)
  const privates = privatePaths(root)
  const pages = readSite(root)
  if (!pages) return { problems: [`${DIST}: not built (pnpm docs:build first)`], counts }
  counts.builtPages = Object.keys(pages).length
  const fill = templates(version)
  // One link to docs.slandr.dev (its path, query and #id, as written at text[index]), against the built site
  const appLink = (file, text, index, written, consts) => {
    const at = `${file}:${lineAt(text, index)}`
    let link = written.replace(/[.,;:!?]+$/, '')
    // ${NAME} is a template or a string constant of the file; {{name}} (a catalog's) is a template only; a workflow's
    // ${{ ... }} and a printf's %s are never filled
    const plain = link.replace(/\$\{\{[^}]*\}\}/g, '')
    const unknown = [
      ...[...link.matchAll(/\$\{\{[^}]*\}\}/g)].map((t) => t[0]),
      ...[...plain.matchAll(/\$\{\s*([^}]*?)\s*\}/g)].filter((t) => !Object.hasOwn(fill, t[1]) && !(consts.has(t[1]) && !consts.get(t[1]).includes('${'))).map((t) => `\${${t[1]}}`),
      ...[...plain.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].filter((t) => !Object.hasOwn(fill, t[1])).map((t) => `{{${t[1]}}}`),
      ...[...plain.matchAll(/%(?![0-9A-Fa-f]{2})[-+# 0]*\d*(?:\.\d+)?[a-zA-Z]/g)].map((t) => t[0]),
    ]
    if (unknown.length) { problems.push(`${at}: ${HOST}${link} has an unknown template ${unknown[0]}: this check fills only \${version}, a catalog's {{version}} and \${NAME} for a string constant of the file, and any other is added to it on purpose (${CONVENTION})`); return }
    link = link.replace(/\$\{\s*([^}]*?)\s*\}/g, (_, t) => (Object.hasOwn(fill, t) ? fill[t] : consts.get(t))).replace(/\{\{\s*([^}]*?)\s*\}\}/g, (_, t) => fill[t])
    if (link.endsWith('#')) { problems.push(`${at}: ${HOST}${link} ends in #: an anchor this check can't read (${CONVENTION})`); return }
    const [p, ...rest] = link.split('#')
    const anchor = rest.length ? decode(rest.join('#')) : ''
    const page = findPage(pages, p)
    if (!page) {
      const release = /^\/?releases\/(\d+\.\d+\.\d+[^/?#]*)$/.exec(p)
      problems.push(release
        ? `${at}: ${HOST}${link} is no page: write docs/releases/${release[1]}.md (the release commit adds it with the version) and list it in docs/index.md`
        : `${at}: ${HOST}${link} is no page (looked for ${p.replace(/^\/+/, '').replace(/[?].*$/, '') || 'index'}.html and its index.html in ${DIST})`)
      return
    }
    if (anchor && !pages[page].ids.has(anchor)) problems.push(`${at}: ${HOST}${link}: ${sourceOf(page)} has no #${anchor}`)
  }

  // 0. the build is newer than every file under docs/ it's built from (README.md isn't a page)
  const builtAt = fs.statSync(path.join(root, DIST, Object.hasOwn(pages, 'index.html') ? 'index.html' : Object.keys(pages)[0] ?? '.')).mtimeMs
  const newer = files.filter((f) => f.startsWith('docs/') && f !== 'docs/README.md' && !/^docs\/\.vitepress\/(dist|cache)\//.test(f) && !/(^|\/)node_modules\//.test(f)).find((f) => fs.statSync(path.join(root, f)).mtimeMs > builtAt)
  if (newer) problems.push(`${newer}:1: changed after the site was built, so this check would read the old pages: pnpm docs:build again`)

  // 1. links to docs.slandr.dev outside docs/
  for (const file of appSources(files, privates)) {
    const buf = fs.readFileSync(path.join(root, file))
    if (buf.subarray(0, 8192).includes(0)) continue
    const text = file.endsWith('.json') ? jsonText(buf.toString('utf8')) : buf.toString('utf8')
    counts.filesRead++
    let found = 0
    const js = JS_FILE.test(file), go = file.endsWith('.go'), shell = isShell(file, text)
    // Joins and constants are read in code only (JavaScript and TypeScript, Go, shell scripts): in any other file a
    // link ends where its characters do, and nothing after a closing quote is read
    const code = js || go || shell
    const lex = js || go ? lexCode(text, go) : null
    const pairOf = new Map(lex?.pairs ?? [])
    // the innermost block holding text[i] (a shell script's are all the file's)
    const scopeOf = (i) => { let s = TOP; if (lex) for (const p of lex.pairs) if (p[0] < i && i < p[1] && p[0] > s[0]) s = p; return s }
    // A name's bindings: a string constant (value), another name for a docs constant, and for a docs constant's name
    // anything else that declares it (a parameter, another variable: value undefined), each in the block it's in
    const bindings = new Map()
    const bind = (name, value, index, scope = shell ? TOP : scopeOf(index)) => {
      const b = { value, index, line: lineAt(text, index), scope }
      if (!bindings.has(name)) bindings.set(name, [])
      bindings.get(name).push(b)
      return b
    }
    // The binding text[i] reads a name by: the innermost block's; in one block the last one before i (a block's is
    // read from its definition on; a file's own in the whole file, the first if none is before i)
    const bindingAt = (name, i) => {
      let best
      for (const b of bindings.get(name) ?? []) {
        if (!(b.scope[0] < i && i < b.scope[1]) || (b.scope !== TOP && b.index > i)) continue
        if (!best || b.scope[0] > best.scope[0]) best = b
        else if (b.scope[0] === best.scope[0] && (b.index <= i ? best.index > i || b.index > best.index : best.index > i && b.index < best.index)) best = b
      }
      return best
    }
    const valueAt = (name, i) => bindingAt(name, i)?.value
    const constsAt = (i) => ({ has: (k) => valueAt(k, i) !== undefined, get: (k) => valueAt(k, i) })
    const isDocs = (v) => DOCS_START.test(v ?? '')
    // the file's string constants (Go's const ( ... ) blocks too, and a shell script's variables)
    const defs = !code ? [] : [...text.matchAll(STRING_CONST)].map((c) => ({ name: c[2], value: c[3] ?? c[4] ?? c[5], index: c.index, at: c.index + c[0].search(/\b(?:const|let|var)\b/), exported: (js && !!c[1]) || (go && /^[A-Z]/.test(c[2])) }))
    if (go) {
      for (const b of text.matchAll(/\b(?:const|var)[ \t]*\(([^)]*)\)/g)) {
        for (const m of b[1].matchAll(/^[ \t]*([A-Za-z_]\w*)(?:[ \t]+[\w.]+)?[ \t]*=[ \t]*(?:"([^"\n]*)"|`([^`\n]*)`)/gm)) {
          const index = b.index + b[0].indexOf('(') + 1 + m.index + m[0].search(/\S/)
          defs.push({ name: m[1], value: m[2] ?? m[3], index, at: index, exported: /^[A-Z]/.test(m[1]) })
        }
      }
    }
    if (shell) defs.push(...[...text.matchAll(SHELL_VAR)].map((c) => ({ name: c[1], value: c[2] ?? c[3] ?? c[4], index: c.index + c[0].search(/\S/), exported: false })))
    defs.sort((a, b) => a.index - b.index)
    const declared = new Set(defs.map((d) => d.at))
    for (const d of defs) {
      let value = d.value
      // a shell default, NAME="${OTHER:-$NAME}", is read as the NAME it falls back to
      const fallback = shell && /^\$\{\w+:?[-=](?:\$(\w+)|\$\{(\w+)\})\}$/.exec(value)
      if (fallback && (fallback[1] ?? fallback[2]) === d.name && bindingAt(d.name, d.index)) value = valueAt(d.name, d.index)
      const scope = shell ? TOP : scopeOf(d.index)
      const same = (bindings.get(d.name) ?? []).find((b) => b.scope[0] === scope[0] && b.value !== undefined && b.value !== value && (isDocs(b.value) || isDocs(value)))
      if (same) problems.push(`${file}:${lineAt(text, d.index)}: ${d.name} is defined again here with another value, one of them a docs link (line ${same.line}): this check reads a constant by its name in the block it's in, so give each its own`)
      bind(d.name, value, d.index, scope)
      if (d.exported && isDocs(value)) problems.push(`${file}:${lineAt(text, d.index)}: ${d.name} is exported and holds a docs link: keep a docs link in the file that uses it, or export a function that returns the whole link (this check reads a constant only in its own file)`)
    }
    // another name for a docs constant (const LINK = GUIDE) is read as that constant
    if (js || go) {
      for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*([A-Za-z_$][\w$]*)\s*(?=[;,)\n]|$)/g)) {
        const v = valueAt(m[2], m.index)
        if (isDocs(v)) { bind(m[1], v, m.index); declared.add(m.index) }
      }
    }
    const docsNames = [...bindings].filter(([, bs]) => bs.some((b) => isDocs(b.value))).map(([k]) => k)
    // a parameter or a variable with a docs constant's name hides it where it's declared
    if (lex?.balanced && docsNames.length) {
      const names = new Set(docsNames)
      const hide = (list, at, scope) => { for (const k of declaredNames(list, go)) if (names.has(k)) bind(k, undefined, at, scope) }
      const body = (from) => { const o = text.slice(from).search(/\S/); return o >= 0 && text[from + o] === '{' && pairOf.has(from + o) ? [from + o, pairOf.get(from + o)] : null }
      if (go) {
        for (const m of text.matchAll(/\bfunc\b([^{\n]*)\{/g)) {
          const open = m.index + m[0].length - 1
          if (pairOf.has(open) && !inQuoted(lex, m.index)) for (const g of m[1].matchAll(/\(([^()]*)\)/g)) hide(g[1], m.index, [open, pairOf.get(open)])
        }
        for (const m of text.matchAll(/([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*)[ \t]*:=/g)) if (!inQuoted(lex, m.index)) hide(m[1], m.index, scopeOf(m.index))
        for (const m of text.matchAll(/\bvar[ \t]+([A-Za-z_]\w*)/g)) if (!declared.has(m.index) && !inQuoted(lex, m.index)) hide(m[1], m.index, scopeOf(m.index))
      } else {
        // function f(a, b) { ... }, a method's m(a) { ... }, catch (e) { ... }
        for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
          if (NOT_FUNCTIONS.has(m[1]) || inQuoted(lex, m.index)) continue
          const open = m.index + m[0].length - 1, close = closeParen(text, open)
          if (close < 0) continue
          const after = /^\s*(?::[^{};=]*)?(?=\{)/.exec(text.slice(close + 1, close + 300))
          const b = after && body(close + 1 + after[0].length)
          if (b) hide(text.slice(open + 1, close), m.index, b)
        }
        const conciseEnd = (j) => {
          let depth = 0, seen = false
          for (; j < text.length; j++) {
            const c = text[j]
            if (inQuoted(lex, j)) { seen = true; continue }
            if (c === '\n') { if (seen) return j; continue }
            if (/\S/.test(c)) seen = true
            if ('([{'.includes(c)) depth++
            else if (')]}'.includes(c)) { if (--depth < 0) return j }
            else if ((c === ';' || c === ',') && depth === 0) return j
          }
          return j
        }
        // (a, b) => ..., a => ...: the block after it, or a body without braces to the ; , ) ] or } that ends it, or its
        // line's end (the next line's, when nothing follows => on its own)
        for (const m of text.matchAll(/=>/g)) {
          if (inQuoted(lex, m.index)) continue
          const before = text.slice(0, m.index).trimEnd()
          let list, at
          if (before.endsWith(')')) { const open = openParen(text, before.length - 1); if (open < 0) continue; list = text.slice(open + 1, before.length - 1); at = open }
          else { const id = /[A-Za-z_$][\w$]*$/.exec(before); if (!id) continue; list = id[0]; at = id.index }
          hide(list, at, body(m.index + 2) ?? [m.index, conciseEnd(m.index + 2)])
        }
        // const name = ..., let { name } = ..., for (const name of ...) { ... }
        for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*|\{[^}]*\}|\[[^\]]*\])/g)) {
          if (declared.has(m.index) || inQuoted(lex, m.index)) continue
          const loop = /\bfor\s*(?:await\s*)?\(\s*$/.exec(text.slice(Math.max(0, m.index - 20), m.index))
          if (loop) {
            const open = text.lastIndexOf('(', m.index), close = closeParen(text, open)
            const b = close >= 0 && body(close + 1)
            if (b) hide(m[1], m.index, b)
          } else hide(m[1], m.index, scopeOf(m.index))
        }
      }
    }
    // a docs link where this check can't follow it: exported, or a property of an object (in JavaScript or TypeScript)
    if (js) {
      const docsConsts = new Set(docsNames)
      const exported = (at, what) => problems.push(`${file}:${lineAt(text, at)}: ${what} is exported: keep a docs link in the file that uses it, or export a function that returns the whole link (this check reads a constant only in its own file)`)
      for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
        const name = m[1].split(',').map((x) => x.trim().split(/\s+/)[0]).find((x) => docsConsts.has(x))
        if (name) exported(m.index, name)
      }
      for (const m of text.matchAll(/\bexport\s+default\s+([A-Za-z_$][\w$]*)(?![\w$])/g)) if (docsConsts.has(m[1])) exported(m.index, m[1])
      for (const m of text.matchAll(/\b(?:export\s+default|(?:module\.)?exports(?:\.[\w$]+)?\s*=)\s*['"`](?:https?:)?\/\/docs\.slandr\.dev(?![\w.-])/gi)) exported(m.index, 'a docs link')
      for (const m of text.matchAll(/(?:^|[{,])[ \t]*([A-Za-z_$][\w$]*|'[^'\n]*'|"[^"\n]*")[ \t]*:[ \t]*['"`](?:https?:)?\/\/docs\.slandr\.dev(?![\w.-])/gim)) {
        const key = m.index + m[0].indexOf(m[1])
        // a key: value in a string's or a template's text (a CLI's help) isn't an object's
        if (inQuoted(lex, key + m[1].length + text.slice(key + m[1].length).indexOf(':'))) continue
        problems.push(`${file}:${lineAt(text, key)}: a docs link is the property ${m[1]} of an object, which this check doesn't follow to where it's used: keep the link in a constant of the file and use the constant ({ ${m[1]}: GUIDE }), which is read where it's defined (scripts/check-docs.mjs's header)`)
      }
    }
    // Is text[index] in a comment? A line's // (not a scheme's), a /* left open on it, a line of a block comment, or
    // outside JavaScript a # after a space. Only a join is skipped there: a link in a comment is read as any other.
    const inComment = (index) => {
      const before = text.slice(text.lastIndexOf('\n', index - 1) + 1, index)
      return /(^|[^:\\])\/\/|^\s*\*|\/\*(?![\s\S]*\*\/)/.test(before) || (!js && /(^|\s)#/.test(before))
    }
    // What's joined to a link where its string, template or constant ends, at text[i]: { add, bad }. A string or a
    // constant is added as far as a link reaches into it ('See ' + G + ' now' adds nothing), and the next join is read
    // only when it was all link; anything else joined is bad.
    const joined = (i) => {
      let add = ''
      for (;;) {
        const m = JOIN.exec(text.slice(i, i + 1000))
        if (!m) return { add }
        if (m[5] !== undefined) return { add, bad: `.${m[5]}(...)` }
        const named = m[3] !== undefined ? valueAt(m[3], i) : undefined
        if (m[4] !== undefined || (m[3] !== undefined && named === undefined)) return { add, bad: m[4] ?? m[3] }
        const piece = m[2] ?? named
        const reach = LINK_PREFIX.exec(piece)[0]
        add += reach
        if (reach !== piece) return { add }
        i += m[0].length
      }
    }
    // A link read to text[end], and what's joined there: in code, unless it's in a comment or the quote at text[quote]
    // doesn't close a string (a quote in a template's text). what names a constant used alone (`${NAME}` with nothing
    // after it): read only when something is joined; b is that constant's binding, named in the problem.
    const read = (index, link, end, what, b, quote) => {
      const j = !code || inComment(index) || (lex && quote !== undefined && !lex.closers.has(quote)) ? { add: '' } : joined(end)
      if (j.bad !== undefined) { found++; problems.push(`${file}:${lineAt(text, index)}: ${what ?? HOST + link}${j.add ? ` + ${j.add}` : ''}${j.bad.startsWith('.') ? '' : ' + '}${j.bad}: a docs link finished by something this check can't read (${CONVENTION})${b ? `; ${what ?? `\${${b.name}}`} is the docs constant at line ${b.line}` : ''}`); return }
      if (what === undefined || j.add) { found++; appLink(file, text, index, link + j.add, constsAt(index)) }
    }
    for (const m of text.matchAll(OLD_LINK)) problems.push(`${file}:${lineAt(text, m.index)}: slandr.dev/docs is the old address: use docs.slandr.dev`)
    // a link written out; when a quote closes it, what's joined after
    for (const m of text.matchAll(DOCS_LINK)) {
      const end = m.index + m[0].length
      if (/['"`]/.test(text[end] ?? '')) read(m.index, m[1], end + 1, undefined, null, end)
      else { found++; appLink(file, text, m.index, m[1], constsAt(m.index)) }
    }
    // a docs link kept in a constant, finished where it's used (where the name is the constant's: see bindingAt)
    for (const name of docsNames) {
      const n = name.replace(/\$/g, '\\$')
      const docsAt = (i) => { const b = bindingAt(name, i); return b && isDocs(b.value) ? { ...b, name } : null }
      // `${NAME}...` (and a shell's "${NAME}..." or $NAME...), then what's joined where the quote closes
      const uses = [...text.matchAll(new RegExp(`\\$\\{\\s*${n}\\s*\\}(${LINK_CHARS})`, 'g'))]
      if (shell) uses.push(...text.matchAll(new RegExp(`(?<![\\w$\\\\])\\$${n}(?!\\w)(${LINK_CHARS})`, 'g')))
      for (const u of uses) {
        const b = docsAt(u.index)
        if (!b) continue
        const base = b.value.replace(DOCS_START, '')
        const end = u.index + u[0].length
        if (/['"`]/.test(text[end] ?? '')) read(u.index, base + u[1], end + 1, u[1] ? undefined : name, b, end)
        else if (u[1]) { found++; appLink(file, text, u.index, base + u[1], constsAt(u.index)) }
      }
      // NAME + ... and NAME.concat(...) (or any method)
      for (const u of text.matchAll(new RegExp(`(?<![\\w$.])${n}(?![\\w$])`, 'g'))) {
        const end = u.index + u[0].length
        if (inComment(u.index) || !JOIN.test(text.slice(end, end + 1000))) continue
        const b = docsAt(u.index)
        if (b) read(u.index, b.value.replace(DOCS_START, ''), end, name, b)
      }
    }
    // new URL('page#id', 'https://docs.slandr.dev' or a constant holding it)
    for (const u of text.matchAll(/new\s+URL\(\s*(?:(['"`])([^'"`\n]*)\1|([^,()]+?))\s*,\s*(?:(['"`])([^'"`\n]*)\4|([A-Za-z_$][\w$]*))\s*\)/g)) {
      const base = u[5] ?? valueAt(u[6], u.index)
      if (base === undefined || !DOCS_START.test(base)) continue
      found++
      if (u[3] !== undefined) { problems.push(`${file}:${lineAt(text, u.index)}: new URL(${u[3].trim()}, ...): a docs link this check can't read (write the path as a string)`); continue }
      let url
      try { url = new URL(u[2], base.replace(DOCS_START, `https://${HOST}`)) } catch { problems.push(`${file}:${lineAt(text, u.index)}: new URL(${u[1]}${u[2]}${u[1]}, ...) isn't an address`); continue }
      if (url.host.toLowerCase() === HOST) appLink(file, text, u.index, url.pathname + url.search + url.hash, constsAt(u.index))
    }
    if (found) { counts.appLinks += found; counts.appFiles++ }
  }

  // 2. links between and within the built pages (the nav and the sidebar are in each), anchors or not
  const sources = new Map() // 'admins/storage.html' → the page's Markdown, for naming lines
  const sourceText = (file) => {
    if (!sources.has(file)) { const s = path.join(root, sourceOf(file)); sources.set(file, fs.existsSync(s) ? fs.readFileSync(s, 'utf8') : null) }
    return sources.get(file)
  }
  const broken = new Map() // a problem without its place → [the first place, how many pages]
  const brokenLink = (at, what) => { const b = broken.get(what); if (b) b[1]++; else broken.set(what, [at, 1]) }
  const isFile = (p) => { const f = path.join(root, DIST, decode(p)); return !p.endsWith('/') && fs.existsSync(f) && fs.statSync(f).isFile() }
  for (const [file, { text }] of Object.entries(pages)) {
    const seen = new Set()
    for (const m of text.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)) {
      const href = entities(m[1])
      if (seen.has(href)) continue
      let url
      try { url = new URL(href, `https://${HOST}${urlOf(file)}`) } catch { continue }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      if (url.host !== HOST) continue
      seen.add(href)
      counts.anchors++
      const id = decode(url.hash.slice(1))
      const target = findPage(pages, url.pathname)
      const md = sourceText(file)
      const lines = md?.split('\n')
      const srcLine = lines?.findIndex((l) => (id ? l.includes(`#${id}`) || l.includes(url.hash) : l.includes(`(${href})`) || l.includes(`](${href}`)))
      const at = md && srcLine >= 0 ? `${sourceOf(file)}:${srcLine + 1}` : `${DIST}/${file}:${lineAt(text, m.index)}`
      if (!target) { if (id || !isFile(url.pathname)) brokenLink(at, `${href} is no page${id ? '' : ' or file'} of the site (looked for ${url.pathname.replace(/^\/+/, '') || 'index'}.html and its index.html in ${DIST})`) }
      else if (id && !pages[target].ids.has(id)) brokenLink(at, `${href}: ${sourceOf(target)} has no #${id}`)
    }
  }
  // a link in the nav or the sidebar is in every page: said once
  for (const [what, [at, n]] of broken) problems.push(`${at}: ${what}${n > 1 ? ` (and in ${n - 1} more built pages: the nav and sidebar are in each, from docs/.vitepress/config.mjs and docs/index.md)` : ''}`)

  // The pages: every .md under docs/ but its README (VitePress's srcExclude), .vitepress/ and public/
  const docPages = files.filter((f) => /^docs\/.+\.md$/.test(f) && f !== 'docs/README.md' && !/^docs\/(\.vitepress|public)\//.test(f) && !/(^|\/)node_modules\//.test(f))
  counts.pages = docPages.length
  const has = new Set(files)

  // 3. links that leave docs/
  for (const page of docPages) {
    const md = fs.readFileSync(path.join(root, page), 'utf8')
    for (const { n, text } of proseLines(md)) {
      const links = [...text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g), ...text.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/g)]
      for (const m of links) {
        const href = m[1]
        if (/^[a-z][a-z0-9+.-]*:|^#|^\//i.test(href)) continue
        const [p, ...rest] = href.split('#')
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(page), decode(p)))
        if (target.startsWith('docs/') || target === 'docs') continue
        counts.outside++
        const at = `${page}:${n}`
        if (target.startsWith('../')) { problems.push(`${at}: ${href} leaves the repository`); continue }
        const own = inPrivate(privates, target)
        if (own) { problems.push(`${at}: ${href} is in ${own}, which the docs can't link: they're public and it isn't`); continue }
        const full = path.join(root, target)
        const isDir = fs.existsSync(full) && fs.statSync(full).isDirectory()
        if (!has.has(target) && !isDir) { problems.push(`${at}: ${href}: there's no ${target} in the repository`); continue }
        const anchor = rest.length ? decode(rest.join('#')) : ''
        const mdFile = isDir ? `${target.replace(/\/$/, '')}/README.md` : target
        if (anchor && mdFile.endsWith('.md') && has.has(mdFile) && !headingIds(fs.readFileSync(path.join(root, mdFile), 'utf8')).has(anchor)) {
          problems.push(`${at}: ${href}: no heading in ${mdFile} makes #${anchor}`)
        }
      }
    }
  }

  // 4. every page is in index.md's lists (the sidebar: docs/.vitepress/config.mjs reads them the same way)
  const indexMd = path.join(root, 'docs/index.md')
  const listed = new Set()
  if (fs.existsSync(indexMd)) {
    let group = false
    for (const line of fs.readFileSync(indexMd, 'utf8').split('\n')) {
      if (/^## (.+)$/.test(line)) { group = true; continue }
      const item = /^- \[([^\]]+)\]\(([^)#\s]+\.md)\)/.exec(line)
      if (item && group) listed.add(path.posix.normalize(`docs/${item[2]}`))
    }
  }
  for (const page of docPages) {
    if (page !== 'docs/index.md' && !listed.has(page)) problems.push(`${page}:1: isn't in docs/index.md's lists, so it has no place in the sidebar: add a "- [Title](${page.slice(5)}) — ..." line under its group`)
  }

  // 5. {{ in prose
  for (const page of docPages) {
    for (const { n, text } of proseLines(fs.readFileSync(path.join(root, page), 'utf8'))) {
      if (text.includes('{{')) problems.push(`${page}:${n}: "{{" outside code: Vue reads it as its own and the page shows nothing there; put it in \`inline code\``)
    }
  }

  // 6. one id twice in a page, or a heading's id VitePress uses itself
  for (const [file, { ids, headings }] of Object.entries(pages)) {
    const md = sourceText(file)
    const hIds = md ? headingIds(md) : new Map()
    const at = (id, line) => (hIds.has(id) ? `${sourceOf(file)}:${hIds.get(id)}` : `${DIST}/${file}:${line}`)
    for (const [id, lines] of ids) {
      if (lines.length > 1) problems.push(`${at(id, lines[1])}: the id "${id}" is in ${DIST}/${file} ${lines.length} times`)
      else if (headings.has(id) && VITEPRESS_IDS.has(id)) problems.push(`${at(id, lines[0])}: the heading's id "${id}" is one VitePress uses itself: reword the heading`)
    }
  }

  // 7. the inline scripts against the CSP in _headers
  const headersFile = path.join(root, DIST, '_headers')
  let allowed = null
  if (!fs.existsSync(headersFile)) problems.push(`${DIST}/_headers: missing (docs/.vitepress/config.mjs writes it at the end of pnpm docs:build)`)
  else {
    let block = null, cspAt = 0
    fs.readFileSync(headersFile, 'utf8').split('\n').forEach((line, i) => {
      if (/^\S/.test(line) && !line.startsWith('#')) block = line.trim()
      const h = /^\s+Content-Security-Policy:\s*(.*)$/i.exec(line)
      if (h && block === '/*') {
        cspAt = i + 1
        const scriptSrc = h[1].split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0].toLowerCase() === 'script-src')
        allowed = new Set((scriptSrc ?? []).filter((t) => /^'sha256-[A-Za-z0-9+/]+=*'$/.test(t)).map((t) => t.slice(8, -1)))
        // the whole line, its indent and name too, as Cloudflare counts it
        if (line.length > 2000) problems.push(`${DIST}/_headers:${cspAt}: the Content-Security-Policy's line is ${line.length} characters, over the 2,000 Cloudflare reads in one line of _headers`)
      }
    })
    if (!allowed) problems.push(`${DIST}/_headers: no Content-Security-Policy for /*`)
  }
  for (const [file, { text }] of Object.entries(pages)) {
    for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      if (/\ssrc\s*=/i.test(m[1])) continue
      counts.inlineScripts++
      const hash = crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')
      const id = /\sid="([^"]*)"/.exec(m[1])?.[1]
      if (allowed && !allowed.has(hash)) problems.push(`${DIST}/${file}:${lineAt(text, m.index)}: an inline <script${id ? ` id="${id}"` : ''}> whose hash 'sha256-${hash}' isn't in _headers' script-src, so the browser won't run it (the build writes _headers: build again, or make it a file)`)
    }
    for (const m of text.matchAll(/<[a-zA-Z][\w-]*\b[^>]*?\s(on[a-z]+)\s*=/g)) problems.push(`${DIST}/${file}:${lineAt(text, m.index)}: an inline event handler (${m[1]}=), which the CSP blocks`)
    for (const m of text.matchAll(/\s(?:href|src|action)\s*=\s*["']?\s*javascript:/gi)) problems.push(`${DIST}/${file}:${lineAt(text, m.index)}: a javascript: link, which the CSP blocks`)
  }

  // 8. _redirects: portable lines, from no page, to a page and anchor that exist
  const redirectsFile = path.join(root, DIST, '_redirects')
  const redirectsSource = fs.existsSync(path.join(root, 'docs/public/_redirects')) ? 'docs/public/_redirects' : `${DIST}/_redirects`
  if (!fs.existsSync(redirectsFile)) problems.push(`${DIST}/_redirects: missing (it's docs/public/_redirects, copied by the build)`)
  else {
    fs.readFileSync(redirectsFile, 'utf8').split('\n').forEach((raw, i) => {
      const line = raw.trim()
      if (!line || line.startsWith('#')) return
      const at = `${redirectsSource}:${i + 1}`
      const f = line.split(/\s+/)
      if (f.length < 2 || f.length > 3 || (f[2] && !/^(301|302|303|307|308)$/.test(f[2]))) { problems.push(`${at}: "${line}" isn't "from to [301|302|303|307|308]": only plain redirects read the same on every host`); return }
      const [from, to] = f
      if (/[*:]/.test(from) || /[*]|\/:[\w]/.test(to.replace(/^https?:\/\//, ''))) { problems.push(`${at}: ${line}: a placeholder or splat, which this check can't follow`); return }
      if (!from.startsWith('/')) { problems.push(`${at}: ${from} isn't a path on the site`); return }
      counts.redirects++
      if (findPage(pages, from)) problems.push(`${at}: ${from} is a page (${findPage(pages, from)}): hosts differ on whether the page or the redirect wins`)
      let target
      try { target = new URL(to, `https://${HOST}/`) } catch { problems.push(`${at}: ${to} isn't an address`); return }
      if (target.host !== HOST) return
      const page = findPage(pages, target.pathname)
      const anchor = decode(target.hash.slice(1))
      if (!page) problems.push(`${at}: ${to} is no page (looked for ${target.pathname.replace(/^\/+/, '') || 'index'}.html and its index.html in ${DIST})`)
      else if (anchor && !pages[page].ids.has(anchor)) problems.push(`${at}: ${to}: ${sourceOf(page)} has no #${anchor}`)
    })
  }
  return { problems, counts }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
  const { problems, counts } = check(root)
  if (problems.length) {
    for (const p of problems) console.error(p)
    console.error(`\n${problems.length} problem(s) in the docs (scripts/check-docs.mjs says what each case checks; docs/README.md, "The site", says the rules).`)
    process.exit(1)
  }
  console.log(`Docs checked: ${counts.appLinks} links to ${HOST} in ${counts.appFiles} files (of ${counts.filesRead} read) name a page and anchor that exist; ${counts.anchors} links to the site in ${counts.builtPages} built pages land; ${counts.outside} links out of docs/ name a file and heading that exist; all ${counts.pages} pages are in index.md; no "{{" in prose; no id twice in a page, and none of VitePress's own; ${counts.inlineScripts} inline scripts, each allowed by its hash in _headers' CSP; ${counts.redirects} redirects in _redirects land.`)
}
