/**
 * pnpm --filter @slandr/server setup-code
 *
 * Prints the code first-run setup asks for (deploy/setup.sh shows it too).
 * Only the code itself goes to stdout, so scripts can capture it.
 */
import { getDb } from '../db/index.js'
import { getInstanceSettings } from '../lib/instance.js'
import { setupCode } from '../lib/setupCode.js'

const settings = await getInstanceSettings(getDb())
if (settings.setupCompletedAt) {
  console.error(`${settings.name} is already set up: first-run setup has no code to use.`)
  process.exit(1)
}
console.log(setupCode())
process.exit(0)
