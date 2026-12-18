// The access core's laws, as properties (0.10.0, K2 A5): lib/access.ts, lib/overrides.ts, lib/locks.ts' withheldFrom,
// moderation's outranksMember and lib/instanceAccess.ts' accessFrom, asked with generated roles, overrides, locks and
// looks rather than the cases a suite thought of. The ids (S1–S15, I6, I8) are those of 0.10.0's review of
// the access core, and B1–B7 its seven authorization laws; each test's name says what it holds. The interface's and
// shared's instance helpers have their own file (packages/shared/test/permissions.property.test.mjs).
//   pnpm --filter @slandr/server test:unit
//   PROPERTY_SEED=12345 node --import tsx --test test/unit/access.property.test.mjs   (another seed; printed at the start)
// A law that fails prints fast-check's counterexample, shrunk, with the seed and path to replay it. A law the code breaks
// today lands as a `todo` naming its finding (it reports and doesn't fail), until the fix removes the `todo`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import { PgDialect } from 'drizzle-orm/pg-core'
import { ALL_PERMISSIONS, INSTANCE_ADMIN_PERMISSIONS, InstancePermissions, Permissions, hasInstanceAccess } from '@slandr/shared'
import { adminViewStands, can, canChangeBits, channelPermissionsIn, effectivePermissions, mayGive, outranks, seesEveryChannel } from '../../src/lib/access.ts'
import { applyOverrides, overrideSource } from '../../src/lib/overrides.ts'
import { withheldFrom } from '../../src/lib/locks.ts'
import { accessFrom } from '../../src/lib/instanceAccess.ts'
import { outranksMember } from '../../src/routes/moderation/index.ts'
import { channelOverrides, memberRoles, roles } from '../../src/db/index.ts'

// A fixed seed, so CI answers the same every time; another one with PROPERTY_SEED
const SEED = Number(process.env.PROPERTY_SEED ?? 20261103)
const RUNS = 500
console.log(`# access properties: seed ${SEED}, ${RUNS} runs each`)
const holds = (arb, law) => fc.assert(fc.property(arb, law), { seed: SEED, numRuns: RUNS })
const holdsAsync = (arb, law) => fc.assert(fc.asyncProperty(arb, law), { seed: SEED, numRuns: RUNS })

const P = Permissions
const VIEW = P.VIEW_CHANNEL
const BITS = Object.entries(P)
const ONE_BIT = fc.constantFrom(...BITS.map(([, b]) => b))
// What a lock can withhold today (lockedBits, and invites to managers)
const LOCKABLE = [P.CREATE_INVITE, P.VIDEO, P.ATTACH_FILES, P.MENTION_EVERYONE]
const orAll = (list) => list.reduce((a, b) => a | b, 0n)

// Any defined server bits; sometimes arbitrary 64-bit values, whose undefined bits must do nothing
const perms = fc.oneof({ weight: 4, arbitrary: fc.bigUintN(35) }, { weight: 1, arbitrary: fc.bigUintN(64) })
// What the locks withhold: any of the four lockable bits, sometimes arbitrary bits too (a lock added later)
const withheld = fc.oneof(
  { weight: 4, arbitrary: fc.subarray(LOCKABLE).map(orAll) },
  { weight: 1, arbitrary: fc.tuple(fc.subarray(LOCKABLE).map(orAll), fc.bigUintN(35)).map(([a, b]) => a | b) },
)
// Someone's access to a server: the Principal, a member with roles, or an Admin looking in
const access = fc.oneof(
  fc.record({ isOwner: fc.constant(true), permissions: fc.constant(ALL_PERMISSIONS), rank: fc.constant(Infinity), withheld }),
  fc.record({ isOwner: fc.constant(false), permissions: perms, rank: fc.integer({ min: 0, max: 20 }), withheld }),
  fc.record({ isOwner: fc.constant(false), permissions: perms, rank: fc.constant(Number.MAX_SAFE_INTEGER), adminView: fc.constantFrom('view', 'moderate'), withheld }),
)
const member = fc.record({ isOwner: fc.constant(false), permissions: perms, rank: fc.integer({ min: 0, max: 20 }), withheld })

