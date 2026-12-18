// The security policy the app's copy of the web client runs under (0.9.7; client.js): the instance's own, read once
// from its front page. Plain JavaScript, no Electron, so its tests run in plain Node.

/**
 * When the instance's policy can't be read (offline at start, the instance down) and none was kept from an earlier
 * read, this one stands in: the web's own
 * directives and sources (docker/nginx/security-headers.conf.template; packages/shared/test/policies.test.mjs holds
 * the two together), without a LiveKit elsewhere, which only the instance's policy names. Sockets to the instance
 * itself only ('self'), as on the web (0.10.0 K6: it allowed any host's before).
 */
export const FALLBACK_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: https://*.klipy.com; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://open.spotify.com https://w.soundcloud.com https://player.twitch.tv https://clips.twitch.tv https://www.tiktok.com https://embed.music.apple.com https://embed.podcasts.apple.com https://www.mixcloud.com https://www.dailymotion.com https://www.loom.com https://embed.figma.com https://assets.pinterest.com https://archive.org https://www.openstreetmap.org https://streamable.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"

/**
 * The sign-up check's outside provider (0.10.0 k4d): its origins, as its own pages list them (docs.hcaptcha.com, "Content
 * Security Policy Settings"). Only hCaptcha: Cloudflare Turnstile doesn't run in a sandboxed frame.
 */
export const PROVIDER_ORIGINS = Object.freeze({ hcaptcha: Object.freeze(['https://hcaptcha.com', 'https://*.hcaptcha.com']) })
/**
 * Whether hCaptcha is offered at all (0.10.0 k4d-hide): @slandr/shared's HCAPTCHA_OFFERED, false in 0.10.0 (the real-key
 * check failed, 2026-11-17). packages/shared/test/policies.test.mjs holds
 * this copy to it. While it's false the copy never serves the frame page, whatever an instance's answer names, so
 * hCaptcha's script never runs; an unpackaged app's SLANDR_TEST_HCAPTCHA turns it on for the suites (env.js).
 */
export const HCAPTCHA_OFFERED = false
/**
 * The provider an instance's public answer names that this copy serves the frame page for: a provider it knows, while
 * it's offered (HCAPTCHA_OFFERED, or `testOn`: an unpackaged app's SLANDR_TEST_HCAPTCHA). Otherwise null.
 * @param {unknown} kind
 * @param {boolean} [testOn]
 * @returns {keyof typeof PROVIDER_ORIGINS | null}
 */
export function offeredProvider(kind, testOn = false) {
  if (typeof kind !== 'string' || !Object.hasOwn(PROVIDER_ORIGINS, kind)) return null
  return HCAPTCHA_OFFERED || testOn ? /** @type {keyof typeof PROVIDER_ORIGINS} */ (kind) : null
}
/**
 * The sandbox of the provider's frame page: the app's iframe attribute (SignUpCheck.tsx) and the page's own policy's
 * first directive, so it's sandboxed however it's opened (read round 1, B1). Never allow-same-origin: its origin is
 * opaque, so the provider's script can't read the instance's storage. allow-popups and allow-popups-to-escape-sandbox
 * only so the widget's own links (hCaptcha's Privacy and Terms) open as ordinary pages; the page itself can't escape.
 */
export const FRAME_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox'
/**
 * The policy of /sign-up-check.html, the page the provider's widget runs in, alone, sandboxed by its own policy and by the
 * frame the copy puts it in (no allow-same-origin: it can't read the instance's storage or the signed-in page): the web
 * image's for it, byte for byte (docker/nginx/19-slandr-sign-up-check.envsh writes the same;
 * packages/shared/test/policies.test.mjs holds the two together). Framed by its own origin only. Null for anything but a
 * provider this copy knows.
 * @param {string} provider
 */
export function framePolicy(provider) {
  const hosts = Object.hasOwn(PROVIDER_ORIGINS, provider) ? PROVIDER_ORIGINS[provider].join(' ') : null
  if (!hosts) return null
  return `sandbox ${FRAME_SANDBOX}; default-src 'none'; script-src 'self' ${hosts}; style-src 'self' ${hosts}; frame-src ${hosts}; connect-src ${hosts}; img-src 'self' data: ${hosts}; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'`
}

/** A kept policy is the instance's own: one header, no longer than this (a CSP is about 1 kB; the store holds one each). */
const MAX_KEPT = 16 * 1024
const keepable = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_KEPT && !/[\r\n]/.test(v)

const sameOrigin = (url, origin) => { try { return new URL(url).origin === origin } catch { return false } }

/**
 * Each instance's policy, by origin. Only a policy read from the instance is kept for the session (0.10.0 K6): when
 * the read fails, the next page load asks again. Until then (an app started offline, an instance slow to answer, its
 * name not resolving yet) the page runs under the last policy read from that instance, kept on disk (`store`), so a
 * LiveKit elsewhere it names still connects; under the stand-in only for an instance never read (0.10.0 K6 fix round
 * 1: the stand-in held a whole session when the first read missed).
 * @param {(origin: string) => Promise<{ ok: boolean, url: string, headers: { get(name: string): string | null } }>} fetchFront
 * @param {{ read(): Record<string, string>, write(all: Record<string, string>): void }} [store]
 */
export function policyCache(fetchFront, store = { read: () => ({}), write: () => {} }) {
  const policies = new Map()
  let kept = null
  const keptAll = () => {
    if (kept) return kept
    let all = {}
    try { all = store.read() ?? {} } catch { /* none kept */ }
    kept = Object.fromEntries(Object.entries(all && typeof all === 'object' ? all : {}).filter(([, v]) => keepable(v)))
    return kept
  }
  const save = () => { try { store.write({ ...keptAll() }) } catch { /* kept for the session only */ } }
  return {
    /** @param {string} origin */
    async policyFor(origin) {
      if (policies.has(origin)) return policies.get(origin)
      let policy = null
      try {
        const res = await fetchFront(origin)
        // Only the instance's own answer: an error answered in its place (a proxy's, a captive portal's) or a page it
        // redirected elsewhere isn't the instance's policy, and is never kept (0.10.0 K6). client.js asks with redirects
        // refused (Electron's net.fetch then throws, and gives no address for an answer: an empty url is the one asked)
        if (res.ok && (!res.url || sameOrigin(res.url, origin))) policy = res.headers.get('content-security-policy')
      } catch { /* the last one kept, or the stand-in */ }
      if (!policy) return Object.hasOwn(keptAll(), origin) ? keptAll()[origin] : FALLBACK_POLICY
      policies.set(origin, policy)
      if (keepable(policy) && keptAll()[origin] !== policy) { keptAll()[origin] = policy; save() }
      return policy
    },
    /** @param {string} origin (an instance removed: its kept policy goes too) */
    forget(origin) {
      policies.delete(origin)
      if (Object.hasOwn(keptAll(), origin)) { delete keptAll()[origin]; save() }
    },
  }
}
