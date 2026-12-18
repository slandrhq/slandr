// What the release tools share for signing updates (0.10.0 K10): the passphrase from the terminal, the encrypted key
// file update-key.mjs writes and upload.mjs opens, and the test keys a test build trusts.
//
// The key file is JSON, `slandr-update-key/1`: the key's name, id and public half in the clear, and its private half
// (PKCS#8) encrypted with AES-256-GCM under a key scrypt derives from the passphrase (N 2^17, r 8, p 1: about 128 MB
// and a fraction of a second per try). Not an encrypted PKCS#8 PEM: Node writes those with PBKDF2 at 2048 iterations,
// which makes each guess at a passphrase far cheaper.
import { createCipheriv, createDecipheriv, createPrivateKey, randomBytes, scryptSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { keyId, publicX } from '../src/updateSignature.js'

const here = path.dirname(fileURLToPath(import.meta.url))
export const KEY_FORMAT = 'slandr-update-key/1'
export const KEY_NAME = /^[a-z][a-z0-9-]{0,31}$/
export const MIN_PASSPHRASE = 12
const KDF = { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 }
const MAXMEM = 512 * 1024 * 1024

/** The key file's name for a key's name. */
export const keyFileName = (name) => `slandr-update-${name}.key`

const derive = (passphrase, kdf) => scryptSync(Buffer.from(passphrase.normalize('NFC'), 'utf8'), Buffer.from(kdf.salt, 'base64'), 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: MAXMEM })
const bound = (f) => Buffer.from(JSON.stringify([f.format, f.name, f.id, f.x, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher]), 'utf8')

/** The key file's text for an Ed25519 private key, sealed with the passphrase. */
export function sealKey(privateKey, { name, passphrase }) {
  if (!KEY_NAME.test(name)) throw new Error(`not a key name: ${name}`)
  const file = { format: KEY_FORMAT, name, id: keyId(privateKey), x: publicX(privateKey), kdf: { ...KDF, salt: randomBytes(16).toString('base64') }, cipher: 'aes-256-gcm' }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derive(passphrase, file.kdf), iv)
  cipher.setAAD(bound(file))
  const sealed = Buffer.concat([cipher.update(privateKey.export({ format: 'der', type: 'pkcs8' })), cipher.final()])
  return `${JSON.stringify({ ...file, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), key: sealed.toString('base64') }, null, 2)}\n`
}

/** The key file's public part, read without the passphrase: `{ name, id, x }`. Throws on anything else. */
export function keyFileInfo(text) {
  let file
  try { file = JSON.parse(text) } catch { file = null }
  if (file?.format !== KEY_FORMAT) throw new Error(`not an update key made by scripts/update-key.mjs (${KEY_FORMAT})`)
  const kdf = file.kdf ?? {}
  const sane = kdf.name === 'scrypt' && Number.isInteger(kdf.N) && kdf.N >= 2 ** 14 && kdf.N <= 2 ** 20 && (kdf.N & (kdf.N - 1)) === 0 && kdf.r === 8 && kdf.p >= 1 && kdf.p <= 4 && typeof kdf.salt === 'string'
  if (!sane || file.cipher !== 'aes-256-gcm' || !KEY_NAME.test(file.name ?? '') || typeof file.id !== 'string' || typeof file.x !== 'string') throw new Error('the update key file is damaged')
  return file
}

/** Opens a key file with its passphrase: the Ed25519 private KeyObject, checked against the file's id and public half. */
export function openKey(text, passphrase) {
  const file = keyFileInfo(text)
  let der
  try {
    // The whole 16-byte tag or nothing: without authTagLength, GCM checks only as many bytes as the file gives (0.10.0 K6)
    const decipher = createDecipheriv('aes-256-gcm', derive(passphrase, file.kdf), Buffer.from(file.iv, 'base64'), { authTagLength: 16 })
    decipher.setAAD(bound(file))
    decipher.setAuthTag(Buffer.from(file.tag, 'base64'))
    der = Buffer.concat([decipher.update(Buffer.from(file.key, 'base64')), decipher.final()])
  } catch {
    throw new Error('That passphrase doesn\'t open this key')
  }
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  if (key.asymmetricKeyType !== 'ed25519' || keyId(key) !== file.id || publicX(key) !== file.x) throw new Error('the update key file is damaged')
  return key
}

let pending = ''
const ENDS = ['end', 'close', 'error']
/**
 * Asks for a passphrase on the terminal without echoing it. Never from a flag, a variable or a pipe: without a
 * terminal it stops.
 */
export function readPassphrase(prompt, { input = process.stdin, output = process.stderr } = {}) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new Error('The passphrase is asked from a terminal, never a pipe: run this in one (on Windows, PowerShell or Windows Terminal)'))
  }
  return new Promise((resolve, reject) => {
    let value = ''
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      input.removeListener('data', onData)
      // (a terminal that closed can't be set back or written to: what that says, onEnd still takes, and it's done)
      try { input.setRawMode(false) } catch {}
      input.pause()
      try { output.write('\n') } catch {}
      for (const event of ENDS) input.removeListener(event, onEnd)
      if (error) reject(error); else resolve(value)
    }
    const take = (text) => {
      const chars = [...text]
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i]
        if (ch === '\r' || ch === '\n') { pending = chars.slice(i + 1).join('').replace(/^\n/, ''); finish(); return true }
        // (Ctrl-C, read raw as a character: a stop, said as the signal it would have been; fix round 4, 1.0.0)
        if (ch === '\u0003') { pending = ''; finish(Object.assign(new Error('Stopped'), { signal: 'SIGINT' })); return true }
        if (ch === '\u0004' && !value) { pending = ''; finish(new Error('Stopped')); return true }
        if (ch === '\u007f' || ch === '\b') value = [...value].slice(0, -1).join('')
        else if (ch >= ' ') value += ch
      }
      return false
    }
    function onData(chunk) { take(String(chunk)) }
    // (the terminal closed, or its input ended or failed: a stop, said as the hang-up it is; before, the promise never
    // settled and Node ended with 13; fix round 5, A5 N3)
    function onEnd() { pending = ''; finish(Object.assign(new Error('Stopped'), { signal: 'SIGHUP' })) }
    // Echo off before the prompt shows, so nothing typed after it is ever echoed
    input.setRawMode(true)
    output.write(prompt)
    const left = pending
    pending = ''
    if (left && take(left)) return
    input.setEncoding('utf8')
    input.on('data', onData)
    for (const event of ENDS) input.on(event, onEnd)
    input.resume()
  })
}

/** The test keys (test/fixtures/test-update-keys.json): what a test build trusts, and what a real build must not. */
export function testKeys() {
  const fixture = JSON.parse(readFileSync(path.join(here, '../test/fixtures/test-update-keys.json'), 'utf8'))
  return fixture.keys.map(({ role, id, x }) => ({ role, id, x }))
}

/** The test key files, by role. */
export const testKeyFile = (role) => path.join(here, `../test/fixtures/TEST-ONLY-${keyFileName(role)}`)

/** updateKeys.js's text for a list of keys (a test build's own copy). */
export const keysModule = (keys, note) => `// ${note}\nexport const UPDATE_KEYS = Object.freeze([\n${keys.map((k) => `  ${keyLine(k)}`).join('\n')}\n])\n`

/** One entry of updateKeys.js, as the key ceremony pastes it. */
export const keyLine = ({ role, id, x }) => `Object.freeze({ role: '${role}', id: '${id}', x: '${x}' }),`