// ------------------------------------------------------------------
// can, effectivePermissions, canChangeBits, mayGive
// ------------------------------------------------------------------

test('S1 / B4: can() never grants a withheld bit, to the Principal, an Administrator or anyone', () => {
  holds(fc.tuple(access, ONE_BIT), ([a, b]) => {
    if ((a.withheld & b) !== 0n) assert.equal(can(a, b), false)
  })
})

test('S2: of several bits asked, can() answers "any held, withheld ones not counting"', () => {
  holds(fc.tuple(access, perms), ([a, p]) => {
    const w = a.withheld
    assert.equal(can(a, p), can(a, p & ~w))
    const mine = a.permissions & ~w
    assert.equal(can(a, p), (p & ~w) !== 0n && ((mine & P.ADMINISTRATOR) !== 0n || (mine & p) !== 0n))
  })
})

test('S3: Administrator, not withheld, answers yes to every bit not withheld', () => {
  holds(fc.tuple(access, ONE_BIT), ([a, b]) => {
    if ((a.permissions & ~a.withheld & P.ADMINISTRATOR) !== 0n && (a.withheld & b) === 0n) assert.equal(can(a, b), true)
  })
})

test('S4: can() grows with permissions and shrinks with what is withheld', () => {
  holds(fc.tuple(member, perms, withheld, ONE_BIT), ([a, more, moreWithheld, b]) => {
    if (can(a, b)) assert.equal(can({ ...a, permissions: a.permissions | more }, b), true, 'more permissions took a bit away')
    if (can({ ...a, withheld: a.withheld | moreWithheld }, b)) assert.equal(can(a, b), true, 'withholding more gave a bit')
  })
})

test('S5: effectivePermissions holds nothing withheld, and each bit in it is what can() says', () => {
  holds(access, (a) => {
    const e = effectivePermissions(a)
    assert.equal(e & a.withheld, 0n)
    for (const [name, b] of BITS) assert.equal((e & b) !== 0n, can(a, b), name)
    if (can(a, P.ADMINISTRATOR)) assert.equal(e, ALL_PERMISSIONS & ~a.withheld)
    else assert.equal(e, a.permissions & ~a.withheld)
  })
})

test('S6 / B5: a change may touch only bits the actor effectively holds, never a withheld one; no change is always allowed', () => {
  holds(fc.tuple(access, perms, perms), ([a, x, y]) => {
    assert.equal(canChangeBits(a, x, x), true)
    assert.equal(canChangeBits(a, x, y), ((x ^ y) & ~effectivePermissions(a)) === 0n)
    if (((x ^ y) & a.withheld) !== 0n) assert.equal(canChangeBits(a, x, y), false)
    assert.equal(canChangeBits(a, x, y), canChangeBits(a, y, x))
  })
})

test('S15: giving a role (0.9.21\'s mayGive) is a change from nothing to its bits, judged without the locks', () => {
  holds(fc.tuple(access, perms), ([a, p]) => {
    const unlocked = { ...a, withheld: 0n }
    assert.equal(mayGive(a, p), canChangeBits(unlocked, 0n, p))
    // never a bit the giver doesn't hold, locks aside
    if (mayGive(a, p)) assert.equal(p & ~effectivePermissions(unlocked), 0n)
    // a role with no bits is always given (its place is outranks' question)
    assert.equal(mayGive(a, 0n), true)
  })
})

// ------------------------------------------------------------------
// Rank
// ------------------------------------------------------------------

test('S7: the Principal outranks every role, nobody their own position, and a look every role', () => {
  holds(fc.tuple(access, fc.integer({ min: 0, max: 1_000_000 })), ([a, pos]) => {
    assert.equal(outranks({ ...a, rank: Infinity }, pos), true)
    assert.equal(outranks({ ...a, rank: pos }, pos), false)
    assert.equal(outranks({ ...a, rank: Number.MAX_SAFE_INTEGER }, pos), true)
    assert.equal(outranks(a, pos), pos < a.rank)
  })
})

