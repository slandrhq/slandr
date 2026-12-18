import { CODE_LANGUAGES, codeRuns, type CodeLanguage, type CodeRun, type CodeToken } from '@slandr/shared'

/**
 * The highlighter (0.9.15): Prism (MIT), loaded only when a fenced block in a
 * language it colors comes on screen, one grammar at a time. Only Prism's
 * tokenizer is used: its tokens become runs of text (@slandr/shared's
 * codeRuns) that CodeBlock draws as its own spans, so nothing Prism could
 * write as HTML ever reaches the page. Each grammar is a chunk of its own,
 * left out of the service worker's precache (vite.config.ts).
 */
type Grammar = object
interface PrismLike { languages: Record<string, Grammar | undefined>; tokenize: (text: string, grammar: Grammar) => (string | CodeToken)[] }

// One import each, written out so the bundler makes each grammar its own chunk.
const GRAMMARS: Record<CodeLanguage | 'clike', () => Promise<unknown>> = {
  clike: () => import('prismjs/components/prism-clike.js'),
  javascript: () => import('prismjs/components/prism-javascript.js'),
  typescript: () => import('prismjs/components/prism-typescript.js'),
  json: () => import('prismjs/components/prism-json.js'),
  python: () => import('prismjs/components/prism-python.js'),
  bash: () => import('prismjs/components/prism-bash.js'),
  css: () => import('prismjs/components/prism-css.js'),
  markup: () => import('prismjs/components/prism-markup.js'),
  sql: () => import('prismjs/components/prism-sql.js'),
  rust: () => import('prismjs/components/prism-rust.js'),
  go: () => import('prismjs/components/prism-go.js'),
  c: () => import('prismjs/components/prism-c.js'),
  cpp: () => import('prismjs/components/prism-cpp.js'),
  csharp: () => import('prismjs/components/prism-csharp.js'),
  java: () => import('prismjs/components/prism-java.js'),
  yaml: () => import('prismjs/components/prism-yaml.js'),
  markdown: () => import('prismjs/components/prism-markdown.js'),
  diff: () => import('prismjs/components/prism-diff.js'),
}

let core: Promise<PrismLike> | null = null
/** Prism's core, once. A grammar file adds itself to the `Prism` the core leaves on the window. */
function prism(): Promise<PrismLike> {
  core ??= (async () => {
    const page = globalThis as { Prism?: unknown }
    // Read by the core as it starts: never color the page by itself, never answer a worker's messages
    page.Prism = { manual: true, disableWorkerMessageHandler: true }
    await import('prismjs/components/prism-core.js')
    return page.Prism as PrismLike
  })()
  core.catch(() => { core = null })
  return core
}

let ready: PrismLike | null = null
const loading = new Map<string, Promise<void>>()
const loaded = new Set<string>()
function loadOne(name: CodeLanguage | 'clike'): Promise<void> {
  let at = loading.get(name)
  if (!at) {
    at = prism().then(async (p) => { await GRAMMARS[name](); ready = p; loaded.add(name) })
    // A failed chunk (offline, or a release replaced it) can be tried again by the next block
    at.catch(() => loading.delete(name))
    loading.set(name, at)
  }
  return at
}

/** A language's grammar, loading it and those it builds on first, in order */
export async function loadGrammar(language: CodeLanguage): Promise<Grammar | null> {
  for (const name of [...CODE_LANGUAGES[language].requires, language] as (CodeLanguage | 'clike')[]) await loadOne(name)
  return grammarNow(language)
}

/** The grammar when it's already here (so a block drawn again colors at once), else null */
export const grammarNow = (language: CodeLanguage): Grammar | null => (ready && loaded.has(language) ? ready.languages[language] ?? null : null)

/** A block's text as colored runs, or null to leave it plain (should a grammar ever throw) */
export function highlightRuns(text: string, grammar: Grammar): CodeRun[] | null {
  try { return ready ? codeRuns(ready.tokenize(text, grammar)) : null } catch { return null }
}
