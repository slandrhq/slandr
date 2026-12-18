import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

/**
 * This server's version, from its package.json: the nearest one up from
 * here (apps/server in development, /app in the container). Every package
 * carries the release's version.
 */
function findVersion(dir = dirname(fileURLToPath(import.meta.url))): string {
  const file = join(dir, 'package.json')
  if (existsSync(file)) {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string }
    if (pkg.name === '@slandr/server' && pkg.version) return pkg.version
  }
  return dirname(dir) === dir ? 'unknown' : findVersion(dirname(dir))
}

export const VERSION = findVersion()
