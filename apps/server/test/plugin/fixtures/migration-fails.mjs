// A plugin whose migration fails as it runs (plugins.test.mjs): Slandr stops starting with the one line naming it, and
// none of that migration is kept (its first table isn't made). The suite drops the empty journal Drizzle made first.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export default {
  name: 'test-failing',
  api: 1,
  migrations: { folder: path.join(path.dirname(fileURLToPath(import.meta.url)), 'failing-migrations') },
}
