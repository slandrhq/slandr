// A plugin whose migration hides statements after a string that looks like a comment (plugins.test.mjs): refused at
// start, the statements named, none of its migrations run.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export default {
  name: 'test-hidden',
  api: 1,
  migrations: { folder: path.join(path.dirname(fileURLToPath(import.meta.url)), 'hidden-migrations') },
}
