// A server module as 0.9.20 wrote one (plugins.test.mjs), named in SLANDR_MODULES: read with a warning, then refused
// (no `api`), so Slandr won't start with it.
export default {
  name: 'test-old-module',
  async register({ fastify }) { fastify.get('/api/test-old-module/ping', async () => ({ ok: true })) },
}
