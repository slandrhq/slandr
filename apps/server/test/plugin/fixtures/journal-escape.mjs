// A plugin whose journal names a migration outside its folder (plugins.test.mjs): Drizzle would run it, the lint
// would never have read it, so Slandr won't start with it.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export default {
  name: 'test-escape',
  api: 1,
  migrations: { folder: path.join(path.dirname(fileURLToPath(import.meta.url)), 'escape-migrations') },
}
