// The updater's source of releases (0.10.0 K10): electron-updater's generic provider with the one method that reads
// the update file replaced, so nothing is downloaded until the file is proven to be Slandr's. Before it parses
// latest.yml (latest-linux.yml on Linux) it fetches `<file>.sig` from the same folder, with the same request (no
// session goes with either since 1.0.0, updateSession.js), and refuses the file, before any package is asked for, when:
//   - its signature isn't good by a key in updateKeys.js (updateSignature.js's reasons: unsigned, bad-signature,
//     wrong-file, unknown-key, malformed);
//   - it was signed earlier than the newest one this install has taken for that file (`replayed`: an older release's
//     file served again), or earlier than this app was built (`older-than-app`, the floor of a fresh install);
//   - it was signed longer ago than SIGNATURE_AGE.limitDays (`expired`; decision K10-D1: a feed frozen by
//     whoever holds the folder stops being taken). The age is measured against this computer's clock. A signature dated
//     after that clock (the signer's clock ahead, or this computer's behind) is taken, but its age counts from when this
//     install first saw it (`ahead` in the trust file), so a feed frozen on one still expires (fix round 1); once the
//     clock reaches the time signed, its age counts from that time again (fix round 2).
// Both files are read as bytes with electron-updater's own request (its redirects, its headers), counted as
// they arrive, and dropped past MAX_YML_BYTES and MAX_SIG_BYTES (`malformed`), or past FETCH_DEADLINE_MS whole: a
// folder serving a huge or endless file can't fill the main process's memory or hold the check open (fix round 1).
// The packages are covered by the signed file's sha512, which electron-updater checks on every download: full,
// differential (the finished file is hashed), and a copy kept from before (hashed again). test/updateProvider.test.mjs
// reads the installed electron-updater and fails when it stops saying so.
//
// The newest time taken is kept in update-trust.json in the app's data folder, not preferences.json: a page can write
// any preference (bridge.js, prefs:set), and nothing a page can call reaches this file. The updater raises it when a
// package has arrived (updater.js, update-downloaded), so a file whose package never comes doesn't move it, and never
// past this computer's own time: a signature dated a year ahead raises it only to now, so the next honest release is
// still taken. Deleting the file puts the floor back at the app's build time.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MAX_SIG_BYTES, MAX_YML_BYTES, REASONS, signatureAge, validSignedAt, verify } from './updateSignature.js'

const require = createRequire(import.meta.url)
// electron-updater is pinned (package.json, and package.mjs stops on any other copy): these are its internals, which
// its main entry doesn't export
const { GenericProvider } = require('electron-updater/out/providers/GenericProvider.js')
const { parseUpdateInfo } = require('electron-updater/out/providers/Provider.js')
const { getChannelFilename, newUrlFromBase } = require('electron-updater/out/util.js')
// electron-updater's own request code (its exact dependency, resolved from it)
const { CancellationToken, HttpExecutor, createHttpError, safeGetHeader } = createRequire(require.resolve('electron-updater/package.json'))('builder-util-runtime')

/** Every reason a file is refused: the signature's, then the floor's and the age's. */
export const UNVERIFIED = Object.freeze([...REASONS, 'replayed', 'older-than-app', 'expired'])
export const TRUST_FILE = 'update-trust.json'
/** Where a verified file's signature rides on its parsed info, through to update-downloaded. */
export const SIGNED = Symbol.for('slandr.update.signed')
export const ERROR_CODE = 'ERR_SLANDR_UPDATE_UNVERIFIED'
/** How long the update file or its signature may take to arrive, whole. */
export const FETCH_DEADLINE_MS = 60 * 1000
/** How much of an error page is read (for the error's text). */
const ERROR_BODY_BYTES = 4096
/** A signature dated more than this after this computer's clock is noted with the time this install first saw it. */
const AHEAD_SLACK_MS = 5 * 60 * 1000
/** How many such sightings are kept per file (newest first). */
const AHEAD_KEPT = 8

const at = (time) => Date.parse(time)
const iso = (ms) => new Date(ms).toISOString()

/** What the state's error says, in English like the updater's other errors (the pages have their own words). */
export function refusalWords(reason) {
  if (reason === 'replayed' || reason === 'older-than-app') return 'The update folder offered an older signed update than this app already has, so nothing was downloaded.'
  if (reason === 'expired') return `The update folder's files were signed too long ago to be taken, so nothing was downloaded.`
  return 'The update folder\'s files aren\'t signed by Slandr\'s release key, so nothing was downloaded.'
}

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * The trust file, or an empty one (missing, unreadable or not this shape: the floor falls back to the build time).
 * `files`: the floor per update file; `ahead`: per update file, the signatures dated after this computer's clock and
 * when this install first saw each.
 */
