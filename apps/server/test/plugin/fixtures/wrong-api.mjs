// A plugin written for another Plugin API major (plugins.test.mjs): Slandr won't start with it, saying so.
export default {
  name: 'test-wrong-api',
  api: 2,
  async register(ctx) {
    await ctx.routes((r) => { r.get('/ping', async () => ({ plugin: 'test-wrong-api' })) })
  },
}
