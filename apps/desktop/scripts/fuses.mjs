// The fuses read back (0.10.0 DA, S90): electron-builder flips them in each package's Electron binary from
// electron-builder.yml's electronFuses; this reads them back from the binary itself and fails on any that differs, so a
// release can't ship an app that runs as plain Node, takes NODE_OPTIONS or an inspector, keeps its cookies in plain
// text or loads its code from outside its archive.
//   node apps/desktop/scripts/fuses.mjs <apps/dist>     (each *-unpacked folder's Electron, after package.mjs)
// @electron/fuses is electron-builder's own (through app-builder-lib), so nothing is added to install for this.
import { createRequire } from 'node:module'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// electron-builder.yml's names, in @electron/fuses' FuseV1Options
export const OPTION = {
  runAsNode: 'RunAsNode',
  enableCookieEncryption: 'EnableCookieEncryption',
  enableNodeOptionsEnvironmentVariable: 'EnableNodeOptionsEnvironmentVariable',
  enableNodeCliInspectArguments: 'EnableNodeCliInspectArguments',
  enableEmbeddedAsarIntegrityValidation: 'EnableEmbeddedAsarIntegrityValidation',
  onlyLoadAppFromAsar: 'OnlyLoadAppFromAsar',
  grantFileProtocolExtraPrivileges: 'GrantFileProtocolExtraPrivileges',
}

/** electron-builder.yml's electronFuses block, as { name: true|false }. */
export function fusesInConfig(yml) {
  // Line ends as Git checks the file out: Windows' runner gives \r\n, which read as no fuses at all (0.10.0's release run)
  yml = yml.replace(/\r\n/g, '\n')
  const block = /^electronFuses:\n((?: {2}[^\n]*\n?)+)/m.exec(yml)?.[1] ?? ''
  const out = {}
  for (const [, name, value] of block.matchAll(/^ {2}(\w+): (true|false)\s*(?:#.*)?$/gm)) out[name] = value === 'true'
  return out
}

// A fuse's state in the wire: '1' on, '0' off (@electron/fuses' FuseState, which its index doesn't export)
export const ON = 0x31
export const OFF = 0x30

/** Each fuse that differs between the wire read from a binary and what's wanted, in words. */
export function mismatches(wire, wanted, { FuseV1Options }) {
  const wrong = []
  for (const [name, on] of Object.entries(wanted)) {
    const index = FuseV1Options[OPTION[name]]
    if (index === undefined) { wrong.push(`${name}: not a fuse this check knows`); continue }
    const state = wire[index]
    if (state !== (on ? ON : OFF)) wrong.push(`${name}: ${state === ON ? 'on' : state === OFF ? 'off' : `state ${state}`}, wanted ${on ? 'on' : 'off'}`)
  }
  return wrong
}

/** @electron/fuses, found through electron-builder (app-builder-lib depends on it). */
export function loadFuses() {
  const fromApp = createRequire(path.join(app, 'package.json'))
  const builder = createRequire(fromApp.resolve('electron-builder/package.json'))
  const lib = createRequire(builder.resolve('app-builder-lib/package.json'))
  return lib('@electron/fuses')
}

/** The Electron binary in a packaged folder: its largest file (the app's executable, about 200 MB). */
export function binaryIn(dir) {
  let best = null
  for (const name of readdirSync(dir)) {
    const at = path.join(dir, name)
    const st = statSync(at)
    if (st.isFile() && (!best || st.size > best.size)) best = { at, size: st.size }
  }
  return best?.at ?? null
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dist = path.resolve(process.argv[2] ?? path.join(app, '..', 'dist'))
  const wanted = fusesInConfig(readFileSync(path.join(app, 'electron-builder.yml'), 'utf8'))
  if (Object.keys(wanted).length !== Object.keys(OPTION).length) { console.error(`electron-builder.yml's electronFuses names ${Object.keys(wanted).length} fuses, not ${Object.keys(OPTION).length}`); process.exit(1) }
  const fuses = loadFuses()
  const folders = readdirSync(dist).filter((n) => n.endsWith('-unpacked')).map((n) => path.join(dist, n))
  if (!folders.length) { console.error(`No packaged app (*-unpacked) in ${dist}`); process.exit(1) }
  let bad = 0
  for (const folder of folders) {
    const binary = binaryIn(folder)
    const wire = await fuses.getCurrentFuseWire(binary)
    const wrong = mismatches(wire, wanted, fuses)
    if (wrong.length) { bad++; console.error(`${path.relative(dist, binary)}: ${wrong.join('; ')}`) }
    else console.log(`${path.relative(dist, binary)}: the ${Object.keys(wanted).length} fuses as electron-builder.yml says (${Object.entries(wanted).map(([n, on]) => `${n} ${on ? 'on' : 'off'}`).join(', ')})`)
  }
  process.exit(bad ? 1 : 0)
}
