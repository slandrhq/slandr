import i18n from 'i18next'
/** "Firefox on Linux" from a user agent string (good enough for a list). */
export function describeDevice(userAgent: string | null) {
  if (!userAgent) return i18n.t('Unknown device')
  const browser =
    /Edg\//.test(userAgent) ? 'Edge' :
    /OPR\//.test(userAgent) ? 'Opera' :
    /Firefox\//.test(userAgent) ? 'Firefox' :
    /Chrome\//.test(userAgent) ? 'Chrome' :
    /Safari\//.test(userAgent) ? 'Safari' :
    /node|undici/i.test(userAgent) ? i18n.t('A script') :
    i18n.t('A browser')
  const os =
    /iPhone|iPad|iPod/.test(userAgent) ? 'iOS' :
    /Android/.test(userAgent) ? 'Android' :
    /Windows/.test(userAgent) ? 'Windows' :
    /Mac OS X|Macintosh/.test(userAgent) ? 'macOS' :
    /CrOS/.test(userAgent) ? 'ChromeOS' :
    /Linux/.test(userAgent) ? 'Linux' :
    null
  return os ? i18n.t('{{browser}} on {{system}}', { browser, system: os }) : browser
}
