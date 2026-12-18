// Where the app looks for updates, and what goes with the checks. From 1.0.0 the feed is slandr.dev/desktop, open to
// anyone: the update files there name the packages by absolute URL on Slandr's GitHub release, so no session goes with
// any update request (0.9.21 to 0.10.x sent the app's slandr.app cookies to its folder; a session sent with a file
// that names another host would go to that host too, since electron-updater sends its request headers with every
// request it makes). A 401 is an ordinary error. Plain functions, so the tests can run them without Electron.
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** electron-builder.yml's publish url: where Slandr's own builds look for updates. */
export const FEED_URL = 'https://slandr.dev/desktop'

/**
 * The feed an app-update.yml names (its url, http or https), or null: what builtInFeed takes, and what package.mjs
 * checks in each package it builds (scripts/packaged-feed.mjs), read the same way.
 */
export function feedIn(text) {
  const url = String(text ?? '').match(/^url:\s*['"]?([^'"\s]+)/m)?.[1]
  return url && /^https?:\/\//.test(url) ? url : null
}

/**
 * The folder this app was built to update from: app-update.yml beside a packaged app's resources (electron-builder
 * writes its publish settings there, so an app built with another address has that one), else FEED_URL.
 */
export function builtInFeed(resources = process.resourcesPath, read = readFileSync) {
  try {
    const url = feedIn(read(path.join(resources, 'app-update.yml'), 'utf8'))
    if (url) return url
  } catch { /* not packaged, or no such file */ }
  return FEED_URL
}

/** Where this app looks: SLANDR_UPDATE_URL when set, else the built-in folder. */
export const feedUrl = (env = process.env, builtIn = builtInFeed()) => env.SLANDR_UPDATE_URL || builtIn

/** A feed address's host, for This computer's lines (state.feedHost), or null. */
export const hostOf = (url) => { try { return new URL(url).host } catch { return null } }

/**
 * No per-install id on the update checks (1.0.0, fix round 1): electron-updater keeps a random id for each install
 * (<userData>/.updaterId) and sends it as x-user-staging-id with every request for the update files, for staged
 * rollouts, which Slandr doesn't use (no update file names a stagingPercentage). Its headers go through
 * computeFinalHeaders, so this one takes the id out there: the update files, their signatures and the package go
 * with electron-updater's accept and nothing that tells one install's checks from another's (updater.js sets no
 * request headers of its own since 1.0.0; any that were set would still go, as electron-updater sends them).
 */
export const STAGING_HEADER = 'x-user-staging-id'
export function withoutInstallId(updater) {
  updater.computeFinalHeaders = (headers) => {
    for (const k of Object.keys(headers)) if (k.toLowerCase() === STAGING_HEADER) delete headers[k]
    if (updater.requestHeaders != null) Object.assign(headers, updater.requestHeaders)
    return headers
  }
  return updater
}