export function readTrust(file) {
  try {
    const trust = JSON.parse(readFileSync(file, 'utf8'))
    if (isMap(trust) && isMap(trust.files)) return { files: { ...trust.files }, ahead: isMap(trust.ahead) ? { ...trust.ahead } : {} }
  } catch { /* none yet, or not JSON */ }
  return { files: {}, ahead: {} }
}

/** Written to a temporary name and renamed, so a crash leaves the old file or the new one. */
function writeTrust(trustPath, trust) {
  mkdirSync(path.dirname(trustPath), { recursive: true })
  const temporary = `${trustPath}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify({ format: 'slandr-update-trust/1', files: trust.files, ahead: trust.ahead ?? {} }, null, 2)}\n`)
    renameSync(temporary, trustPath)
  } catch (err) { rmSync(temporary, { force: true }); throw err }
}

/** The newest time signed this install has taken for an update file, or null. */
export function floorFor(trust, file) {
  const signedAt = trust?.files?.[file]?.signedAt
  return Object.hasOwn(trust?.files ?? {}, file) && validSignedAt(signedAt) ? signedAt : null
}

/** The floor a signature taken at `now` sets: its time signed, or `now` when it is dated later (never in the future). */
export const floorTime = (signedAt, now = Date.now()) => (at(signedAt) > now ? iso(now) : signedAt)

/**
 * Raises the floor for `file` to `signedAt` when it is newer than the one kept (never lowers it), but never past `now`,
 * this computer's time: a signature dated ahead (a signer's clock wrong) would otherwise refuse every honest release
 * after it until that date, and no later release could undo it. True when it changed.
 */
export function raiseFloor(trustPath, { file, signedAt, key, version, now = Date.now() }) {
  if (typeof file !== 'string' || !validSignedAt(signedAt) || !Number.isFinite(now)) return false
  const floor = floorTime(signedAt, now)
  const trust = readTrust(trustPath)
  const kept = floorFor(trust, file)
  if (kept && at(kept) >= at(floor)) return false
  trust.files[file] = { signedAt: floor, key: key ?? null, version: version ?? null, ...(floor !== signedAt ? { signed: signedAt } : {}) }
  writeTrust(trustPath, trust)
  return true
}

/** When this install first saw `file` signed at `signedAt`, a time dated after its clock, or null. */
export function firstSeen(trust, file, signedAt) {
  const seen = Object.hasOwn(trust?.ahead ?? {}, file) && Array.isArray(trust.ahead[file]) ? trust.ahead[file] : []
  const hit = seen.find((e) => isMap(e) && e.signedAt === signedAt && validSignedAt(e.seenAt))
  return hit ? hit.seenAt : null
}

/**
 * Notes that this install has seen `file` signed at `signedAt` (dated after its clock) at `now`, unless it already has:
 * that signature's age counts from then. The newest AHEAD_KEPT per file are kept. True when written.
 */
export function noteAhead(trustPath, { file, signedAt, now = Date.now() }) {
  if (typeof file !== 'string' || !validSignedAt(signedAt) || !Number.isFinite(now)) return false
  const trust = readTrust(trustPath)
  if (firstSeen(trust, file, signedAt)) return false
  const seen = (Object.hasOwn(trust.ahead, file) && Array.isArray(trust.ahead[file]) ? trust.ahead[file] : []).filter((e) => isMap(e) && validSignedAt(e.signedAt) && validSignedAt(e.seenAt))
  seen.push({ signedAt, seenAt: iso(now) })
  trust.ahead[file] = seen.sort((a, b) => at(b.seenAt) - at(a.seenAt)).slice(0, AHEAD_KEPT)
  writeTrust(trustPath, trust)
  return true
}

const refuse = (reason, detail, extra = {}) => ({ ok: false, reason, detail, ...extra })

/**
 * Whether an update file and its `.sig` may be taken: the signature (updateSignature.js's verify), then the floor
 * (`floor`, the newest time taken for this file, and `builtAt`, this app's build time: a file signed before either is
 * refused; the same time again is fine) and the age by `now`. A signature dated after `now` is aged from when this
 * install first saw it (`seenAt`: a time, or a function of the time signed, from the trust file's `ahead`), or from
 * `now` when it is new; once `now` reaches the time signed, from the time signed. `{ ok: true, signedAt, key, role,
 * days, stale }` (`stale`: the age in days once past the warning, else null) or `{ ok: false, reason, detail }`.
 */
