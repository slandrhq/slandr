export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }

// Past this many line pairs, comparing takes too long to do in the page.
const MAX_CELLS = 4_000_000

/**
 * A line-by-line comparison of two texts (History, 3.59): `del` lines are
 * only in `from`, `add` lines only in `to`. Null when they're too long to
 * compare.
 */
export function diffLines(from: string, to: string): DiffLine[] | null {
  const a = from.split('\n'), b = to.split('\n')
  // Lines shared at the start and end need no table.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length, endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const midA = a.slice(start, endA), midB = b.slice(start, endB)
  if (midA.length * midB.length > MAX_CELLS) return null

  // Longest common subsequence, from the end.
  const n = midA.length, m = midB.length
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }))
  let i = 0, j = 0
  while (i < n && j < m) {
    if (midA[i] === midB[j]) { out.push({ kind: 'same', text: midA[i] }); i++; j++ }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ kind: 'del', text: midA[i++] })
    else out.push({ kind: 'add', text: midB[j++] })
  }
  while (i < n) out.push({ kind: 'del', text: midA[i++] })
  while (j < m) out.push({ kind: 'add', text: midB[j++] })
  for (const text of a.slice(endA)) out.push({ kind: 'same', text })
  return out
}

/** Only the changes, with a few unchanged lines around each (the rest folded). */
export function withContext(lines: DiffLine[], around = 3): (DiffLine | { kind: 'fold'; count: number })[] {
  const keep = new Array(lines.length).fill(false)
  lines.forEach((l, i) => {
    if (l.kind === 'same') return
    for (let k = Math.max(0, i - around); k <= Math.min(lines.length - 1, i + around); k++) keep[k] = true
  })
  const out: (DiffLine | { kind: 'fold'; count: number })[] = []
  let folded = 0
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (folded) out.push({ kind: 'fold', count: folded })
      folded = 0
      out.push(l)
    } else folded++
  })
  if (folded) out.push({ kind: 'fold', count: folded })
  return out
}
