// Instances are told apart by their whole origin (0.10.0 DA, S43): scheme, host and port. http://kestrel.lan and
// https://kestrel.lan are two addresses, and a page of one gets nothing of the other's (its cookies' Origin, its keys).
// Plain JavaScript, no Electron, so its tests run in plain Node.
import { createHash } from 'node:crypto'

/** An address's origin (http or https only), or null. */
export function originOf(url) {
  try {
    const u = new URL(String(url))
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
  } catch { return null }
}

/** The instance whose origin is this one, whole (scheme, host and port), or null. */
export function findByOrigin(list, origin) {
  const o = originOf(origin)
  return (o && list.find((i) => originOf(i.origin) === o)) || null
}

/** The instance a slandr:// link names (a host and no scheme): the https one if this computer knows it, else the http one. */
export function findForLink(list, host) {
  if (!host) return null
  return findByOrigin(list, `https://${host}`) ?? findByOrigin(list, `http://${host}`)
}

// The name a host had as a folder before 0.10.0 (':' and anything else odd as '_'), so two hosts could share one
const safe = (host) => host.replace(/[^A-Za-z0-9.-]/g, '_')
// A plain host as the URL parser gives it: a name or IPv4 (not starting with a dot), or [IPv6], and a port
const PLAIN_HOST = /^(?:[a-z0-9_-][a-z0-9._-]*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/
// Every character but a-z, 0-9, '.' and '-' as %XX: one host, one name, and no two hosts the same (fix round 1)
const encode = (host) => host.replace(/[^a-z0-9.-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
const hostOf = (origin) => {
  const o = originOf(origin)
  if (!o) return null
  const u = new URL(o)
  return PLAIN_HOST.test(u.host) ? { https: u.protocol === 'https:', host: u.host } : null
}
/**
 * The folder an instance's keys are kept in (keystore.js), under keys/: its host, every character but a-z, 0-9, '.'
 * and '-' written %XX (fix round 1: "chat:3000" and "chat_3000" were one folder), so an https instance on a plain name
 * keeps the folder it had before 0.10.0; an http instance's starts with "http+" (a sign a host's folder name never
 * has). Null for anything but a plain host (a name starting with a dot, "..", an empty one).
 */
export function keyFolderOf(origin) {
  const h = hostOf(origin)
  if (!h) return null
  let name = `${h.https ? '' : 'http+'}${encode(h.host)}`
  // (fix round 2) A name Windows keeps for a device (con, nul, aux, com1…, whatever follows its first dot) gets its
  // first letter as %XX, which no other host's name can be; one longer than a folder name may be (255) keeps 200
  // characters and a hash of the whole
  if (WINDOWS_RESERVED.test(name.split('.')[0])) name = `%${name.charCodeAt(0).toString(16).toUpperCase()}${name.slice(1)}`
  // (fix round 3) A final dot as %2E: Windows drops it from a folder name, and chat.example.com. is another origin
  // than chat.example.com (as in a browser: its own cookies and storage), so it keeps a folder of its own
  if (name.endsWith('.')) name = `${name.slice(0, -1)}%2E`
  if (name.length > 255) name = `${name.slice(0, 200)}~${createHash('sha256').update(name).digest('hex').slice(0, 32)}`
  return name
}
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i

/** The folder an instance's keys were in before 0.10.0: by host alone (http and https shared it), ':' as '_'. */
export function legacyKeyFolderOf(origin) {
  const h = hostOf(origin)
  return h ? safe(h.host) : null
}

/**
 * Who may take an older version's folder (keystore.js moves it once, and keeps who took it): of the instances this
 * computer knows whose old name it is, the one https instance, or else the one http instance; none when two could
 * claim it (two hosts that shared a name, "chat:3000" and "chat_3000"), so nobody gets another's keys.
 * @returns {string | null} the origin
 */
export function legacyOwnerOf(list, legacy) {
  const claims = list.map((i) => originOf(i.origin)).filter((o) => o && legacyKeyFolderOf(o) === legacy)
  const https = claims.filter((o) => o.startsWith('https:'))
  if (https.length) return https.length === 1 && new Set(https.map((o) => new URL(o).host)).size === 1 ? https[0] : null
  return claims.length === 1 ? claims[0] : null
}