export function checkManifest({ file, yml, sig, keys, floor = null, builtAt = null, now = Date.now(), seenAt = null }) {
  const verdict = verify({ file, yml, sig, keys })
  if (!verdict.ok) return verdict
  const signed = at(verdict.signedAt)
  if (validSignedAt(floor) && signed < at(floor)) return refuse('replayed', `${file} was signed at ${verdict.signedAt}, before ${floor}, the newest this app has taken`)
  if (validSignedAt(builtAt) && signed < at(builtAt)) return refuse('older-than-app', `${file} was signed at ${verdict.signedAt}, before this app was built (${builtAt})`)
  // Ahead of the clock: aged from the first sighting (or now). Once the clock reaches it, from the time signed, so a
  // computer that ran far behind and was set right doesn't refuse an honest, fresh file (fix round 2).
  const seen = signed > now ? (typeof seenAt === 'function' ? seenAt(verdict.signedAt) : seenAt) : null
  const age = signatureAge(iso(signed > now ? Math.min(now, validSignedAt(seen) ? at(seen) : now) : signed), now)
  if (age.expired) return refuse('expired', `${file} was signed ${age.days} days ago (${verdict.signedAt}), past the limit`, { days: age.days })
  return { ...verdict, days: age.days, stale: age.warn ? age.days : null }
}

/** The parsed update file has what the download checks: a version, and a sha512 for every file it names. */
function wellFormed(info) {
  if (!info || typeof info !== 'object' || typeof info.version !== 'string') return false
  const files = Array.isArray(info.files) && info.files.length ? info.files : null
  if (!files || !files.every((f) => f && typeof f.url === 'string' && typeof f.sha512 === 'string' && f.sha512)) return false
  return info.path == null || (typeof info.path === 'string' && typeof info.sha512 === 'string')
}

/** The error a refusal throws: electron-updater's shape (a code), with the reason for the state and the log. */
export function unverifiedError(verdict) {
  const err = new Error(refusalWords(verdict.reason))
  err.code = ERROR_CODE
  err.unverified = verdict.reason
  err.detail = verdict.detail
  if (verdict.days != null) err.days = verdict.days
  return err
}

const notFound = (err) => err?.statusCode === 404
const tooBig = (detail) => Object.assign(new Error(detail), { tooBig: true })

/**
 * electron-updater's generic provider, verifying before it parses. setFeedURL({ provider: 'custom', updateProvider:
 * SignedProvider, url, signed }) builds it with (options, updater, runtimeOptions); `signed` is { keys, trustPath,
 * builtAt, now, log }.
 */
export class SignedProvider extends GenericProvider {
  constructor(configuration, updater, runtimeOptions) {
    super(configuration, updater, runtimeOptions)
    const signed = configuration.signed ?? {}
    this.signed = { keys: signed.keys ?? [], trustPath: signed.trustPath ?? null, builtAt: signed.builtAt ?? null, now: signed.now ?? Date.now, log: signed.log ?? (() => {}), deadline: signed.deadline ?? FETCH_DEADLINE_MS }
  }

  /**
   * One file's bytes, with electron-updater's own request (its headers, its redirects, its timeouts), counted
   * as they arrive: past `max` bytes (or a Content-Length over it) the request is stopped and the file refused, before
   * more than `max` is held; past the deadline, the same. An error page (4xx, 5xx) is read up to 4 KiB for its text.
   */
  async fetchBytes(url, max) {
    const base = this.executor
    const executor = Object.create(base)
    const token = new CancellationToken()
    let request = null, late = false
    const stop = () => { try { if (typeof request?.abort === 'function') request.abort(); else request?.destroy?.() } catch { /* gone already */ } }
    executor.createRequest = (options, callback) => (request = base.createRequest(options, callback))
    executor.handleResponse = function (response, options, cancel, resolve, reject, redirectCount, requestProcessor) {
      const status = response.statusCode ?? 0
      const location = safeGetHeader(response, 'location')
      if (status >= 300 && status < 400 && location != null) {
        if (redirectCount >= this.maxRedirects) return reject(this.createMaxRedirectError())
        this.doApiRequest(HttpExecutor.prepareRedirectUrlOptions(location, options), cancel, requestProcessor, redirectCount + 1).then(resolve, reject)
        return
      }
      const where = `${options.protocol || 'https:'}//${options.hostname}${options.port ? `:${options.port}` : ''}${options.path}`
      const failed = status >= 400
      const name = path.posix.basename(String(options.path ?? '').split('?')[0]) || 'the file'
      const chunks = []
      let size = 0, settled = false
      const end = (error, value) => { if (settled) return; settled = true; if (error) reject(error); else resolve(value) }
      const httpError = () => createHttpError(response, `method: ${options.method || 'GET'} url: ${where}\n\n          Data:\n          ${Buffer.concat(chunks).toString('utf8')}\n          `)
      if (status === 404) { end(createHttpError(response, `method: ${options.method || 'GET'} url: ${where}`)); return stop() }
      const declared = Number(safeGetHeader(response, 'content-length'))
      if (!failed && Number.isFinite(declared) && declared > max) { end(tooBig(`${name} is ${declared} bytes, over ${max}`)); return stop() }
      response.on('error', (err) => end(err))
      response.on('aborted', () => end(new Error('Request has been aborted by the server')))
      response.on('data', (chunk) => {
        if (settled) return
        size += chunk.length
        if (size > (failed ? ERROR_BODY_BYTES : max)) { end(failed ? httpError() : tooBig(`${name} is over ${max} bytes`)); return stop() }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      })
      response.on('end', () => end(failed ? httpError() : null, failed ? undefined : Buffer.concat(chunks)))
    }
    const timer = setTimeout(() => { late = true; token.cancel() }, this.signed.deadline)
    try {
      return await executor.request(this.createRequestOptions(url), token)
    } catch (err) {
      if (late) throw tooBig(`${path.posix.basename(url.pathname ?? String(url))} took longer than ${Math.round(this.signed.deadline / 1000)} s to arrive`)
      throw err
    } finally { clearTimeout(timer) }
  }

