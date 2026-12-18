import type { ThemeCodeKind } from '@slandr/interface'

/**
 * Code colors (0.9.15): what the client's highlighter needs besides Prism
 * itself, kept here so it can be tested without a page. A fenced block's
 * language tag picks a grammar (an unknown tag or none leaves the block
 * plain); Prism's tokenizer (`Prism.tokenize`, never its HTML) cuts the text
 * into tokens; `codeRuns` turns those into runs of text, each one of a
 * theme's six code colors or none, which the client draws as its own spans.
 */

/**
 * The grammars Slandr loads, by Prism's name for each: the tags that pick it
 * (lower case; a fence's tag is matched without regard to case), and the
 * grammars it builds on, which load first.
 */
export const CODE_LANGUAGES = {
  javascript: { tags: ['javascript', 'js', 'jsx', 'mjs', 'cjs', 'node'], requires: ['clike'] },
  typescript: { tags: ['typescript', 'ts', 'tsx', 'mts', 'cts'], requires: ['clike', 'javascript'] },
  json: { tags: ['json', 'jsonc', 'json5', 'webmanifest'], requires: [] },
  python: { tags: ['python', 'py', 'python3', 'py3'], requires: [] },
  bash: { tags: ['bash', 'sh', 'shell', 'zsh', 'shellscript'], requires: [] },
  css: { tags: ['css'], requires: [] },
  markup: { tags: ['html', 'htm', 'xhtml', 'xml', 'svg', 'markup'], requires: [] },
  sql: { tags: ['sql', 'mysql', 'postgresql', 'postgres', 'psql', 'sqlite'], requires: [] },
  rust: { tags: ['rust', 'rs'], requires: [] },
  go: { tags: ['go', 'golang'], requires: ['clike'] },
  c: { tags: ['c', 'h'], requires: ['clike'] },
  cpp: { tags: ['cpp', 'c++', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'h++'], requires: ['clike', 'c'] },
  csharp: { tags: ['csharp', 'cs', 'c#', 'dotnet'], requires: ['clike'] },
  java: { tags: ['java'], requires: ['clike'] },
  yaml: { tags: ['yaml', 'yml'], requires: [] },
  markdown: { tags: ['markdown', 'md'], requires: ['markup'] },
  diff: { tags: ['diff', 'patch'], requires: [] },
} as const satisfies Record<string, { tags: readonly string[]; requires: readonly string[] }>
export type CodeLanguage = keyof typeof CODE_LANGUAGES

const BY_TAG = new Map<string, CodeLanguage>(Object.entries(CODE_LANGUAGES).flatMap(([name, l]) => l.tags.map((tag) => [tag, name as CodeLanguage] as const)))
/** The grammar a fence's tag picks, or null: no tag, or one Slandr doesn't color */
export const codeLanguage = (tag: string | undefined): CodeLanguage | null => (tag && BY_TAG.get(tag.toLowerCase())) || null

/** A block longer than this stays plain: coloring it would hold the page up for little */
export const CODE_HIGHLIGHT_MAX_CHARS = 20_000
export const CODE_HIGHLIGHT_MAX_LINES = 1_000

/** A token as Prism.tokenize gives it (a string is text no rule matched) */
export interface CodeToken { type: string; alias?: string | string[]; content: string | CodeToken | (string | CodeToken)[] }
export interface CodeRun { text: string; kind: ThemeCodeKind | null }

/**
 * Prism's token types (and the aliases grammars give them) onto the six
 * code colors. A token's type is looked up first, then each alias; one
 * that maps to none takes the color of the token it sits in, and text in
 * none is the block's ink. docs/api/themes.md has this table.
 */
const KINDS: Record<string, ThemeCodeKind> = {
  // Words of the language, and their kin in the markup languages
  keyword: 'keyword', atrule: 'keyword', rule: 'keyword', important: 'keyword', tag: 'keyword', title: 'keyword', directive: 'keyword', macro: 'keyword',
  // Text the code carries
  string: 'string', char: 'string', 'attr-value': 'string', 'template-string': 'string', regex: 'string', url: 'string', inserted: 'string',
  // Values, and what a diff takes away (a keyword's weight on a whole line would shout)
  deleted: 'number', number: 'number', boolean: 'number', constant: 'number', symbol: 'number', hexcode: 'number', color: 'number', unit: 'number', entity: 'number',
  // Notes, and what a file says about itself
  comment: 'comment', prolog: 'comment', doctype: 'comment', cdata: 'comment', shebang: 'comment', coord: 'comment',
  // Names: what's called, defined or looked up
  function: 'function', 'class-name': 'function', builtin: 'function', property: 'function', key: 'function', 'attr-name': 'function', selector: 'function', annotation: 'function', decorator: 'function',
  punctuation: 'punctuation', operator: 'punctuation',
}
/** The color a token takes, by its type and then its aliases; null when none of them has one */
export function codeKindOf(token: Pick<CodeToken, 'type' | 'alias'>): ThemeCodeKind | null {
  const aliases = token.alias === undefined ? [] : Array.isArray(token.alias) ? token.alias : [token.alias]
  for (const name of [token.type, ...aliases]) if (Object.prototype.hasOwnProperty.call(KINDS, name)) return KINDS[name]
  return null
}

/**
 * Prism's tokens as runs of text and their colors, in order, neighbours of
 * one color joined. Only text comes through: the runs put together are the
 * block's text exactly, whatever it holds.
 */
export function codeRuns(tokens: string | CodeToken | (string | CodeToken)[]): CodeRun[] {
  const out: CodeRun[] = []
  const walk = (t: string | CodeToken | (string | CodeToken)[], kind: ThemeCodeKind | null) => {
    if (typeof t === 'string') {
      if (!t) return
      const last = out[out.length - 1]
      if (last && last.kind === kind) last.text += t
      else out.push({ text: t, kind })
    } else if (Array.isArray(t)) for (const one of t) walk(one, kind)
    else walk(t.content, codeKindOf(t) ?? kind)
  }
  walk(tokens, null)
  return out
}