test('S8: nobody outranks the Principal, the Principal everyone else, otherwise strictly by rank', () => {
  holds(fc.tuple(access, access), ([a, t]) => {
    if (t.isOwner) assert.equal(outranksMember(a, t), false)
    else if (a.isOwner) assert.equal(outranksMember(a, t), true)
    else assert.equal(outranksMember(a, t), t.rank < a.rank)
    assert.equal(outranksMember(a, a), false)
  })
})

test('B6: outranking is never mutual (members, and roles by position)', () => {
  holds(fc.tuple(access, access), ([a, b]) => {
    assert.equal(outranksMember(a, b) && outranksMember(b, a), false)
    assert.equal(outranks(a, b.rank) && outranks(b, a.rank), false)
  })
})

// ------------------------------------------------------------------
// A channel's overrides
// ------------------------------------------------------------------

// The subjects: four roles the person may hold, @everyone, the person and someone else; and foreigners (roles they
// don't hold, other people) for S10
const ME = 'u-me', OTHER = 'u-other', EVERYONE = 'r-everyone'
const ROLE_POOL = ['r1', 'r2', 'r3', 'r4']
const FOREIGN_ROLES = ['r5', 'r6', 'r7'], FOREIGN_USERS = ['u-x', 'u-y']
// The bits an override switches: View and three others most of the time (so rows meet on the same bit), any bit now
// and then; allow & deny = 0 (SetOverrideSchema's refine)
const NEAR = [VIEW, P.SEND_MESSAGES, P.ATTACH_FILES, P.MANAGE_MESSAGES]
const overrideBits = fc.oneof({ weight: 4, arbitrary: fc.subarray(NEAR).map(orAll) }, { weight: 1, arbitrary: fc.bigUintN(35) })
const allowDeny = fc.tuple(overrideBits, overrideBits).map(([allow, deny]) => ({ allow, deny: deny & ~allow }))
const rowsOver = (subjects) => fc.uniqueArray(
  fc.tuple(fc.constantFrom(...subjects), allowDeny).map(([[kind, subjectId], ad]) => ({ kind, subjectId, ...ad })),
  { maxLength: 6, selector: (r) => `${r.kind}:${r.subjectId}` },
)
const SUBJECTS = [...ROLE_POOL.map((id) => ['role', id]), ['role', EVERYONE], ['user', ME], ['user', OTHER]]
const FOREIGN = [...FOREIGN_ROLES.map((id) => ['role', id]), ...FOREIGN_USERS.map((id) => ['user', id])]
const rows = rowsOver(SUBJECTS)
const who = fc.record({
  userId: fc.constant(ME),
  everyoneRoleId: fc.oneof({ weight: 9, arbitrary: fc.constant(EVERYONE) }, { weight: 1, arbitrary: fc.constant(null) }),
  roleIds: fc.subarray(ROLE_POOL).map((ids) => new Set(ids)),
})

test('S9 / B1 / B2: the person\'s own row wins; then roles, a deny beating an allow; then @everyone; then their roles\' bits', () => {
  holds(fc.tuple(perms, rows, who), ([base, list, w]) => {
    const got = applyOverrides(base, list, w)
    const own = list.find((r) => r.kind === 'user' && r.subjectId === w.userId)
    const held = list.filter((r) => r.kind === 'role' && r.subjectId !== w.everyoneRoleId && w.roleIds.has(r.subjectId))
    const everyone = w.everyoneRoleId ? list.find((r) => r.kind === 'role' && r.subjectId === w.everyoneRoleId) : undefined
    for (const [name, b] of BITS) {
      let want
      if (own && (own.allow & b)) want = true
      else if (own && (own.deny & b)) want = false
      else if (held.some((r) => r.deny & b)) want = false
      else if (held.some((r) => r.allow & b)) want = true
      else if (everyone && (everyone.allow & b)) want = true
      else if (everyone && (everyone.deny & b)) want = false
      else want = (base & b) !== 0n
      assert.equal((got & b) !== 0n, want, name)
    }
  })
})

test('S10: rows for roles the person doesn\'t hold, and other people\'s rows, change nothing', () => {
  holds(fc.tuple(perms, rows, rowsOver(FOREIGN), who), ([base, list, foreign, w]) => {
    assert.equal(applyOverrides(base, [...list, ...foreign], w), applyOverrides(base, list, w))
    // their order doesn't matter either
    assert.equal(applyOverrides(base, [...foreign, ...list].reverse(), w), applyOverrides(base, list, w))
  })
})