  /** The update file's bytes (a 404 is "cannot find channel", as GenericProvider has it; ECONNREFUSED is retried). */
  async fetchUpdateFile(url, file) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.fetchBytes(url, MAX_YML_BYTES)
      } catch (err) {
        if (notFound(err)) {
          const missing = new Error(`Cannot find channel "${file}" update info: ${err.stack || err.message}`)
          missing.code = 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'
          throw missing
        }
        if (err?.code === 'ECONNREFUSED' && attempt < 3) { await new Promise((resolve) => setTimeout(resolve, 1000 * attempt)); continue }
        throw err
      }
    }
  }

  async getLatestVersion() {
    const file = getChannelFilename(this.channel)
    const ymlUrl = newUrlFromBase(file, this.baseUrl, this.updater.isAddNoCacheQuery)
    const sigUrl = newUrlFromBase(`${file}.sig`, this.baseUrl, this.updater.isAddNoCacheQuery)
    const { keys, trustPath, builtAt, now, log } = this.signed
    const refused = (verdict) => {
      log(`refused ${file} (${verdict.reason}): ${verdict.detail}; nothing downloaded`)
      return unverifiedError(verdict)
    }
    let yml, sig
    try {
      yml = await this.fetchUpdateFile(ymlUrl, file)
      // A folder with no signature is refused below as unsigned; any other failure (a 401 signed out) is the request's
      try { sig = await this.fetchBytes(sigUrl, MAX_SIG_BYTES) } catch (err) { if (!notFound(err)) throw err; sig = null }
    } catch (err) {
      if (err?.tooBig) throw refused({ reason: 'malformed', detail: err.message })
      throw err
    }
    const time = now()
    const trust = trustPath ? readTrust(trustPath) : { files: {}, ahead: {} }
    const floor = floorFor(trust, file)
    const verdict = checkManifest({ file, yml, sig, keys, floor, builtAt, now: time, seenAt: (signedAt) => firstSeen(trust, file, signedAt) })
    if (!verdict.ok) throw refused(verdict)
    // What's parsed is exactly what was verified: the same bytes as text, refused if they aren't UTF-8
    const text = yml.toString('utf8')
    let info = null
    if (Buffer.from(text, 'utf8').equals(yml)) { try { info = parseUpdateInfo(text, file, ymlUrl) } catch { info = null } }
    if (!wellFormed(info)) throw refused({ reason: 'malformed', detail: `${file} is signed, but not an update file with a version and a sha512 per package` })
    if (trustPath && at(verdict.signedAt) > time + AHEAD_SLACK_MS) {
      try {
        if (noteAhead(trustPath, { file, signedAt: verdict.signedAt, now: time })) log(`${file} is signed at ${verdict.signedAt}, after this computer's time (${iso(time)}): its age counts from now`)
      } catch (err) { log(`couldn't note when ${file}'s signature was first seen (${err?.message ?? err})`) }
    }
    log(`${file} ${info.version}: signed ${verdict.signedAt} with key ${verdict.key} (${verdict.role}), ${verdict.days} days ago${floor ? `, newest taken ${floor}` : ''}`)
    info[SIGNED] = { file, signedAt: verdict.signedAt, key: verdict.key, role: verdict.role, days: verdict.days, stale: verdict.stale }
    return info
  }
}
