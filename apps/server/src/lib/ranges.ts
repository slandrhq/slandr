/**
 * One byte range of a file `size` long, from a Range header: `bytes=a-b`, `bytes=a-` or `bytes=-n` (the last n). Several
 * ranges at once are read as the first. 'bad' when it can't be met (416); null when there is none, or none worth reading.
 * A message's video (routes/attachments, 0.9.18) and a server's tour video (/media/tours, 0.9.19) are served in ranges.
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'bad' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  let start: number, end: number
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1 } else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1 }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'bad'
  return { start, end }
}
