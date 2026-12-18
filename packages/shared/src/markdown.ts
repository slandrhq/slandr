import { MENTION_PATTERN, ROLE_MENTION_PATTERN } from './schemas/mention.js'
import { CUSTOM_EMOJI_PATTERN } from './schemas/emoji.js'
import { isAppPath } from './appPath.js'

/*
 * Chat Markdown (0.3.0): the small set of formatting people expect in chat,
 * parsed into a tree the client draws as elements (never as HTML).
 *
 *   **bold**  *italic* _italic_  ~~strike~~  `code`  ||spoiler||
 *   ```code block```   > quote   - bullet   1. numbered
 *
 * Links (http and https only) and mentions (<@id>) are found inline. No
 * headings, tables, images or [text](url) links: a link always shows where
 * it goes. Messages stay plain text in the database; this runs on display.
 */

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  // kind (0.7.5): absent for a person; @everyone, @here, or a role (id is the role's)
  | { t: 'mention'; id: string; kind?: 'everyone' | 'here' | 'role' }
  // image (0.9.6, documents only): ![text](a file uploaded to a page), drawn as the picture
  | { t: 'link'; href: string; text: string; image?: true }
  // A server's own emoji (0.7.7): <:name:id>, drawn from the server's list; a deleted one shows as :name:
  | { t: 'emoji'; id: string; name: string }
  | { t: 'bold' | 'italic' | 'strike' | 'spoiler'; children: Inline[] }

export type Block =
  | { t: 'paragraph'; children: Inline[] }
  | { t: 'code'; text: string; lang?: string }
  | { t: 'quote'; children: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: Inline[][] }

const FENCE = /^\s*```/
const BULLET = /^\s*[-*+]\s+(.*)$/
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(.*)$/
const QUOTE = /^>(?:[ \t](.*))?$/

/** The whole message, as blocks. */
export function parseMarkdown(content: string): Block[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) blocks.push({ t: 'paragraph', children: parseInline(para.join('\n')) })
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (FENCE.test(line)) {
      const after = line.replace(/^\s*```/, '')
      // One line: ```some code```
      const oneLine = after.match(/^(.*?)```\s*$/)
      if (oneLine && oneLine[1].length > 0) {
        flush()
        blocks.push({ t: 'code', text: oneLine[1] })
        continue
      }
      // Fenced: ``` [lang] … ``` (an unclosed fence runs to the end)
      const lang = /^[A-Za-z0-9_+#-]{1,20}$/.test(after.trim()) ? after.trim() : undefined
      const body: string[] = lang || after.trim() === '' ? [] : [after]
      let j = i + 1
      for (; j < lines.length; j++) {
        const close = lines[j].match(/^(.*?)```\s*$/)
        if (close) { if (close[1]) body.push(close[1]); break }
        body.push(lines[j])
      }
      flush()
      blocks.push({ t: 'code', text: body.join('\n'), ...(lang ? { lang } : {}) })
      i = j
      continue
    }
    const quote = line.match(QUOTE)
    if (quote) {
      flush()
      const quoted = [quote[1] ?? '']
      while (i + 1 < lines.length && QUOTE.test(lines[i + 1])) quoted.push(lines[++i].match(QUOTE)![1] ?? '')
      blocks.push({ t: 'quote', children: parseInline(quoted.join('\n')) })
      continue
    }
    const bullet = line.match(BULLET)
    const numbered = line.match(NUMBERED)
    if (bullet || numbered) {
      flush()
      const ordered = !bullet
      const items: Inline[][] = []
      const start = numbered ? Math.min(Number(numbered[1]), 1_000_000) : 1
      let j = i
      for (; j < lines.length; j++) {
        const m = ordered ? lines[j].match(NUMBERED) : lines[j].match(BULLET)
        if (!m) break
        items.push(parseInline(ordered ? m[2] : m[1]))
      }
      blocks.push({ t: 'list', ordered, start, items })
      i = j - 1
      continue
    }
    para.push(line)
  }
  flush()
  // Blank lines around blocks are spacing, not paragraphs of their own.
  return blocks.filter((b) => !(b.t === 'paragraph' && b.children.every((c) => c.t === 'text' && !c.text.trim())))
    .map((b) => (b.t === 'paragraph' ? { t: 'paragraph', children: trimNewlines(b.children) } : b))
}