/**
 * overrides.ts' viewSql as JavaScript: its coalesce, in its order (the person's row, then the roles they hold but
 * @everyone with a deny first, then @everyone's row, then what their roles give). k2c's access-agree suite runs the
 * SQL itself against Postgres; this holds the order to applyOverrides'.
 */
function viewModel(list, w, baseView) {
  const own = list.find((r) => r.kind === 'user' && r.subjectId === w.userId)
  if (own && (own.allow & VIEW)) return true
  if (own && (own.deny & VIEW)) return false
  const held = list.filter((r) => r.kind === 'role' && r.subjectId !== w.everyoneRoleId && w.roleIds.has(r.subjectId))
  if (held.some((r) => r.deny & VIEW)) return false
  if (held.some((r) => r.allow & VIEW)) return true
  const everyone = w.everyoneRoleId ? list.find((r) => r.kind === 'role' && r.subjectId === w.everyoneRoleId) : undefined
  if (everyone && (everyone.allow & VIEW)) return true
  if (everyone && (everyone.deny & VIEW)) return false
  return baseView
}

test('S11: viewSql\'s order (as JavaScript) decides View channel exactly as applyOverrides does', () => {
  holds(fc.tuple(fc.boolean(), perms, rows, rowsOver(FOREIGN), who), ([baseView, other, list, foreign, w]) => {
    const base = baseView ? other | VIEW : other & ~VIEW
    assert.equal(viewModel([...list, ...foreign], w, baseView), (applyOverrides(base, [...list, ...foreign], w) & VIEW) !== 0n)
  })
})

test('B7: being given another role never takes a bit away in a channel, unless that role\'s own row denies it', () => {
  holds(fc.tuple(perms, perms, rows, who, fc.constantFrom(...ROLE_POOL)), ([base, roleBits, list, w, added]) => {
    if (w.roleIds.has(added)) return
    const before = applyOverrides(base, list, w)
    const after = applyOverrides(base | roleBits, list, { ...w, roleIds: new Set([...w.roleIds, added]) })
    const itsDeny = list.find((r) => r.kind === 'role' && r.subjectId === added)?.deny ?? 0n
    assert.equal(before & ~after & ~itsDeny, 0n)
  })
})

// An instance Admin's locks on a server, as locksFor gives them (any of the four that withhold a bit)
const lock = (value) => ({ key: 'x', value, reason: null, scope: 'server', lockedBy: null, updatedAt: '' })
const locks = fc.record({
  invites: fc.record({ who: fc.constantFrom('anyone', 'managers', 'nobody'), maxHours: fc.constantFrom(null, 1, 24) }).map(lock),
  video: fc.record({ cameras: fc.boolean(), memberLimitMax: fc.constantFrom(null, 5) }).map(lock),
  files: fc.record({ attachments: fc.boolean(), linkPreviews: fc.boolean() }).map(lock),
  mentions: fc.constant({ everyone: false }).map(lock),
}, { requiredKeys: [] })

test('B7: …nor across the server, locks included (Manage server can only lift the invites lock\'s hold)', () => {
  holds(fc.tuple(perms, perms, fc.boolean(), locks), ([mine, roleBits, isOwner, l]) => {
    const before = isOwner ? ALL_PERMISSIONS : mine, after = isOwner ? ALL_PERMISSIONS : mine | roleBits
    const a = { isOwner, permissions: before, rank: isOwner ? Infinity : 1, withheld: withheldFrom(l, before, isOwner) }
    const b = { isOwner, permissions: after, rank: isOwner ? Infinity : 1, withheld: withheldFrom(l, after, isOwner) }
    // (of the defined bits: Administrator's answer is every defined bit, so an undefined one drawn in `mine` isn't kept)
    assert.equal(effectivePermissions(a) & ~effectivePermissions(b) & ALL_PERMISSIONS, 0n)
  })
})

// ------------------------------------------------------------------
// Locks
// ------------------------------------------------------------------


