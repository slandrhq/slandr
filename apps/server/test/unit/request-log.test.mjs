// What the server's log says of a request (0.9.19, part eleven): its method and path, never its query string (a magic
// link's ?token=, a sign-in provider's ?code=&state=), in the log's own lines and in Health's Recent errors.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorText, requestForLog } from '../../src/lib/errorLog.ts'

test('the log’s request: method and path, the query string left out', () => {
  assert.deepEqual(requestForLog({ method: 'GET', url: '/api/auth/magic-link/verify?token=s3cr3tt0k3n&callbackURL=%2F' }), { method: 'GET', url: '/api/auth/magic-link/verify' })
  assert.deepEqual(requestForLog({ method: 'GET', url: '/api/auth/oauth2/callback/discord?code=abc123&state=xyz789' }), { method: 'GET', url: '/api/auth/oauth2/callback/discord' })
  assert.deepEqual(requestForLog({ method: 'POST', url: '/api/messages' }), { method: 'POST', url: '/api/messages' })
})

test('an error’s line names the request without its query string', () => {
  const line = errorText([{ req: { method: 'GET', url: '/api/auth/callback/google?code=4%2F0Adeu5B&state=st4te' }, err: new Error('provider said no') }, 'sign-in failed'])
  assert.ok(line.endsWith('· GET /api/auth/callback/google'), line)
  assert.ok(!/code=|state=|4%2F0Adeu5B|st4te/.test(line), line)
})
