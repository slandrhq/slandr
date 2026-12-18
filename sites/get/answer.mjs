// get.slandr.dev's answers (1.0.0), apart from the Worker so a test can run them in Node (sites/get/answer.test.mjs).
// `script` is the tag's deploy/get.sh, its bytes as wrangler bundled them (a Data module: an ArrayBuffer, never
// re-encoded), so `curl -fsSL https://get.slandr.dev | bash` runs exactly the file whose SHA-256 the quick path prints.
//   /            GET or HEAD: the script, 200, text/plain; charset=utf-8 (a query string changes nothing)
//   anything     else: 404 with one line saying where the installer and its guide are
//   http://      a redirect to the same address over https, so curl -L never runs a script that came in the clear
//   another      method: 405, with Allow: GET, HEAD

const GUIDE = 'https://docs.slandr.dev/self-hosting/quick-path'

const plain = (status, body, extra = {}) =>
  new Response(body, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      ...extra,
    },
  })

/** The answer to `request`, with `script` (an ArrayBuffer or Uint8Array: deploy/get.sh's bytes) at `/`. */
export function answer(request, script) {
  const url = new URL(request.url)
  if (url.protocol === 'http:') {
    url.protocol = 'https:'
    return new Response(null, { status: 301, headers: { location: url.href, 'cache-control': 'public, max-age=3600' } })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Only GET and HEAD.\n', { allow: 'GET, HEAD' })
  if (url.pathname !== '/') {
    return plain(404, `Not here. Slandr's installer is https://get.slandr.dev itself, and its guide is ${GUIDE}\n`, { 'cache-control': 'public, max-age=300' })
  }
  // Five minutes: a release that changes the script is served everywhere soon after its run deploys it
  return plain(200, request.method === 'HEAD' ? null : script, { 'cache-control': 'public, max-age=300' })
}
