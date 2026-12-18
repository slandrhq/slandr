import { formatLocale, formatMoves, formatNumber, formattedWords } from './clock'

/**
 * A size on Instance admin → Storage and the low-space strip (0.9.18): "18.3 GB" (or "80 GB") from a gigabyte, "220 MB" below it,
 * "340 KB" below that. (A file's card, which shows small files, keeps lib/uploads' fileSize.)
 */
export function storageSize(bytes: number) {
  const GB = 1024 ** 3, MB = 1024 ** 2
  // In another language than English (0.9.20), its own units and decimal mark by Intl ("18,3 Go", "220 Mo"); English's
  // stay as they were written ("KB", not Intl's "kB")
  const locale = formatLocale()
  if (locale && !/^en\b/i.test(locale)) {
    const [value, unit] = bytes >= GB ? [bytes / GB, 'gigabyte'] : bytes >= MB || bytes === 0 ? [bytes / MB, 'megabyte'] : bytes >= 1024 ? [bytes / 1024, 'kilobyte'] : [bytes, 'byte']
    return sizeIn(unit, bytes >= 100 * GB || unit !== 'gigabyte' ? 0 : 1).format(unit === 'gigabyte' && bytes < 100 * GB ? value : Math.round(value))
  }
  // (accented in the pseudo-language, as every formatter's words are)
  if (bytes >= 100 * GB) return formattedWords(`${formatNumber(Math.round(bytes / GB))} GB`)
  if (bytes >= GB) return formattedWords(`${(bytes / GB).toFixed(1).replace(/\.0$/, '')} GB`)
  if (bytes >= MB) return formattedWords(`${Math.round(bytes / MB)} MB`)
  if (bytes >= 1024) return formattedWords(`${Math.round(bytes / 1024)} KB`)
  return formattedWords(bytes === 0 ? '0 MB' : `${bytes} B`)
}

const sizes = new Map<string, Intl.NumberFormat>()
let sizesUnder = 0
/** One formatter per unit, in the app's language, built again when it changes */
function sizeIn(unit: string, digits: number) {
  if (sizesUnder !== formatMoves()) { sizes.clear(); sizesUnder = formatMoves() }
  const key = `${unit}|${digits}`
  let made = sizes.get(key)
  if (!made) { made = new Intl.NumberFormat(formatLocale(), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: digits }); sizes.set(key, made) }
  return { format: (n: number) => formattedWords(made!.format(n)) }
}
