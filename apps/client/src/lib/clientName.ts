import { desktop } from './desktop'

/**
 * The browser or the desktop app, its version, and the system (0.9.16, with the call report; its own file since 0.9.19,
 * part eleven, for the problem report too): "Firefox 145 on Linux", "Slandr desktop 0.9.16 (Chrome 140) on Windows".
 */
export function clientName(ua = navigator.userAgent) {
  const version = (re: RegExp) => re.exec(ua)?.[1] ?? ''
  const browser =
    /Edg\//.test(ua) ? `Edge ${version(/Edg\/(\d+)/)}`
    : /OPR\//.test(ua) ? `Opera ${version(/OPR\/(\d+)/)}`
    : /Firefox\//.test(ua) ? `Firefox ${version(/Firefox\/(\d+)/)}`
    : /Chrome\//.test(ua) ? `Chrome ${version(/Chrome\/(\d+)/)}`
    : /Safari\//.test(ua) ? `Safari ${version(/Version\/([\d.]+)/)}`
    : 'A browser' // i18n-english: a report's details, for whoever reads them
  const os =
    /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : null
  const installed = !desktop && typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches
  const app = desktop ? `Slandr desktop ${desktop.version} (${browser.trim()})` : `${browser.trim()}${installed ? ', installed app' : ''}` // i18n-english
  return (os ? `${app} on ${os}` : app).slice(0, 200)
}
