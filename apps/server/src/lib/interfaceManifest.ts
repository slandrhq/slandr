import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The Public Interface's manifest (0.9.21, scripts/interface/manifest.mjs): what this release designates for programs
 * that extend Slandr, served at GET /api/instance/interface. The server image carries it as /app/PUBLIC-INTERFACE.json
 * (the Dockerfile copies interface/manifest.json); from the source it's the repository's own file. Read once.
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const PLACES = [
  path.resolve(here, '../PUBLIC-INTERFACE.json'), // the image: /app/dist/app.js → /app/PUBLIC-INTERFACE.json
  path.resolve(here, '../../../interface/manifest.json'), // apps/server/dist, built from the source
  path.resolve(here, '../../../../interface/manifest.json'), // apps/server/src/lib, run from the source
]

let kept: string | null | undefined

/** The manifest's text as it was built, or null when this server carries none. */
export function interfaceManifest(): string | null {
  if (kept === undefined) {
    const file = PLACES.find((p) => existsSync(p))
    kept = file ? readFileSync(file, 'utf8') : null
  }
  return kept
}
