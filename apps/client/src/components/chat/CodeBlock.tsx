import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { CODE_HIGHLIGHT_MAX_CHARS, CODE_HIGHLIGHT_MAX_LINES, codeLanguage } from '@slandr/shared'
import { grammarNow, highlightRuns, loadGrammar } from '../../lib/highlight'

/**
 * A fenced block (0.9.15): plain at first, and colored in the theme's code
 * colors once its language's grammar is here, which it asks for when it
 * first comes near the screen. A tag the highlighter doesn't know, no tag,
 * `colored` off (code on the accent, your own message in a conversation) or
 * a very long block stays plain. Only text is drawn: each run of a color is
 * a span made here, so selecting and copying the block copies its text.
 */
export function CodeBlock({ text, lang, colored = true, preClassName, codeClassName }: { text: string; lang?: string; colored?: boolean; preClassName: string; codeClassName: string }) {
  const language = useMemo(() => {
    if (!colored || text.length > CODE_HIGHLIGHT_MAX_CHARS) return null
    let lines = 1
    for (let at = text.indexOf('\n'); at !== -1 && lines <= CODE_HIGHLIGHT_MAX_LINES; at = text.indexOf('\n', at + 1)) lines++
    return lines > CODE_HIGHLIGHT_MAX_LINES ? null : codeLanguage(lang)
  }, [colored, text, lang])
  const [grammar, setGrammar] = useState(() => (language ? grammarNow(language) : null))
  const pre = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const now = language && grammarNow(language)
    setGrammar(now || null)
    if (!language || now || !pre.current) return
    let gone = false
    const load = () => { loadGrammar(language).then((g) => { if (!gone) setGrammar(g) }, () => { /* stays plain */ }) }
    if (typeof IntersectionObserver === 'undefined') { load(); return () => { gone = true } }
    const near = new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) { near.disconnect(); load() } }, { rootMargin: '300px 0px' })
    near.observe(pre.current)
    return () => { gone = true; near.disconnect() }
  }, [language])
  const runs = useMemo(() => (grammar ? highlightRuns(text, grammar) : null), [grammar, text])
  return (
    <pre ref={pre} className={preClassName} data-language={language ?? undefined} data-colored={runs ? '' : undefined}>
      <code className={`${codeClassName} [font-variant-ligatures:none]`}>
        {runs ? runs.map((r, i) => (r.kind ? <span key={i} className={`code-${r.kind}`}>{r.text}</span> : <Fragment key={i}>{r.text}</Fragment>)) : text}
      </code>
    </pre>
  )
}
