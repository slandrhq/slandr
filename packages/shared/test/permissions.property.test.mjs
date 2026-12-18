// The permission checks' laws, as properties (0.10.0, K2 A5): the interface's hasPermission and hasInstanceAccess
// (@slandr/interface, re-exported here as the same objects: interfacePermissions.test.mjs) and the instance rank helpers
// (schemas/instance.ts), asked with generated accounts and roles. The ids (I1–I8, S13) are those of 0.10.0's review of
// the access core, B5 and B6 two of its authorization laws ("nobody can flip a bit they don't hold", "outranking is
// never mutual"). The
// server's access core has its own file (apps/server/test/unit/access.property.test.mjs).
//   pnpm --filter @slandr/shared test
//   PROPERTY_SEED=12345 node --test test/permissions.property.test.mjs   (another seed; printed at the start)
// A law the code breaks today lands as a `todo` naming its finding (it reports and doesn't fail) until the fix removes
// the `todo`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import {
  ALL_INSTANCE_PERMISSIONS, ALL_PERMISSIONS, CreateInstanceRoleSchema, INSTANCE_ADMIN_PERMISSIONS, InstancePermissions, Permissions, UpdateInstanceRoleSchema,
  canAnswerResetRequest, canChangeInstanceBits, canEditRole, canGrantRole, canManageAccount, canOpenInstanceAdmin, hasInstanceAccess, hasPermission,
} from '../dist/index.js'

const SEED = Number(process.env.PROPERTY_SEED ?? 20261103)
const RUNS = 500
console.log(`# permission properties: seed ${SEED}, ${RUNS} runs each`)
const holds = (arb, law) => fc.assert(fc.property(arb, law), { seed: SEED, numRuns: RUNS })

const P = Permissions, I = InstancePermissions
const SERVER_BITS = Object.values(P)
const INSTANCE_BITS = Object.values(I)
// Candr's reserved bits (24–30): an instance role may hold them; Slandr's checks must treat them as any other bit
const CANDR = 0x7f000000

// ------------------------------------------------------------------
// hasPermission (server bits)
// ------------------------------------------------------------------

const bits = fc.oneof({ weight: 4, arbitrary: fc.bigUintN(35) }, { weight: 1, arbitrary: fc.bigUintN(64) })

test('S13: Administrator answers yes to every bit (so a ServerAccess is asked with can(), which takes off what a lock withholds)', () => {
  holds(fc.tuple(bits, fc.constantFrom(...SERVER_BITS)), ([b, p]) => {
    assert.equal(hasPermission(b | P.ADMINISTRATOR, p), true)
  })
})

test('hasPermission: Administrator, or any asked bit held; the same for a bigint, a decimal string and a number', () => {
  holds(fc.tuple(bits, bits), ([b, p]) => {
    const want = (b & P.ADMINISTRATOR) !== 0n || (b & p) !== 0n
    assert.equal(hasPermission(b, p), want)
    assert.equal(hasPermission(String(b), p), want)
    if (b <= BigInt(Number.MAX_SAFE_INTEGER)) assert.equal(hasPermission(Number(b), p), want)
    // nothing asked, nothing held, but for Administrator
    assert.equal(hasPermission(b, 0n), (b & P.ADMINISTRATOR) !== 0n)
  })
})

test('hasPermission: undefined bits above the 35 defined change nothing about the defined ones', () => {
  holds(fc.tuple(bits, fc.bigUintN(64), fc.constantFrom(...SERVER_BITS)), ([b, junk, p]) => {
    assert.equal(hasPermission((b & ALL_PERMISSIONS) | (junk & ~ALL_PERMISSIONS), p), hasPermission(b & ALL_PERMISSIONS, p))
  })
})

// ------------------------------------------------------------------
// Instance access and the rank helpers
// ------------------------------------------------------------------

const instanceBits = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 0, max: 2 ** 23 - 1 }) },
  { weight: 1, arbitrary: fc.tuple(fc.integer({ min: 0, max: 2 ** 23 - 1 }), fc.integer({ min: 0, max: CANDR })).map(([a, b]) => a | (b & CANDR)) },
)
const account = fc.oneof(
  { weight: 1, arbitrary: fc.record({ isCreator: fc.constant(true), permissions: fc.constant(ALL_INSTANCE_PERMISSIONS), role: fc.constant(null), rank: fc.constant(null), passwordFirst: fc.boolean() }) },
  { weight: 5, arbitrary: fc.record({ isCreator: fc.constant(false), permissions: instanceBits, role: fc.constant(null), rank: fc.integer({ min: 0, max: 10 }), passwordFirst: fc.boolean() }) },
)
const rankOf = (a) => (a.isCreator ? Infinity : a.rank ?? 0)
const position = fc.integer({ min: 0, max: 12 })