test('S14: invites locked to managers withholds Create invites from all but the Principal and Manage server or Administrator; every other lock from everyone', () => {
  holds(fc.tuple(locks, perms, fc.boolean()), ([l, p, isOwner]) => {
    const got = withheldFrom(l, p, isOwner)
    let everyone = 0n
    if (l.invites?.value.who === 'nobody') everyone |= P.CREATE_INVITE
    if (l.video && !l.video.value.cameras) everyone |= P.VIDEO
    if (l.files && !l.files.value.attachments) everyone |= P.ATTACH_FILES
    if (l.mentions) everyone |= P.MENTION_EVERYONE
    const managersOnly = l.invites?.value.who === 'managers' && !isOwner && (p & (P.MANAGE_SERVER | P.ADMINISTRATOR)) === 0n
    assert.equal(got, everyone | (managersOnly ? P.CREATE_INVITE : 0n))
    // nothing but the four lockable bits
    assert.equal(got & ~orAll(LOCKABLE), 0n)
  })
})

test('S1 / B4 with real locks: the Principal holds no locked bit', () => {
  holds(locks, (l) => {
    const owner = { isOwner: true, permissions: ALL_PERMISSIONS, rank: Infinity, withheld: withheldFrom(l, ALL_PERMISSIONS, true) }
    for (const b of LOCKABLE) if ((withheldFrom(l, 0n, false) & b) && b !== P.CREATE_INVITE) assert.equal(can(owner, b), false)
  })
})

// ------------------------------------------------------------------
// Channel permissions for lists (channelPermissionsIn), with a stand-in database
// ------------------------------------------------------------------

// channelPermissionsIn reads three tables: the overrides, the servers' @everyone roles, the person's roles. The stand-in
// answers each with the world's rows; the overrides only for the channels the query names (its condition rendered by
// drizzle's own dialect, so a query for the wrong channels gets the wrong rows, as Postgres would give them).
const dialect = new PgDialect()
function standIn(world) {
  return {
    select: () => ({
      from: (table) => ({
        where: async (condition) => {
          if (table === channelOverrides) {
            const asked = new Set(dialect.sqlToQuery(condition).params)
            return world.overrides.filter((r) => asked.has(r.channelId))
          }
          if (table === roles) return world.everyone ? [{ id: world.everyone, serverId: 's' }] : []
          if (table === memberRoles) return [...world.roleIds].map((id) => ({ id, serverId: 's' }))
          throw new Error('channelPermissionsIn read a table the stand-in doesn\'t know')
        },
      }),
    }),
  }
}

// A server's channels: a category, children synced or not, others on their own; a moderator on some
const world = fc.record({
  access,
  roleIds: fc.subarray(ROLE_POOL).map((ids) => new Set(ids)),
  everyone: fc.oneof({ weight: 9, arbitrary: fc.constant(EVERYONE) }, { weight: 1, arbitrary: fc.constant(null) }),
  channels: fc.array(fc.record({ parent: fc.boolean(), synced: fc.boolean(), moderator: fc.boolean() }), { minLength: 1, maxLength: 5 }),
  rowsBy: fc.array(rows, { minLength: 6, maxLength: 6 }),
}).map((w) => {
  const list = [{ id: 'c0', serverId: 's', parentId: null, permissionsSynced: false, moderator: false },
    ...w.channels.map((c, i) => ({ id: `c${i + 1}`, serverId: 's', parentId: c.parent ? 'c0' : null, permissionsSynced: c.synced, moderator: c.moderator }))]
  const overrides = list.flatMap((c, i) => w.rowsBy[i].map((r) => ({ channelId: c.id, ...r })))
  return { ...w, list, overrides }
})

const free = (a) => a.isOwner || !!a.adminView || can(a, P.ADMINISTRATOR)

