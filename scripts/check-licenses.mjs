// A license check (0.9.1), run by CI: no production dependency may carry a
// license that clashes with the AGPL, the Extension Exception or commercial
// licensing of the same code (Candr). Permissive licenses pass; copyleft
// ones fail unless named below with a reason (sharp's libvips is LGPL, which
// a dynamically linked library may be). So do ones whose license pnpm can't
// read, until someone reads the file they ship and names them below.
//   node scripts/check-licenses.mjs            reads `pnpm licenses list --prod --json`
//   node scripts/check-licenses.mjs < list.json  checks a saved listing
import { execSync } from 'node:child_process'

const ALLOWED = new Set([
  'MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0',
  'Python-2.0', 'MIT-0', 'Zlib', 'WTFPL', 'CC-BY-4.0', 'CC-BY-3.0', 'Artistic-2.0', 'MPL-2.0', 'OFL-1.1', 'BSD-2-Clause-Patent',
])
// Packages allowed with a non-permissive license, each with why.
const exceptions = new Map(Object.entries({
  // sharp's prebuilt libvips (LGPL-3.0-or-later): a library the server links to, unchanged, as the LGPL allows.
  '@img/sharp-libvips-linux-x64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-linux-arm64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-linuxmusl-x64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-linuxmusl-arm64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-darwin-x64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-darwin-arm64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-win32-x64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-win32-ia32': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-win32-arm64': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-linux-s390x': 'LGPL-3.0-or-later',
  '@img/sharp-libvips-linux-ppc64': 'LGPL-3.0-or-later',
}))

// Packages whose package.json doesn't say their license in a way pnpm can
// read, though the license file they ship is a permissive one. Each was
// read by hand, and is named with its version: a new version gets read again.
const readByHand = new Map(Object.entries({
  // The desktop app's D-Bus library (dbus-next) brings these three.
  // Its LICENSE is the MIT text; package.json calls it "MIT/X11".
  '@nornagon/put@0.0.8': 'MIT/X11',
  // Its LICENSE is Apache-2.0 (Google's JSBI); package.json has no license field.
  'jsbi@2.0.5': 'Unknown',
  // Its LICENCE is the MIT text (Dominic Tarr); package.json has no license field.
  'map-stream@0.1.0': 'Unknown',
}))

/** Whether an SPDX expression is made only of allowed licenses ("MIT OR Apache-2.0", "(MIT AND CC0-1.0)"). */
function allowed(expression) {
  const parts = expression.replace(/[()]/g, ' ').split(/\s+(?:OR|AND)\s+|\s+/).filter(Boolean)
  if (parts.length === 0) return false
  // "A OR B" passes when any alternative is allowed; "A AND B" needs all. Without
  // parsing precedence, OR anywhere means any-allowed is enough.
  return / OR /.test(expression) ? parts.some((p) => ALLOWED.has(p)) : parts.every((p) => ALLOWED.has(p))
}

async function listing() {
  if (!process.stdin.isTTY) {
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString('utf8').trim()
    if (text) return JSON.parse(text)
  }
  return JSON.parse(execSync('pnpm licenses list --prod --json', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))
}

const data = await listing()
if (data.error) {
  console.error(`pnpm couldn't list the licenses: ${data.error.message ?? JSON.stringify(data.error)}`)
  process.exit(2)
}
const failures = []
let count = 0
for (const [license, packages] of Object.entries(data)) {
  for (const pkg of packages) {
    count++
    if (allowed(license)) continue
    if (exceptions.get(pkg.name) === license) continue
    const versions = pkg.versions ?? []
    if (versions.length && versions.every((v) => readByHand.get(`${pkg.name}@${v}`) === license)) continue
    failures.push(`${pkg.name}@${(pkg.versions ?? []).join(', ')}: ${license}`)
  }
}
if (failures.length) {
  console.error(`${failures.length} dependenc${failures.length === 1 ? 'y has' : 'ies have'} a license that isn't allowed:`)
  for (const f of failures) console.error(`  ${f}`)
  console.error('\nAllowed: permissive licenses (MIT, ISC, BSD, Apache-2.0…). A copyleft dependency clashes with licensing the same code commercially; replace it, or add it to the exceptions in scripts/check-licenses.mjs with the reason.')
  process.exit(1)
}
console.log(`${count} production dependencies, every license allowed.`)
