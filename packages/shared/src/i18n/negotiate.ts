/**
 * Which of the offered languages someone gets (0.9.20), from what they accept: an `Accept-Language` header
 * ("es-MX,es;q=0.9,en;q=0.8"), or a browser's `navigator.languages`. Their order (and q) decides; for each, an offered
 * language with the same tag first (pt-BR for pt-BR), then one with the same language (es for es-MX, fr for fr-CA,
 * pt-BR for pt-PT or pt). Null when none is offered: the caller falls back to the instance's language. The
 * pseudo-language is only ever matched by its own exact tag.
 */
export function negotiate(accepted: string | readonly string[] | null | undefined, offered: readonly string[]): string | null {
  const wanted = typeof accepted === 'string' ? parseAcceptLanguage(accepted) : [...(accepted ?? [])]
  const lower = offered.map((o) => o.toLowerCase())
  for (const tag of wanted) {
    const t = tag.trim().toLowerCase()
    if (!t || t === '*') continue
    const exact = lower.indexOf(t)
    if (exact >= 0) return offered[exact]
    const primary = t.split('-')[0]
    if (primary === 'en' && t === 'en-xa') continue
    const same = offered.find((o) => o.toLowerCase() !== 'en-xa' && o.split('-')[0].toLowerCase() === primary)
    if (same) return same
  }
  return null
}

/** An Accept-Language header's tags, most wanted first (q=0 left out; at most 20, each at most 35 characters) */
export function parseAcceptLanguage(header: string): string[] {
  return header
    .split(',')
    .slice(0, 20)
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(';')
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      const weight = q ? Number(q.slice(2)) : 1
      return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, i }
    })
    .filter((p) => p.tag && p.tag.length <= 35 && /^[A-Za-z0-9*-]+$/.test(p.tag) && p.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.i - b.i)
    .map((p) => p.tag)
}
