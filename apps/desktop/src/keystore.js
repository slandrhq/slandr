// Keys in the system keychain (0.9.7, board 10.13): what the encryption
// kept on a device (its keys, the account's backup key and each
// conversation's records) lives in the app's data folder,
// each record sealed with Electron's safe storage, whose key the system
// holds: Windows' Credential Manager (DPAPI), the desktop's keyring on
// Linux (Secret Service or KWallet). So clearing a page's storage can't
// lose a device. One folder per instance, by its whole origin (0.10.0 DA: http and https on one host are two, and
// an http instance's records move out of the folder they shared the first time they're asked for, unless this
// computer also knows the https one, which keeps them); removing the instance removes it, but for the device's mark.
// The folder and its files are the person's only, 0700 and 0600 (0.10.0 DA, DA-D6: keyfiles.js). A desktop with no
// keyring Electron can use (safe storage's basic_text, Chromium's fixed key) has no place here: backend() says none,
// and the page keeps its keys and the device's mark in its own storage, as in a browser.
// 1.0.0 (batch 100-no-e2ee): this version has no encrypted messages. The page writes no new encryption records here
// (only the device's mark); it reads 'devices' to know this computer holds keys, and removes this account's records
// only when someone signing out ticks "Also remove this device's encryption keys". The records already here stay as
// they are, for a later version that opens those messages again.
import { app, safeStorage } from 'electron'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import * as instances from './instances.js'
import { keyFolderOf, legacyKeyFolderOf, legacyOwnerOf } from './origins.js'
import { tightenAll, writeOwn } from './keyfiles.js'

// 'device' (0.9.18, part four): the device's mark (the client's lib/deviceMark.ts), a random id sent at sign-in and as it
// joins a server, so a banned person's new account on this computer is noticed; clearing the page's storage keeps it
const STORES = new Set(['devices', 'mls', 'groups', 'device'])
const root = () => path.join(app.getPath('userData'), 'keys')
// Who took each older version's folder (fix round 1): decided once, kept in keys/.owners.json, so a folder never
// changes hands (an https instance removed, its device mark left behind, isn't an http one's to take later)
// (with a leading dot, which no instance's folder name has: a host named owners.json can't be it, fix round 2)
const ownersFile = () => path.join(root(), '.owners.json')
function owners() {
  try { const o = JSON.parse(readFileSync(ownersFile(), 'utf8')); return o && typeof o === 'object' ? o : {} } catch { return {} }
}
function own(legacy, origin) {
  const o = owners()
  if (o[legacy]) return o[legacy]
  o[legacy] = origin
  writeOwn(ownersFile(), JSON.stringify(o), root())
  return origin
}
// Removals under way (fix round 1): while one is, no older folder that could be its own is moved to anyone, and the
// instance can't be added again until it's done (bridge.js)
const forgetting = new Set()
/** A removal starts: the instance's claim on its older folder is written down first, then nothing moves it. */
export function beginForget(origin) {
  forgetting.add(origin)
  const legacy = legacyKeyFolderOf(origin)
  const here = keyFolderOf(origin)
  if (legacy && (existsSync(path.join(root(), legacy)) || legacy === here)) {
    // (an https instance on a plain name, or the one owner the list said it had: then the folder is this one's)
    if (legacy === here || legacyOwnerOf([...instances.list(), { origin }], legacy) === origin) own(legacy, origin)
  }
}
export const forgettingNow = (origin) => forgetting.has(origin)
const movesHeld = (legacy) => [...forgetting].some((o) => legacyKeyFolderOf(o) === legacy)

