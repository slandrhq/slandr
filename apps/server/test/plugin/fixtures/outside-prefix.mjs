// A plugin whose migration makes a table outside its own (plugins.test.mjs): Slandr won't start with it, and runs none
// of its migrations (neither table is made).
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export default {
  name: 'test-outside',
  api: 1,
  migrations: { folder: path.join(path.dirname(fileURLToPath(import.meta.url)), 'outside-migrations') },
  async register(ctx) {
    await ctx.routes((r) => { r.get('/ping', async () => ({ plugin: 'test-outside' })) })
  },
}
