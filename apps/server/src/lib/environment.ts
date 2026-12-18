import { createRequire } from 'module'
import { existsSync } from 'fs'
import { dirname, resolve } from 'path'

/**
 * The server's first import (app.ts), before anything else is loaded (0.10.0, K1 fix round 1). An unset NODE_ENV is
 * production for Slandr (config.ts, K1-D2), but modules that read process.env.NODE_ENV themselves as they load saw it
 * unset: Better Auth answered /api/auth/error with its development page (200, an HTML page of its own) where production
 * redirects. So the nearest .env is read here first (as config.ts reads it: a NODE_ENV there wins), and an unset (or
 * empty) NODE_ENV is then set to production for everyone. `nodeEnvWasSet`: whether anything set it, for the warning.
 */
function findEnvFile(dir = process.cwd()): string | undefined {
  const file = resolve(dir, '.env')
  if (existsSync(file)) return file
  return dirname(dir) === dir ? undefined : findEnvFile(dirname(dir))
}
const envFile = findEnvFile()
if (envFile) createRequire(import.meta.url)('dotenv').config({ path: envFile, quiet: true })
export const nodeEnvWasSet = !!process.env.NODE_ENV
process.env.NODE_ENV ||= 'production'