function dir(origin) {
  const folder = keyFolderOf(origin)
  if (!folder) throw new Error('keystore: not an instance’s origin')
  const here = path.join(root(), folder)
  const legacy = legacyKeyFolderOf(origin)
  const old = legacy ? path.join(root(), legacy) : null
  if (legacy === folder) {
    // The same name as before: an https instance on a plain name; the folder is its own from now on
    if (existsSync(here)) own(legacy, origin)
  } else if (old && !existsSync(here) && existsSync(old) && !movesHeld(legacy)) {
    // An older version's folder: moved to the one instance it can only be (origins.js), the first time it's asked for
    const taker = owners()[legacy] ?? legacyOwnerOf(instances.list(), legacy)
    if (taker && own(legacy, taker) === origin) {
      try { renameSync(old, here) } catch (err) { console.error('keystore: moving an instance’s keys to their new folder:', err.message) }
    }
  }
  return here
}
const file = (origin, store) => path.join(dir(origin), `${store}.json`)

/**
 * What seals the records here: dpapi, gnome_libsecret, kwallet…, or none: no keyring Electron can use, including
 * basic_text (Chromium's fixed key, which seals nothing anyone else couldn't open; Electron 44 reports it as not
 * available anyway, measured under Xvfb). This computer then says the keys aren't protected by a keyring.
 */
export function backend() {
  if (!safeStorage.isEncryptionAvailable()) return 'none'
  if (process.platform !== 'linux') return process.platform === 'win32' ? 'dpapi' : 'keychain'
  const selected = safeStorage.getSelectedStorageBackend()
  return selected === 'basic_text' || selected === 'unknown' ? 'none' : selected
}
const sealing = () => backend() !== 'none'

function readAll(origin, store) {
  try { return JSON.parse(readFileSync(file(origin, store), 'utf8')) } catch { return {} }
}
function writeAll(origin, store, records) {
  writeOwn(file(origin, store), JSON.stringify(records), root())
}

/** The keys folder to the person's only, as the app starts (one an older app made 0755, its files 0644). */
export function tighten() {
  const changed = tightenAll(root())
  if (changed.folders || changed.files) console.log(`keystore: ${changed.folders} folders and ${changed.files} files made private`)
  return changed
}

const seal = (value) => safeStorage.encryptString(JSON.stringify(value)).toString('base64')
const open = (sealed) => JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64')))

export function get(origin, store, key) {
  if (!STORES.has(store)) return null
  const sealed = readAll(origin, store)[key]
  if (!sealed) return null
  try { return open(sealed) } catch { return null }
}

export function put(origin, store, key, value) {
  if (!STORES.has(store) || !sealing()) return false
  const records = readAll(origin, store)
  records[key] = seal(value)
  writeAll(origin, store, records)
  return true
}

export function remove(origin, store, key) {
  if (!STORES.has(store)) return false
  const records = readAll(origin, store)
  delete records[key]
  writeAll(origin, store, records)
  return true
}

/** Removes every record whose key starts with the prefix (a user's conversations). */
export function removePrefix(origin, store, prefix) {
  if (!STORES.has(store)) return false
  const records = readAll(origin, store)
  for (const k of Object.keys(records)) if (k.startsWith(prefix)) delete records[k]
  writeAll(origin, store, records)
  return true
}

/**
 * The instance is forgotten: its keys with it. The device's mark stays (0.10.0 DA, decision 3), so adding the instance
 * again sends the same mark and a ban on this computer still holds; the folder goes only when nothing else is in it.
 */
export function forget(origin) {
  // Its folder, and an older version's folder this instance owns that was never moved (nothing asked for it since)
  const folders = [keyFolderOf(origin)]
  const legacy = legacyKeyFolderOf(origin)
  if (legacy && legacy !== folders[0] && owners()[legacy] === origin) folders.push(legacy)
  for (const folder of folders) {
    if (!folder) continue
    const here = path.join(root(), folder)
    let names
    try { names = readdirSync(here) } catch { continue }
    for (const name of names) if (name !== 'device.json') rmSync(path.join(here, name), { recursive: true, force: true })
    if (!names.includes('device.json')) rmSync(here, { recursive: true, force: true })
  }
  forgetting.delete(origin)
}
