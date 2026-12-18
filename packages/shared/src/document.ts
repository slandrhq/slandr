import { parseInline, type Inline } from './markdown.js'

/*
 * Document Markdown (0.7.2): for writing that lasts, like About <instance>
 * (and pages channels later). Everything chat Markdown has, plus
 *
 *   # headings (to ####)   ---   | tables |   - [ ] task lists
 *   [text](https://… or /a/path in the app or mailto:…)
 *   ![what it shows](a picture uploaded to the page)
 *
 * Like chat it's parsed into a tree the client draws as elements: no raw
 * HTML, so a page can't run scripts or style itself out of the app. Pictures
 * and files come only from the instance's own uploads (0.9.6, pages).
 */

export type ListItem = { children: Inline[]; checked?: boolean }
export type TableAlign = 'left' | 'center' | 'right' | null

export type DocBlock =
  | { t: 'heading'; level: 1 | 2 | 3 | 4; children: Inline[] }
  | { t: 'paragraph'; children: Inline[] }
  | { t: 'code'; text: string; lang?: string }
  | { t: 'quote'; children: DocBlock[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'rule' }
  | { t: 'table'; align: TableAlign[]; head: Inline[][]; rows: Inline[][][] }

const FENCE = /^\s*```/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const BULLET = /^ {0,3}[-*+][ \t]+(.*)$/
const NUMBERED = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/
const QUOTE = /^ {0,3}>[ \t]?(.*)$/
const TASK = /^\[([ xX])\][ \t]+(.*)$/
const CONTINUATION = /^(?: {2,}|\t)(\S.*)$/
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

const inline = (text: string) => parseInline(text, { doc: true })

/** Splits a table row on its pipes (a backslash keeps a pipe in the cell). */
function cells(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  return row.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

/** A whole document, as blocks. */
export function parseDocument(content: string): DocBlock[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: DocBlock[] = []
  let para: string[] = []
  const flush = () => {
    const text = para.join('\n').trim()
    if (text) blocks.push({ t: 'paragraph', children: inline(text) })
    para = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) { flush(); continue }

    if (FENCE.test(line)) {
      flush()
      const after = line.replace(/^\s*```/, '').trim()
      const lang = /^[A-Za-z0-9_+#-]{1,20}$/.test(after) ? after : undefined
      const body: string[] = []
      let j = i + 1
      for (; j < lines.length && !FENCE.test(lines[j]); j++) body.push(lines[j])
      blocks.push({ t: 'code', text: body.join('\n'), ...(lang ? { lang } : {}) })
      i = j
      continue
    }

    const heading = line.match(HEADING)
    if (heading) {
      flush()
      blocks.push({ t: 'heading', level: Math.min(heading[1].length, 4) as 1 | 2 | 3 | 4, children: inline(heading[2]) })
      continue
    }

    if (RULE.test(line)) {
      flush()
      blocks.push({ t: 'rule' })
      continue
    }

    if (QUOTE.test(line)) {
      flush()
      const quoted: string[] = []
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quoted.push(lines[i].match(QUOTE)![1])
      i--
      blocks.push({ t: 'quote', children: parseDocument(quoted.join('\n')) })
      continue
    }

    const bullet = line.match(BULLET)
    const numbered = line.match(NUMBERED)
    if (bullet || numbered) {
      flush()
      const ordered = !bullet
      const start = numbered ? Math.min(Number(numbered[1]), 1_000_000) : 1
      const texts: string[] = []
      let j = i
      for (; j < lines.length; j++) {
        const m = ordered ? lines[j].match(NUMBERED) : lines[j].match(BULLET)
        if (m) { texts.push(ordered ? m[2] : m[1]); continue }
        // An indented line carries on the item above (a nested list flattens into it).
        const more = lines[j].match(CONTINUATION)
        if (more && texts.length) {
          const nested = more[1].match(ordered ? NUMBERED : BULLET)
          if (nested) texts.push(ordered ? nested[2] : nested[1])
          else texts[texts.length - 1] += '\n' + more[1]
          continue
        }
        break
      }
      const items = texts.map((text): ListItem => {
        const task = ordered ? null : text.match(TASK)
        return task ? { children: inline(task[2]), checked: task[1] !== ' ' } : { children: inline(text) }
      })
      blocks.push({ t: 'list', ordered, start, items })
      i = j - 1
      continue
    }

    // A table: a row of cells, then a divider row (with :--: for alignment).
    if (line.includes('|') && i + 1 < lines.length && TABLE_DIVIDER.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cells(line)
      const divider = cells(lines[i + 1])
      if (divider.length === head.length) {
        flush()
        const align = divider.map((d): TableAlign => {
          const left = d.startsWith(':'), right = d.endsWith(':')
          return left && right ? 'center' : right ? 'right' : left ? 'left' : null
        })
        const rows: Inline[][][] = []
        let j = i + 2
        for (; j < lines.length && lines[j].trim() && lines[j].includes('|'); j++) {
          const row = cells(lines[j])
          rows.push(head.map((_, k) => inline(row[k] ?? '')))
        }
        blocks.push({ t: 'table', align, head: head.map(inline), rows })
        i = j - 1
        continue
      }
    }

    para.push(line)
  }
  flush()
  return blocks
}
