import { formatLocale, formattedWords } from '../../lib/clock'

/**
 * A file's size as these pages have always written it, in a unit and a number of decimals the caller picks (0.9.20): in
 * another language than English, its own units and decimal mark by Intl, as lib/uploads' fileSize does; English's as
 * they were written ("1.4 MB", "220 KB"; accented in the pseudo-language, as every formatter's words are).
 */
export function sizeIn(value: number, unit: 'gigabyte' | 'megabyte' | 'kilobyte', digits: number) {
  const locale = formatLocale()
  if (locale && !/^en\b/i.test(locale)) return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  return formattedWords(`${value.toFixed(digits)} ${unit === 'gigabyte' ? 'GB' : unit === 'megabyte' ? 'MB' : 'KB'}`)
}