test('S12 / B3: the Principal, Administrator and a look aren\'t held back by overrides; a moderator always has View, Manage messages and Pin; nothing withheld comes back', async () => {
  await holdsAsync(world, async (w) => {
    const got = await channelPermissionsIn(standIn(w), ME, new Map([['s', w.access]]), w.list)
    const wh = w.access.withheld
    for (const c of w.list) {
      const p = got.get(c.id)
      assert.equal(p & wh, 0n, `${c.id}: a withheld bit came back`)
      const extra = (c.moderator || seesEveryChannel(w.access) ? VIEW : 0n) | (c.moderator ? P.MANAGE_MESSAGES | P.PIN_MESSAGES : 0n)
      if (free(w.access)) {
        // rows ignored: what they hold everywhere (all of it for the Principal and an Administrator), and View
        const base = w.access.isOwner || can(w.access, P.ADMINISTRATOR) ? ALL_PERMISSIONS : w.access.permissions
        assert.equal(p, (base | extra) & ~wh, `${c.id}: overrides held back the Principal, an Administrator or a look`)
        assert.equal((p & VIEW) !== 0n, (wh & VIEW) === 0n, `${c.id}: a free access without View`)
      } else {
        // the source's rows (a synced child's are its category's), then the moderator's and Manage channels' View
        const src = overrideSource(c)
        const mine = w.overrides.filter((r) => r.channelId === src)
        const after = mine.length ? applyOverrides(w.access.permissions, mine, { userId: ME, everyoneRoleId: w.everyone, roleIds: w.roleIds }) : w.access.permissions
        assert.equal(p, (after | extra) & ~wh, c.id)
      }
      if (c.moderator) assert.equal(p & (VIEW | P.MANAGE_MESSAGES | P.PIN_MESSAGES), (VIEW | P.MANAGE_MESSAGES | P.PIN_MESSAGES) & ~wh, `${c.id}: a moderator without their three`)
      // …and the same asked of that channel alone (lib/held asks without the channels' categories)
      const alone = await channelPermissionsIn(standIn(w), ME, new Map([['s', w.access]]), [c])
      assert.equal(alone.get(c.id), p, `${c.id}: asked alone, another answer`)
    }
  })
})

// ------------------------------------------------------------------
// Instance access (lib/instanceAccess.ts) and looks
// ------------------------------------------------------------------

