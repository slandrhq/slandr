// Makes one of the keys that sign the app's updates (0.10.0 K10): the key ceremony's tool, run by the release
// manager on their own computer, never in CI, on a server or in an assistant's session.
//
//   node apps/desktop/scripts/update-key.mjs --out "$env:USERPROFILE\.slandr-keys" --name current   (PowerShell)
//   node apps/desktop/scripts/update-key.mjs --out "$env:USERPROFILE\.slandr-keys" --name next
//
// Asks twice for a passphrase (from the terminal, not echoed; never a flag or a variable), writes the key, encrypted
// with it, as <out>/slandr-update-<name>.key (scripts/signing.mjs has the format), and prints the line for
// src/updateKeys.js (the key's id and public half; public keys aren't secret). Refuses a folder inside a Git
// checkout (this repository or any other), in OneDrive, or, under WSL, in WSL's home, and never overwrites a file.
// Lose both keys and every installed app needs a reinstall by hand; keep each passphrase in a password manager.
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { KEY_NAME, MIN_PASSPHRASE, keyFileName, keyLine, openKey, readPassphrase, sealKey } from './signing.mjs'
import { keyId, publicX } from '../src/updateSignature.js'

const argv = process.argv.slice(2)
const value = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const fail = (message) => { console.error(`Error: ${message}`); process.exit(1) }

const out = value('out'), name = value('name')
if (!out || !name) fail('usage: update-key.mjs --out <folder> --name current|next')
if (!KEY_NAME.test(name)) fail(`--name ${name}: lower-case letters, digits and dashes (current, next)`)

// The folder, as it really is (the nearest part that exists, with links resolved)
const wanted = path.resolve(out)
let existing = wanted
while (!existsSync(existing)) existing = path.dirname(existing)
const real = path.join(realpathSync(existing), path.relative(existing, wanted))
const inside = (dir, parent) => { const r = path.relative(parent, dir); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) }
for (let dir = real; ; dir = path.dirname(dir)) {
  if (existsSync(path.join(dir, '.git'))) fail(`${wanted} is inside a Git checkout (${dir}): an update key never goes in a repository`)
  if (path.dirname(dir) === dir) break
}
if (real.split(/[\\/]/).some((part) => /^onedrive\b/i.test(part))) fail(`${wanted} is in OneDrive: an update key stays off anything that syncs it elsewhere`)
const wsl = process.platform === 'linux' && (() => { try { return /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8')) } catch { return false } })()
if (wsl && inside(real, os.homedir())) fail(`${wanted} is in WSL's home: make the keys on Windows itself (node in PowerShell), in %USERPROFILE%\\.slandr-keys`)
const file = path.join(real, keyFileName(name))
if (existsSync(file)) fail(`${file} is already there: a key is never overwritten (move it away first if you mean to replace it)`)

let passphrase
try {
  console.error(`A passphrase for the ${name} key: at least ${MIN_PASSPHRASE} characters, kept in your password manager. Lose it and the key is gone.`)
  passphrase = await readPassphrase('Passphrase: ')
  if ([...passphrase].length < MIN_PASSPHRASE) fail(`that passphrase is shorter than ${MIN_PASSPHRASE} characters`)
  if (await readPassphrase('The same again: ') !== passphrase) fail('the two passphrases differ; nothing was written')
} catch (error) { fail(error.message) }

const { privateKey } = generateKeyPairSync('ed25519')
const text = sealKey(privateKey, { name, passphrase })
// Opened again before it's kept, so a file that couldn't be opened is never the only copy
if (keyId(openKey(text, passphrase)) !== keyId(privateKey)) fail('the key file didn\'t open again; nothing was written')
mkdirSync(real, { recursive: true, mode: 0o700 })
writeFileSync(file, text, { flag: 'wx', mode: 0o600 })

console.log(`Wrote ${file} (key ${keyId(privateKey)}).`)
console.log(`For apps/desktop/src/updateKeys.js, in place of the ${name} line:`)
console.log(`  ${keyLine({ role: name, id: keyId(privateKey), x: publicX(privateKey) })}`)
