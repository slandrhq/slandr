/**
 * Whether a link is a path in the app on this site (0.10.0, S74). Read as a browser reads it: one leading slash and no
 * second (`//host` is another site), no backslash anywhere (a browser reads `/\host` as `//host`), and no control
 * character or whitespace (URL parsing drops a tab or a newline, so `/<tab>/host` would become `//host`). Used by pages'
 * `[text](/path)` links in the app and the front page, and by where signing in goes next.
 */
export function isAppPath(href: string): boolean {
  if (!href.startsWith('/') || href.startsWith('//')) return false
  // eslint-disable-next-line no-control-regex
  return !/[\\\s\u0000-\u001f\u007f]/.test(href)
}