test('I6: an account with no password whose role runs the instance keeps its rank and loses exactly what runs it', () => {
  holds(fc.tuple(fc.integer({ min: 0, max: 2 ** 31 - 1 }), fc.integer({ min: 0, max: 50 }), fc.boolean(), fc.boolean()), ([permissions, position, hasPassword, creator]) => {
    const row = { role: creator ? 'creator' : 'user', roleId: creator ? null : 'role', roleName: 'R', rolePosition: position, permissions, hasPassword }
    const a = accessFrom(row)
    const runs = creator || (permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0
    assert.equal(!!a.passwordFirst, !hasPassword && runs)
    if (creator) return assert.equal(a.rank, null)
    assert.equal(a.rank, position)
    assert.equal(a.permissions, !hasPassword ? permissions & ~INSTANCE_ADMIN_PERMISSIONS : permissions)
  })
})

const instanceAccess = fc.record({
  isCreator: fc.boolean(),
  permissions: fc.integer({ min: 0, max: 2 ** 31 - 1 }),
  role: fc.constant(null),
  rank: fc.integer({ min: 0, max: 10 }),
  passwordFirst: fc.boolean(),
})

test('I8: a look stands only while unexpired and its holder holds what its kind needs; a moderator\'s look never falls back to a read-only one', () => {
  holds(fc.tuple(fc.constantFrom('view', 'moderate'), fc.integer({ min: -3600, max: 3600 }), instanceAccess), ([mode, inSeconds, i]) => {
    const view = { mode, expiresAt: new Date(Date.now() + inSeconds * 1000 + (inSeconds >= 0 ? 1000 : -1000)) }
    const needs = mode === 'moderate' ? InstancePermissions.MODERATE_SERVERS : InstancePermissions.VIEW_SERVERS
    assert.equal(adminViewStands(view, i), inSeconds >= 0 && hasInstanceAccess(i, needs))
    if (mode === 'moderate' && !hasInstanceAccess(i, InstancePermissions.MODERATE_SERVERS)) assert.equal(adminViewStands(view, i), false)
    assert.equal(adminViewStands(view, null), false)
  })
})

// ------------------------------------------------------------------
// S13: hasPermission on a ServerAccess's raw bits answers yes to a withheld bit for an Administrator (S1 holds only
// through can()), so outside lib/access.ts it's only used where listed here, each for its reason. The same for a raw
// mask of someone's `permissions` with a bit (`access.permissions & Permissions.X`, round 1's read), which skips the
// locks. What it can't see: bits copied to another name first, or asked through a helper of a route's own.
// ------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '../../src')
const ALLOWED = [
  { file: 'lib/cleanup.ts', text: 'hasPermission(mine.get(c.id) ?? 0n, Permissions.MANAGE_MESSAGES)', why: "channelPermissionsOf's bits, already less what a lock withholds; Manage messages isn't lockable" },
  { file: 'lib/cleanup.ts', text: 'hasPermission(mine.get(c.id) ?? 0n, Permissions.ADMINISTRATOR)', why: "channelPermissionsOf's bits, already masked; Administrator isn't lockable" },
  { file: 'lib/held.ts', text: 'hasPermission(bits, Permissions.VIEW_CHANNEL)', why: "channelPermissionsIn's bits, already masked; View channel isn't lockable" },
  { file: 'lib/held.ts', text: 'hasPermission(bits, Permissions.MANAGE_MESSAGES)', why: "channelPermissionsIn's bits, already masked; Manage messages isn't lockable" },
  { file: 'routes/channelAccess/index.ts', text: 'hasPermission(r.permissions, Permissions.MANAGE_CHANNELS)', why: "a role's own bits (who always sees a private channel), not anyone's access; Manage channels isn't lockable" },
  { file: 'routes/transfers/index.ts', text: 'role.permissions) &', why: "a role's own bits (whether the role a transfer keeps is an administrator's), not anyone's access" },
  // The wider rule (0.10.0, K3): any `…permissions` beside a single `&`, either side
  { file: 'lib/badges.ts', text: 'r.permissions &', why: "SQL over instance_roles: whether an instance role runs the instance (INSTANCE_ADMIN_PERMISSIONS); instance bits have no locks" },
  { file: 'lib/badges.ts', text: 'person.permissions &', why: "an instance access's bits against INSTANCE_ADMIN_PERMISSIONS; instance bits have no locks" },
  { file: 'lib/instanceAccess.ts', text: 'permissions &', why: 'the instance access being built (passwordFirst takes the admin bits away): instance bits, no locks' },
  { file: 'lib/locks.ts', text: 'permissions &', why: "withheldFrom itself: what the invites lock withholds is decided from the person's raw bits (Manage server or Administrator keep Create invites)" },
  { file: 'lib/overrides.ts', text: 'r.permissions &', why: "SQL over the server's @everyone role's own bits (seenByWholeServer, 0.10.0 F9a: whether every member holds View channel); View channel and Administrator aren't lockable" },
  { file: 'lib/unreadMentions.ts', text: 'r.permissions &', why: "SQL over a member's roles' own bits (Manage channels or Administrator: who sees a private channel's mentions); Manage channels isn't lockable" },
  { file: 'routes/archives/index.ts', text: '& permissions', why: "a Discord URL's query string (`&permissions=1024`), not code" },
  { file: 'routes/instanceAdmin/index.ts', text: 'permissions &', why: "an instance role's edit: the bits changed against what the editor may give (INSTANCE_ADMIN_PERMISSIONS); instance bits" },
  { file: 'routes/instanceAdmin/index.ts', text: 'role.permissions &', why: 'as above: the role\'s own bits' },
  { file: 'routes/instanceAdmin/index.ts', text: '& role.permissions', why: 'as above: the role\'s own bits' },
  { file: 'routes/roles/index.ts', text: 'permissions &', why: "a new role's own bits against the server's locked bits (a role asking for a withheld one is refused, 409)" },
  { file: 'routes/roles/index.ts', text: 'changes.permissions &', why: "a role's edit: the bits it adds against the locked bits (409)" },
  { file: 'routes/roles/index.ts', text: 'role.permissions &', why: "as above: the role's own bits before the edit" },
  { file: 'routes/roles/index.ts', text: '& role.permissions', why: "as above: the role's own bits before the edit" },
]
const filesUnder = (dir) => readdirSync(dir).flatMap((f) => {
  const full = path.join(dir, f)
  return statSync(full).isDirectory() ? filesUnder(full) : /\.tsx?$/.test(f) ? [full] : []
})

/** The hasPermission( calls in one file's text, each with the text of the call (to its closing parenthesis) and its line. */
function callsIn(file, text) {
  const calls = []
  for (const m of text.matchAll(/(?<![\w.])hasPermission\(/g)) {
    let depth = 0, end = m.index
    for (let i = m.index + 'hasPermission'.length; i < text.length; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')' && --depth === 0) { end = i + 1; break }
    }
    calls.push({ file, text: text.slice(m.index, end), line: text.slice(0, m.index).split('\n').length })
  }
  // A raw mask of someone's permissions: any `…permissions` (`x.permissions`, `request.serverAccess!.permissions`,
  // `BigInt(x.permissions)`) beside a single `&` on either side (0.10.0, K3: it was `x.permissions & Permissions.X` alone,
  // which missed `request.serverAccess!.permissions & …` and a mask written the other way round)
  for (const m of text.matchAll(/(?<![&\w$.])((?:[\w$]+[!?]?\.)*permissions\)?)\s*&(?!&)/g)) {
    calls.push({ file, text: `${m[1]} &`, line: text.slice(0, m.index).split('\n').length })
  }
  for (const m of text.matchAll(/(?<!&)&(?!&)\s*~?\s*\(?\s*(?:BigInt\()?((?:[\w$]+[!?]?\.)*permissions)\b/g)) {
    calls.push({ file, text: `& ${m[1]}`, line: text.slice(0, m.index).split('\n').length })
  }
  return calls
}
const unlisted = (calls) => calls.filter((c) => !ALLOWED.some((a) => a.file === c.file && a.text === c.text))

test('S13: hasPermission( and raw masks of permissions outside lib/access.ts only where listed, each for its reason (a ServerAccess is asked with can())', () => {
  const calls = filesUnder(SRC).map((full) => [path.relative(SRC, full).split(path.sep).join('/'), full])
    .filter(([file]) => file !== 'lib/access.ts')
    .flatMap(([file, full]) => callsIn(file, readFileSync(full, 'utf8')))
  assert.deepEqual(unlisted(calls).map((c) => `${c.file}:${c.line} ${c.text}`), [],
    'hasPermission on bits that may hold Administrator answers yes to a withheld bit: ask can(access, bit), or list the call here with why it is safe')
  const gone = ALLOWED.filter((a) => !calls.some((c) => c.file === a.file && c.text === a.text))
  assert.deepEqual(gone.map((a) => `${a.file} ${a.text}`), [], 'listed calls no longer in the source: take them off the list')
})

test('S13: the rule catches a made-up call on an access\'s raw bits, and a listed text in another file', () => {
  const made = "  if (!hasPermission(access.permissions, Permissions.ATTACH_FILES)) return reply.status(403).send()\n"
  assert.deepEqual(unlisted(callsIn('routes/attachments/index.ts', made)).map((c) => c.text), ['hasPermission(access.permissions, Permissions.ATTACH_FILES)'])
  assert.equal(unlisted(callsIn('routes/held/index.ts', 'hasPermission(bits, Permissions.VIEW_CHANNEL)')).length, 1)
  assert.equal(unlisted(callsIn('lib/held.ts', 'x && hasPermission(bits, Permissions.VIEW_CHANNEL)')).length, 0)
  assert.deepEqual(unlisted(callsIn('routes/attachments/index.ts', 'const ok = (access.permissions & Permissions.ATTACH_FILES) !== 0n')).map((c) => c.text), ['access.permissions &'])
  // (0.10.0, K3) a guard's own access, and a mask written the other way round, and not `&&`
  assert.deepEqual(unlisted(callsIn('routes/roles/index.ts', 'if (!(request.serverAccess!.permissions & Permissions.MANAGE_ROLES)) return')).map((c) => c.text), ['request.serverAccess!.permissions &'])
  assert.deepEqual(unlisted(callsIn('routes/pins/index.ts', 'const ok = (Permissions.PIN_MESSAGES & access.permissions) !== 0n')).map((c) => c.text), ['& access.permissions'])
  assert.deepEqual(unlisted(callsIn('routes/pins/index.ts', 'if (a && access.permissions) return')).map((c) => c.text), [])
})
