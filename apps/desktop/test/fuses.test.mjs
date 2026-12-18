// The fuses (0.10.0 DA, S90): electron-builder.yml asks for seven (run as Node off, cookie encryption on, NODE_OPTIONS
// and the inspect arguments off, the asar's integrity checked, the app loaded only from the asar, no extra file://
// privileges), and scripts/fuses.mjs, which release.yml runs on each package, reads a wire the way @electron/fuses
// gives it and names every fuse that differs. Plain Node: the packaged binaries are read in release.yml (and were read
// by hand once, for 0.10.0).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OFF, ON, OPTION, fusesInConfig, mismatches } from '../scripts/fuses.mjs'

const yml = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../electron-builder.yml'), 'utf8')
const WANTED = {
  runAsNode: false,
  enableCookieEncryption: true,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true,
  grantFileProtocolExtraPrivileges: false,
}
// @electron/fuses 1.8's FuseV1Options (the wire's index of each)
const FuseV1Options = { RunAsNode: 0, EnableCookieEncryption: 1, EnableNodeOptionsEnvironmentVariable: 2, EnableNodeCliInspectArguments: 3, EnableEmbeddedAsarIntegrityValidation: 4, OnlyLoadAppFromAsar: 5, LoadBrowserProcessSpecificV8Snapshot: 6, GrantFileProtocolExtraPrivileges: 7 }

test('electron-builder.yml flips the seven fuses, each the way the plan says', () => {
  assert.deepEqual(fusesInConfig(yml), WANTED)
  // As Windows checks it out (0.10.0's release run read 0 fuses there)
  assert.deepEqual(fusesInConfig(yml.replace(/\r?\n/g, '\r\n')), WANTED)
  assert.deepEqual(Object.keys(OPTION).sort(), Object.keys(WANTED).sort())
})

test('the read-back names each fuse that differs, and passes a wire that matches', () => {
  // Electron 44's own wire, unflipped (read from node_modules/electron's binary): 1 0 1 1 0 0 0 1 1
  const stock = { version: '1', 0: ON, 1: OFF, 2: ON, 3: ON, 4: OFF, 5: OFF, 6: OFF, 7: ON, 8: ON }
  assert.equal(mismatches(stock, WANTED, { FuseV1Options }).length, 7)
  const flipped = { ...stock }
  for (const [name, on] of Object.entries(WANTED)) flipped[FuseV1Options[OPTION[name]]] = on ? ON : OFF
  assert.deepEqual(mismatches(flipped, WANTED, { FuseV1Options }), [])
  assert.deepEqual(mismatches({ ...flipped, 0: ON }, WANTED, { FuseV1Options }), ['runAsNode: on, wanted off'])
  assert.deepEqual(mismatches({ ...flipped, 1: 0x72 }, WANTED, { FuseV1Options }), ['enableCookieEncryption: state 114, wanted on'])
})