function trimNewlines(children: Inline[]): Inline[] {
  const out = children.slice()
  const first = out[0], last = out[out.length - 1]
  if (first?.t === 'text') out[0] = { t: 'text', text: first.text.replace(/^\n+/, '') }
  if (last?.t === 'text') out[out.length - 1] = { t: 'text', text: (out[out.length - 1] as { text: string }).text.replace(/\n+$/, '') }
  return out.filter((c) => !(c.t === 'text' && c.text === ''))
}

// Inline rules, tried at each position; the earliest match wins (ties: this order).
// Documents (document.ts) also take [text](link) links and leave mentions out.
export interface InlineOptions { doc?: boolean }
type Rule = { re: RegExp; make: (m: RegExpExecArray, o: InlineOptions) => Inline | null }
const ESCAPE: Rule = { re: /\\([\\`*_~|>#<-])/y, make: (m) => ({ t: 'text', text: m[1] }) }
const DOC_ESCAPE: Rule = { re: /\\([\\`*_~|>#<[\]()!-])/y, make: (m) => ({ t: 'text', text: m[1] }) }
const CODE: Rule = { re: /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/y, make: (m) => ({ t: 'code', text: m[2] }) }
const MENTION: Rule = { re: new RegExp(MENTION_PATTERN.source, 'y'), make: (m) => ({ t: 'mention', id: m[1] }) }
const GROUP_MENTION: Rule = { re: /<!(everyone|here)>/y, make: (m) => ({ t: 'mention', id: m[1], kind: m[1] as 'everyone' | 'here' }) }
const ROLE_MENTION: Rule = { re: new RegExp(ROLE_MENTION_PATTERN.source, 'y'), make: (m) => ({ t: 'mention', id: m[1], kind: 'role' }) }
const URL: Rule = { re: /https?:\/\/[^\s<>]+/y, make: (m) => link(m[0]) }
const CUSTOM_EMOJI: Rule = { re: new RegExp(CUSTOM_EMOJI_PATTERN.source, 'y'), make: (m) => ({ t: 'emoji', name: m[1], id: m[2] }) }
// [text](https://…), [text](/a/path/in/the/app) or [text](mailto:…)
const LABELED: Rule = {
  re: /\[([^\]\n]{1,300})\]\(((?:https?:\/\/|mailto:|\/)[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/y,
  // A path only when it's one in the app here (isAppPath): `//host` and `/\host` are other sites (0.10.0, S74).
  make: (m) => (m[2].startsWith('/') && !isAppPath(m[2]) ? null : { t: 'link', href: m[2], text: m[1] }),
}
// ![what it shows](/api/attachments/<id>/<name>): a picture uploaded to a page. Only this instance's own
// uploads: a picture from anywhere else would tell that site who read the page, so it stays text.
const IMAGE: Rule = {
  re: /!\[([^\]\n]{0,300})\]\((\/api\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^\s()/?#]+)\)/iy,
  make: (m) => ({ t: 'link', href: m[2], text: m[1], image: true }),
}
const STYLES: Rule[] = [
  { re: /\|\|([\s\S]+?)\|\|/y, make: (m, o) => ({ t: 'spoiler', children: parseInline(m[1], o) }) },
  { re: /\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*/y, make: (m, o) => ({ t: 'bold', children: parseInline(m[1], o) }) },
  { re: /~~(?!\s)([\s\S]+?)(?<!\s)~~/y, make: (m, o) => ({ t: 'strike', children: parseInline(m[1], o) }) },
  { re: /\*(?![\s*])([\s\S]+?)(?<![\s*])\*(?!\*)/y, make: (m, o) => ({ t: 'italic', children: parseInline(m[1], o) }) },
  // Underscores only at word edges, so snake_case stays as it is.
  { re: /(?<![\p{L}\p{N}_])_(?![\s_])([\s\S]+?)(?<![\s_])_(?![\p{L}\p{N}_])/uy, make: (m, o) => ({ t: 'italic', children: parseInline(m[1], o) }) },
]
const RULES: Rule[] = [ESCAPE, CODE, GROUP_MENTION, ROLE_MENTION, MENTION, CUSTOM_EMOJI, URL, ...STYLES]
const DOC_RULES: Rule[] = [DOC_ESCAPE, CODE, IMAGE, LABELED, URL, ...STYLES]
const STARTS = /[\\`<h|*~_]/g
const DOC_STARTS = /[\\`[!h|*~_]/g

/** A link, less trailing punctuation that belongs to the sentence (and unbalanced closing brackets). */
function link(raw: string): Inline | null {
  let url = raw
  for (;;) {
    const last = url[url.length - 1]
    if (/[.,;:!?'"]/.test(last)) { url = url.slice(0, -1); continue }
    if (last === ')' && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) { url = url.slice(0, -1); continue }
    break
  }
  if (!/^https?:\/\/[^/?#\s]+/.test(url)) return null
  return { t: 'link', href: url, text: url }
}

/** One stretch of text, as inline pieces. */
export function parseInline(text: string, opts: InlineOptions = {}): Inline[] {
  const rules = opts.doc ? DOC_RULES : RULES
  const starts = opts.doc ? DOC_STARTS : STARTS
  const out: Inline[] = []
  let plain = ''
  const push = (node: Inline) => {
    if (node.t === 'text') { plain += node.text; return }
    if (plain) { out.push({ t: 'text', text: plain }); plain = '' }
    out.push(node)
  }
  let i = 0
  while (i < text.length) {
    starts.lastIndex = i
    const next = starts.exec(text)
    if (!next) { plain += text.slice(i); break }
    if (next.index > i) { plain += text.slice(i, next.index); i = next.index }
    let matched = false
    for (const rule of rules) {
      rule.re.lastIndex = i
      const m = rule.re.exec(text)
      if (!m) continue
      const node = rule.make(m, opts)
      if (!node) continue
      // A bare link's trailing punctuation goes back into the text.
      const used = rule === URL && node.t === 'link' ? node.href.length : m[0].length
      push(node)
      i += used
      matched = true
      break
    }
    if (!matched) { plain += text[i]; i++ }
  }
  if (plain) out.push({ t: 'text', text: plain })
  return out
}

/** The text without its formatting (for notifications, previews and search snippets). */
export function markdownToPlain(content: string, name: (id: string, kind?: 'role') => string = () => 'someone'): string {
  const inline = (nodes: Inline[]): string => nodes.map((n) => {
    switch (n.t) {
      case 'text': case 'code': return n.text
      case 'mention': return n.kind === 'everyone' || n.kind === 'here' ? `@${n.kind}` : n.kind === 'role' ? `@${name(n.id, 'role')}` : `@${name(n.id)}`
      case 'link': return n.text
      case 'emoji': return `:${n.name}:`
      case 'spoiler': return '▒▒▒'
      default: return inline(n.children)
    }
  }).join('')
  return parseMarkdown(content).map((b) => {
    switch (b.t) {
      case 'paragraph': case 'quote': return inline(b.children)
      case 'code': return b.text
      case 'list': return b.items.map(inline).join(' · ')
    }
  }).join('\n')
}

/** Every link in a message, in order (link previews, "has: link"). */
export function linksIn(content: string): string[] {
  const found: string[] = []
  const walk = (nodes: Inline[]) => nodes.forEach((n) => {
    if (n.t === 'link') found.push(n.href)
    else if ('children' in n) walk(n.children)
  })
  for (const b of parseMarkdown(content)) {
    if (b.t === 'paragraph' || b.t === 'quote') walk(b.children)
    else if (b.t === 'list') b.items.forEach(walk)
  }
  return found
}
