/**
 * Where Slandr's own source is published (1.0.0), written once for the app and the server: the sign-in pages' Source
 * code link leads to /source, which links this version's archive, and the server's GET /api/instance/source names it
 * as `official`. The GNU AGPL asks whoever runs Slandr for others to offer them its source (section 13); an instance
 * that changed it adds its own address in Instance admin → Front page.
 *
 * Both addresses sit on the one line below, with {version} for the release: the export that makes the public
 * repository sets that line, as it stands, to the repository's own tag (its "source-address" rule), so a copy built
 * from it names its own source. Keep it one line, and change the rule with it.
 */
const SOURCE_ADDRESSES = { home: 'https://github.com/slandrhq/slandr/tree/v{version}', archive: 'https://github.com/slandrhq/slandr/archive/refs/tags/v{version}.tar.gz' }

/** Where every version's source is (here, the folder of archives; in the public tree, the version's tag). */
export const sourceHome = (version: string) => SOURCE_ADDRESSES.home.split('{version}').join(version)
/** This version's source as one archive. */
export const sourceArchiveUrl = (version: string) => SOURCE_ADDRESSES.archive.split('{version}').join(version)

/**
 * Whether a source address an Admin gives is a plain web address: http or https, written out with its two slashes, a
 * host name or address, and no spaces, control characters or invisible ones. Anything else (javascript:, data:,
 * //host, a bare path) is refused, so the page only ever links an ordinary web page. Fix round 1 (N4): also refused, a
 * user name or password before the host (https://slandr.app@elsewhere.example reads as slandr.app and goes elsewhere),
 * format characters (zero-width ones, the bidi overrides that turn a name around), half a surrogate pair, and a host
 * that isn't a name (https://., https://-). Fix round 2 (N4): a percent sign in the host (https://github.com%2Eevil.example
 * is github.com.evil.example), and the address is kept as the URL reads it (SourceUrlSchema), so the host the page
 * prints is the one its link goes to.
 */
export function isSourceAddress(value: string): boolean {
  if (!/^https?:\/\/[^\s/?#\\]/i.test(value) || /\s/.test(value)) return false
  if (value.slice(value.indexOf('//') + 2).split(/[/?#]/)[0].includes('%')) return false
  if ([...value].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return false
  if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) return false
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return false
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return false
  // (the host as the URL reads it: lower case, a name beyond ASCII in its xn-- form; an IPv6 address in brackets)
  if (/^\[[0-9a-f:.]+\]$/.test(u.hostname)) return true
  const host = u.hostname.endsWith('.') ? u.hostname.slice(0, -1) : u.hostname
  return host.length > 0 && host.length <= 253 && host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}
