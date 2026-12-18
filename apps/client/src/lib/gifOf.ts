/**
 * A message that is only a GIF's address (0.7.7): one stored here
 * (/media/gifs/…, a server's or someone's) or one from Klipy. Sent from the
 * GIF picker; shown as the GIF, not as a link.
 *
 * Klipy's is a GIF only while this instance has Klipy on (`klipyOn`, the
 * instance's gifSearch; 0.10.0, S96). With it off the address is left as the
 * text it is, a link, so no reader's browser fetches anything from Klipy
 * because someone posted its address.
 */
export function gifOf(content: string, klipyOn: boolean): { url: string; klipy: boolean } | null {
  const t = content.trim()
  if (/\s/.test(t)) return null
  try {
    const u = new URL(t, window.location.origin)
    if (u.origin === window.location.origin && /^\/media\/gifs\/[A-Za-z0-9_-]+\/[a-f0-9]{32}(\.anim)?\.webp$/.test(u.pathname)) return { url: u.pathname, klipy: false }
    if (klipyOn && u.protocol === 'https:' && /(^|\.)klipy\.com$/.test(u.hostname) && /\.(gif|webp)$/i.test(u.pathname)) return { url: u.href, klipy: true }
  } catch { /* not an address */ }
  return null
}