test('I1: never the Creator; the Creator everyone else; otherwise strictly below, or the same level only to take it away with Remove admins', () => {
  holds(fc.tuple(account, account, fc.boolean()), ([a, t, removingOwnLevel]) => {
    const got = canManageAccount(a, t, { removingOwnLevel })
    if (t.isCreator) return assert.equal(got, false)
    if (a.isCreator) return assert.equal(got, true)
    const mine = rankOf(a), theirs = rankOf(t)
    assert.equal(got, theirs < mine || (removingOwnLevel && theirs === mine && (a.permissions & I.REMOVE_ADMINS) !== 0))
    // same level, without taking it away: never
    if (theirs === mine) assert.equal(canManageAccount(a, t), false)
  })
})

test('B6: managing an account is never mutual (but the same level taking it away, with Remove admins on both sides)', () => {
  holds(fc.tuple(account, account), ([a, b]) => {
    assert.equal(canManageAccount(a, b) && canManageAccount(b, a), false)
    assert.equal(canAnswerResetRequest(a, b) && canAnswerResetRequest(b, a), false)
  })
})

test('I2: a role below your own, or your own with Add admins; the Creator any', () => {
  holds(fc.tuple(account, position), ([a, pos]) => {
    const got = canGrantRole(a, pos)
    if (a.isCreator) return assert.equal(got, true)
    if (pos > rankOf(a)) assert.equal(got, false)
    else if (pos === rankOf(a)) assert.equal(got, (a.permissions & I.ADD_ADMINS) !== 0)
    else assert.equal(got, true)
  })
})

test('I3: editing, moving or deleting a role: strictly below your own, or the Creator', () => {
  holds(fc.tuple(account, position), ([a, pos]) => {
    assert.equal(canEditRole(a, pos), a.isCreator || pos < rankOf(a))
  })
})

const below31 = fc.integer({ min: 0, max: 2 ** 31 - 1 })

test('I4 / B5: only bits you hold are switched, the Creator any; no change is always allowed', () => {
  holds(fc.tuple(account, below31, below31), ([a, x, y]) => {
    assert.equal(canChangeInstanceBits(a, x, x), true)
    assert.equal(canChangeInstanceBits(a, x, y), a.isCreator || ((x ^ y) & ~a.permissions) === 0)
  })
})

// S67 (W2-5): the column is int4 and the schemas have no upper bound, so 2^31 and over gives a 500, and `^` and `&` are
// 32-bit, so 2^32 + a held bit passed canChangeInstanceBits on its low half. Fixed in 0.10.0 F9b: the schemas stop at
// 2^31 − 1, and canChangeInstanceBits refuses any value outside it.
test('I4: an instance role\'s permissions of 2^31 or more are refused by the schemas', () => {
  holds(fc.integer({ min: 2 ** 31, max: Number.MAX_SAFE_INTEGER }), (p) => {
    assert.equal(CreateInstanceRoleSchema.safeParse({ name: 'Staff', permissions: p }).success, false, `create took ${p}`)
    assert.equal(UpdateInstanceRoleSchema.safeParse({ permissions: p }).success, false, `update took ${p}`)
  })
})

test('I4: bits above 2^31 nobody holds aren\'t switched on by their low half', () => {
  holds(fc.tuple(account.filter((a) => !a.isCreator), fc.integer({ min: 1, max: 2 ** 20 })), ([a, high]) => {
    const after = high * 2 ** 32 + (a.permissions & INSTANCE_BITS.reduce((x, b) => x | b, 0))
    assert.equal(canChangeInstanceBits(a, a.permissions, after), false, `${after} passed for ${a.permissions}`)
  })
})

test('I5: an account with no password that runs the instance holds none of what runs it, the Creator included, and keeps the rest', () => {
  holds(fc.tuple(account, fc.constantFrom(...INSTANCE_BITS)), ([a, p]) => {
    const got = hasInstanceAccess(a, p)
    if (a.passwordFirst && (p & INSTANCE_ADMIN_PERMISSIONS) !== 0) return assert.equal(got, false)
    assert.equal(got, a.isCreator || (a.permissions & p) !== 0)
    assert.equal(hasInstanceAccess(null, p), false)
  })
})

test('I5: the hosting bits are what passwordFirst leaves alone', () => {
  const hosting = I.OWN_SERVERS | I.UNLIMITED_SERVERS | I.HOST_INVITES | I.MAKE_BOTS | I.IMPORT_SERVERS
  assert.equal(INSTANCE_ADMIN_PERMISSIONS, ALL_INSTANCE_PERMISSIONS & ~hosting)
})

test('I7: answering a forgotten-password request: strictly below, never the Creator', () => {
  holds(fc.tuple(account, account), ([a, t]) => {
    const got = canAnswerResetRequest(a, t)
    if (t.isCreator) return assert.equal(got, false)
    if (a.isCreator) return assert.equal(got, true)
    assert.equal(got, rankOf(t) < rankOf(a))
    if (rankOf(t) === rankOf(a)) assert.equal(got, false)
  })
})

test('Instance admin opens for the Creator and any role with a bit that runs the instance, never before a password', () => {
  holds(account, (a) => {
    assert.equal(canOpenInstanceAdmin(a), !a.passwordFirst && (a.isCreator || (a.permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0))
    assert.equal(canOpenInstanceAdmin(null), false)
  })
})
