// Report a problem from the desktop app's copy of the client (0.10.0 E3-1, fix round 1). The copy talks to instances back
// to 0.9.6; on 0.9.19 to 0.9.21 the server's details schema is strict and has no `curves`, so a report carrying it was
// refused (400 "Validation failed") and lost. The copy now sends `curves` only to an instance that says it runs 0.10.0 or
// later; the instance's own pages always do (they're its own build). Its own file: lib/desktop.ts reads
// window.slandrDesktop once, as it loads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CreateProblemReportSchema, ProblemDetailsSchema } from '@slandr/shared'

globalThis.window = { slandrDesktop: { version: '0.10.0', instance: { id: 'i', origin: 'https://kestrel.lan' }, keys: { backend: 'none' } }, location: { pathname: '/channels/0b8c1f2a-1111-4222-8333-944445555666/0b8c1f2a-1111-4222-8333-944445555667' }, innerWidth: 1080, innerHeight: 1920, devicePixelRatio: 1 }
globalThis.document = { documentElement: { dataset: { theme: 'paper' } } }
globalThis.__SLANDR_CLIENT_VERSION__ = '0.10.0'
const { CURVES_SINCE, gatherDetails, mayCarryCurves } = await import('../../src/lib/problemDetails.ts')

// 0.9.19–0.9.21's schema: today's details without `curves`, strict (git show v0.9.21:packages/shared/src/schemas/problemReports.ts)
const OldDetails = ProblemDetailsSchema.omit({ curves: true }).strict()
const oldServer = (details) => { const p = OldDetails.safeParse(details); return p.success ? 'taken' : `refused: ${p.error.issues.map((i) => `${i.code} ${(i.keys ?? []).join(',')}`).join('; ')}` }
const newServer = (details) => CreateProblemReportSchema.safeParse({ words: 'The call dropped', details, trail: [] }).success ? 'taken' : 'refused'

test('which instances get `curves`: the instance\'s own pages always; the desktop copy only from 0.10.0', () => {
  assert.equal(CURVES_SINCE, '0.10.0')
  for (const v of ['0.9.6', '0.9.19', '0.9.21', '', null, undefined]) assert.equal(mayCarryCurves(true, v), false, String(v))
  for (const v of ['0.10.0', '0.10.3', '0.11.0', '1.0.0']) assert.equal(mayCarryCurves(true, v), true, v)
  for (const v of ['0.9.21', undefined, '0.10.0']) assert.equal(mayCarryCurves(false, v), true, String(v))
})

// (1.0.0: encrypted messages aren't in this version, so no report carries `curves` to any instance: an older server's
// strict schema and today's both take the details)
test('1.0.0: the desktop copy\'s report carries no curves, to a 0.9.21 instance or a 1.0.0 one', () => {
  const toOld = gatherDetails('0.9.21'), toNew = gatherDetails('1.0.0'), unknown = gatherDetails(undefined)
  assert.ok(toOld.client.startsWith('Slandr desktop 0.10.0'), toOld.client)
  for (const d of [toOld, toNew, unknown]) assert.equal(d.curves, undefined)
  assert.equal(oldServer(toOld), 'taken')
  assert.equal(oldServer(toNew), 'taken')
  assert.equal(newServer(toNew), 'taken')
  // (a stored report of 0.10.x that carried them still parses: PROBLEM_CURVES stays in the schema)
  assert.equal(newServer({ ...toNew, curves: 'noble' }), 'taken')
})
