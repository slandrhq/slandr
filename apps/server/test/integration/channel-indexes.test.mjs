// A server's channels, a category's and a server's roles found by index (1.0.x, migration 0184). Without
// channels_server_idx, channels_parent_idx and roles_server_idx every read or write that named a server's or a
// category's channels read every channel on the instance, DMs included, and every read of a server's roles (its
// @everyone, for each message sent) read up to every role, so they cost more the more servers the instance had. Measured as
// rows read, not time (rows-read.ts, by channel-indexes.oracle.ts on its own connection, each in a transaction rolled
// back): the channel list (as the Master and as a member), a category's privacy worked out again, a category's deletion
// and a server's @everyone read a few more rows at most of the tables they're about with 10,000 channels and 5,400
// roles of other servers and DMs present than with the server alone (under a tenth of those added: planning reads a
// few rows of its own, rows-read.ts); they find them by the indexes; and with those present the planner itself does too.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { check, cleanupLeftovers, deleteAccount, envVar, finish, http, joinByInvite, REPO, signUp } from './helpers.mjs'

const P = 'it-chidx'
await cleanupLeftovers(P)
const A = await signUp(P, 'owner'), B = await signUp(P, 'member')

function oracle(input) {
  const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['test/integration/channel-indexes.oracle.ts'],
    { cwd: path.join(REPO, 'apps/server'), input: JSON.stringify(input), encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 })
  const line = run.stdout?.split('\n').find((l) => l.startsWith('ORACLE '))
  if (!line) throw new Error(`the oracle gave no answer (exit ${run.status}): ${(run.stderr ?? '').split('\n').filter((l) => /^\w*Error\b/.test(l)).slice(0, 3).join(' | ')}`)
  return JSON.parse(line.slice('ORACLE '.length))
}

let S
try {
  S = (await http(A.cookie, 'POST', '/api/servers', { name: 'Indexed' })).json.server.id
  await joinByInvite(A, S, B)
  // A category with three channels that follow it, twice over (the oracle writes to each once), a channel of its own beside
  // them, a private one and a voice channel
  const cats = []
  for (const [category, names] of [['Projects', ['alpha', 'beta', 'gamma']], ['Archive', ['delta', 'epsilon', 'zeta']]]) {
    const cat = (await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name: category, type: 'category' })).json.channel.id
    for (const name of names) await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name, parentId: cat })
    cats.push(cat)
  }
  const loose = (await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'loose' })).json.channel.id
  const priv = (await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'staff' })).json.channel.id
  check('the private channel is made private', 200, (await http(A.cookie, 'PATCH', `/api/servers/${S}/channels/${priv}`, { isPrivate: true })).status)
  await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'Lounge', type: 'voice' })
  const ownerList = (await http(A.cookie, 'GET', `/api/servers/${S}/channels`)).json.channels.length
  const memberList = (await http(B.cookie, 'GET', `/api/servers/${S}/channels`)).json.channels.length

  const o = oracle({ databaseUrl: envVar('DATABASE_URL'), serverId: S, ownerId: A.id, memberId: B.id, categories: cats, channelId: loose })
  const t = (m, table) => m.reads.byTable[table] ?? 0
  const n = (k) => `${o[k].alone.reads.total} → ${o[k].crowded.reads.total} (channels ${t(o[k].alone, 'channels')} → ${t(o[k].crowded, 'channels')}, roles ${t(o[k].alone, 'roles')} → ${t(o[k].crowded, 'roles')})`
  console.log(`(rows read, alone → with ${o.added.channels} other channels and ${o.added.roles} other roles: list as the Master ${n('owner')}, as a member ${n('member')}, a category's privacy ${n('privacy')}, deleting it ${n('deleting')}, a server's @everyone ${n('everyone')})`)
  check('10,000 channels and 5,400 roles of other servers and DMs were added', { channels: 10_000, roles: 5_400 }, o.added)
  check('the oracle lists what the route lists (the Master, a member)', [ownerList, memberList, ownerList, memberList],
    [o.owner.alone.result, o.member.alone.result, o.owner.crowded.result, o.member.crowded.result])
  check('the member sees fewer channels than the Master (the private one)', true, memberList < ownerList)
  check("rows-read.ts refuses to count in a transaction measuring wasn't called in, and after an update in a later one, and refuses what Postgres only warns of (analyze as a role that doesn't own the tables)",
    { earlier: 'refused', laterUpdate: 'refused', warning: 'refused' }, o.refusals)
  check("the server's @everyone is found, and lets the whole server see the channel", [true, true, true],
    [typeof o.everyone.alone.result.everyone === 'string', o.everyone.alone.result.whole, o.everyone.crowded.result.everyone === o.everyone.alone.result.everyone])

  // Each count is of the tables the check is about, not the total: a table read whole that's another batch's (deleting a
  // channel reads servers through servers.demo_help_channel_id, which has no index) would count whatever servers other
  // suites running beside this one have made or deleted at that moment. And within a margin, a tenth of the rows added:
  // planning reads a few rows itself, more or fewer by how the planner searches and what vacuum has marked (rows-read.ts),
  // while a whole read adds them all. When a count fails, both sides' plans are printed. Each count is paired with the plans of every
  // statement measured: those the count came from name the index and read none of those tables whole (an index scan
  // with no condition reads a table whole too), and the planner's own choice reads none of them whole either.
  const whole = (scans, tables) => scans.filter((s) => tables.includes(s.relation) && s.whole).map((s) => `${s.relation} by ${s.node}${s.index ? ` on ${s.index}` : ''} (statement ${s.statement})`)
  const uses = (scans, index) => scans.some((s) => s.index === index)
  for (const [k, what, tables, indexes] of [
    ['owner', 'the channel list (the Master)', ['channels', 'roles'], ['channels_server_idx']],
    ['member', 'the channel list (a member)', ['channels', 'roles'], ['channels_server_idx', 'roles_server_idx']],
    ['privacy', "a category's privacy", ['channels', 'roles'], ['channels_parent_idx', 'roles_server_idx']],
    ['deleting', 'deleting a category', ['channels'], ['channels_parent_idx']],
    ['everyone', "a server's @everyone", ['roles'], ['roles_server_idx']],
  ]) {
    for (const table of tables) {
      const more = t(o[k].crowded, table) - t(o[k].alone, table), ok = more < o.added[table] / 10
      check(`${what} reads under a tenth of the other servers' ${table} more than alone`, true, ok)
      if (!ok) for (const side of ['alone', 'crowded']) console.log(`  ${side}: ${t(o[k][side], table)} ${table} read; as measured ${JSON.stringify(o[k][side].measuredScans)}; the planner's own ${JSON.stringify(o[k][side].chosenScans)}`)
    }
    check(`${what}: as measured, no statement reads ${tables.join(' or ')} whole`, [], whole(o[k].crowded.measuredScans, tables))
    for (const index of indexes) check(`${what}: as measured, it finds them by ${index}`, true, uses(o[k].crowded.measuredScans, index))
    check(`${what}: the planner itself reads no ${tables.join(' or ')} whole`, [], whole(o[k].crowded.chosenScans, tables))
  }
} finally {
  if (S) await http(A.cookie, 'DELETE', `/api/servers/${S}`)
  await deleteAccount(A)
  await deleteAccount(B)
}
await finish()
