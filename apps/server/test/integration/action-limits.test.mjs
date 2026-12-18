// What makes every member's app fetch again, and reads across a server (0.10.0: S30 W5-6, S31 W5-7, S81 W5-10).
//  - Always: roles:updated reaches a server at most about once a second however many changes, the last never missed,
//    and a role given to someone who holds it tells nobody; in slow mode a message takes three edits in each wait, and
//    edits have a burst rule of their own in the spam limits; Who to message is worked out in the database, 50 at most
//    with `more`; a search counts its matches up to 10,000 and says when there are more.
//  - With RATE_LIMITS on (skipped where it's off): the limits on votes, role picks, giving and taking roles, status,
//    edits, Who to message, the members list, Home's lists of mentions and threads, a server's threads and its invites.
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep, envVar, REPO, BASE } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const P = 'it-actlim'
await cleanupLeftovers(P)
await query(`delete from "user" where email like 'it-actlim-seed-%@test.local'`)
const O = await signUp(P, 'owner', 'Ola Owner'), M = await signUp(P, 'member', 'Mika Member'), N = await signUp(P, 'other', 'Nell Other')
const users = [O, M, N]
const sockets = []
const redis = new Redis(envVar('REDIS_URL'))
let serverIdForCleanup = ''
const send = (s, channelId, content) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Busy Place' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  serverIdForCleanup = serverId
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, M, N)
  const mS = await connect(M), nS = await connect(N), oS = await connect(O)
  sockets.push(mS, nS, oS)
  for (const s of [mS, nS, oS]) await emit(s, 'channel:join', { channelId: general })

  // ------------------------------------------------------------ roles:updated, about once a second (S30)
  const told = []
  nS.on('roles:updated', (e) => { if (e.serverId === serverId) told.push(Date.now()) })
  const picks = []
  for (const name of ['Red', 'Blue']) {
    const role = (await http(O.cookie, 'POST', `${base}/roles`, { name })).json.role
    await http(O.cookie, 'PATCH', `${base}/roles/${role.id}`, { pickable: true })
    picks.push(role)
  }
  await sleep(1200)
  told.length = 0
  const started = Date.now()
  let lastPick = 0
  for (let i = 0; i < 20; i++) {
    // (the pick limit, where limits are on, is put aside here: it's tried below)
    await redis.del(`limit:rolePick:${M.id}`)
    const r = await http(M.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [picks[i % 2].id] })
    if (r.status !== 200) throw new Error(`pick ${i}: ${r.status}`)
    lastPick = Date.now()
  }
  await sleep(1500)
  const seconds = Math.ceil((lastPick - started) / 1000)
  check('twenty role changes in a row reach a member as a broadcast a second or so, not twenty', true, told.length >= 1 && told.length <= seconds + 2)
  check('…and the last of them is told after the last change', true, told.at(-1) >= lastPick - 1000)
  const mine = (await http(M.cookie, 'GET', `${base}/onboarding`)).json
  check('…which is what they hold', [picks[1].id], mine.me?.pickedRoleIds)
  const staff = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Helpers' })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${staff.id}/members/${N.id}`)
  await sleep(1200)
  told.length = 0
  check('giving a role someone already holds', 204, (await http(O.cookie, 'PUT', `${base}/roles/${staff.id}/members/${N.id}`)).status)
  check('…and taking one they don’t hold', 204, (await http(O.cookie, 'DELETE', `${base}/roles/${staff.id}/members/${M.id}`)).status)
  await sleep(1200)
  check('…tell nobody', 0, told.length)

  // ------------------------------------------------------------ edits in slow mode: three a message in each wait (S30)
  check('slow mode on', 200, (await http(O.cookie, 'PATCH', `${base}/channels/${general}`, { slowModeSeconds: 30 })).status)
  const said = await send(mS, general, 'first words')
  const editIt = (who, id, content, channelId = general) => http(who.cookie, 'PATCH', `${base}/channels/${channelId}/messages/${id}`, { content })
  const fixes = []
  for (const words of ['first word', 'first word!', 'first word.']) fixes.push((await editIt(M, said.messageId, words)).status)
  check('fixing a message right after sending, three times', [200, 200, 200], fixes)
  const again = await editIt(M, said.messageId, 'first word?')
  check('a fourth edit within the wait waits, and says so', [403, 'SLOW_MODE', true], [again.status, again.json?.code, /edit again in \d+ seconds/.test(again.json?.message ?? '')])
  const theirs = await send(nS, general, 'their words')
  check('someone else’s message has its own three', [200, 200], [(await editIt(N, theirs.messageId, 'their word')).status, (await editIt(N, theirs.messageId, 'their word!')).status])
  await http(O.cookie, 'PATCH', `${base}/channels/${general}`, { slowModeSeconds: 0 })

  // ------------------------------------------------------------ edits have a burst rule of their own (S30)
  const chatter = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'chatter' })).json.channel
  await emit(mS, 'channel:join', { channelId: chatter.id })
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: true, spam: { burstMax: 3, burstSeconds: 30, repeatMax: 10, repeatSeconds: 60, mentions: 20, timeoutMinutes: 10, report: false, exemptRoleIds: [] } })
  for (const k of [`spam:burst:${serverId}:${M.id}`, `spam:edits:${serverId}:${M.id}`]) await redis.del(k)
  const three = []
  for (let i = 0; i < 3; i++) three.push(await send(mS, chatter.id, `quick ${i} teh`))
  const typos = [await editIt(M, three[2].messageId, 'quick 2 the', chatter.id), await editIt(M, three[2].messageId, 'quick 2, the', chatter.id)]
  const timedOut = async () => !!(await query(`select 1 from server_members where server_id = $1 and user_id = $2 and timed_out_until > now()`, [serverId, M.id]))[0]
  check('messages up to the burst, then two typo fixes: no timeout (edits aren’t counted with messages)', [[true, true, true], [200, 200], false], [three.map((x) => !!x.success), typos.map((x) => x.status), await timedOut()])
  const flood = []
  for (let i = 0; i < 12; i++) flood.push(await editIt(M, three[0].messageId, `flood ${i}`, chatter.id))
  // (two edits above, so the burst of edits, ten here, is reached at the ninth of these)
  check('an edit flood trips the edits’ own burst and times them out', [8, 'SPAM_LIMIT', true], [flood.filter((x) => x.status === 200).length, flood[8].json?.code, await timedOut()])
  await http(O.cookie, 'DELETE', `${base}/members/${M.id}/timeout`)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })

  // ------------------------------------------------------------ Who to message: in the database, 50 at most (S31)
  const [{ id: userRole }] = await query(`select id from instance_roles where builtin = 'user'`)
  const ids = Array.from({ length: 60 }, (_, k) => `actlim-${k}-${O.id.slice(0, 8)}`)
  await query(`insert into "user" (id, name, email, email_verified, role, instance_role_id, created_at, updated_at, tips_seen)
    select u.id, 'Seed ' || lpad(u.ord::text, 2, '0'), 'it-actlim-seed-' || u.ord || '-' || $2 || '@test.local', true, 'member', $3, now(), now(), 'home'
    from unnest($1::text[]) with ordinality as u(id, ord)`, [ids, O.id.slice(0, 8), userRole])
  await query(`insert into server_members (user_id, server_id, joined_at, onboarded_at) select id, $2, now(), now() from unnest($1::text[]) as u(id)`, [ids, serverId])
  const people = (await http(O.cookie, 'GET', '/api/dms/people')).json
  check('62 people in common: 50 of them, and more to find', [50, true], [people.people?.length, people.more])
  check('…in name order, each with where you share', [['Mika Member', 'Nell Other'], ['Busy Place']], [people.people?.filter((p) => !p.name.startsWith('Seed')).map((p) => p.name), people.people?.[0]?.servers])
  const found = (await http(O.cookie, 'GET', '/api/dms/people?q=seed 0')).json
  check('a name narrows it', [9, false], [found.people?.length, found.more])
  const long = await http(O.cookie, 'GET', `/api/dms/people?q=${'x'.repeat(5000)}`)
  check('a very long search is read as its first 100 characters', [200, 0], [long.status, long.json?.people?.length])

  // ------------------------------------------------------------ a search counts up to 10,000 (S81)
  await query(`insert into messages (channel_id, author_id, content, created_at)
    select $1, $2, 'zebra crossing ' || g, now() - (g * interval '1 second') from generate_series(1, 10005) g`, [chatter.id, O.id])
  const hits = (await http(O.cookie, 'GET', `${base}/search?q=zebra`)).json
  check('a search with more than 10,000 matches says 10,000 and that there are more', [10000, true, true], [hits.total, hits.totalCapped, hits.hasMore])
  const few = (await http(O.cookie, 'GET', `${base}/search?q=crossing 10005`)).json
  check('…and one with fewer says how many', [1, false], [few.total, few.totalCapped])

  // ------------------------------------------------------------ the limits (only where RATE_LIMITS is on)
  const poll = await emit(oS, 'message:send', { channelId: general, content: '', nonce: crypto.randomUUID(), poll: { question: 'Tea or coffee?', answers: [{ text: 'Tea' }, { text: 'Coffee' }], hours: 24 } })
  const pollRow = poll.messageId ? (await query(`select p.id, a.id as answer from polls p join poll_answers a on a.poll_id = p.id where p.message_id = $1 order by a.position limit 1`, [poll.messageId]))[0] : null
  // (the members list's limits are each person's in each server, 0.10.0)
  const perServer = new Set(['memberList', 'memberIds'])
  // (and Home's lists each their own part of homeLists, 0.10.0 K1c: `homeLists:mentions` here)
  const keyOf = (limit, who) => { const [name, part] = limit.split(':'); return `limit:${name}:${who.id}${perServer.has(name) ? `:${serverId}` : ''}${part ? `:${part}` : ''}` }
  const full = async (name, who, max) => redis.set(keyOf(name, who), max, 'EX', 60)
  // (whether limits are on, asked of one that was there before these: searching)
  await full('search', M, 60)
  const probe = await http(M.cookie, 'GET', `${base}/search?q=zebra`)
  await redis.del(`limit:search:${M.id}`)
  if (probe.status === 200) console.log('(rate limits are off on this server: their checks are skipped)')
  else {
    // (a forum and M's post in it: changing a post counts with message edits, 0.10.0 seams)
    const forum = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'help', type: 'forum' })).json.channel.id
    const post = (await emit(mS, 'message:send', { channelId: forum, nonce: crypto.randomUUID(), title: 'Bandsaw drifts', content: 'It pulls left.' })).messageId
    const tries = [
      ['the members list', 'memberList', 750, M, 'GET', `${base}/members`],
      ['the members lists of all their servers together', 'memberListAll', 1500, M, 'GET', `${base}/members`],
      ['looking members up by id', 'memberIds', 600, M, 'GET', `${base}/members?ids=${O.id}`],
      ['a vote in a poll (what reacting takes)', 'react', 30, M, 'PUT', `/api/polls/${pollRow?.id}/votes`, { answerIds: [pollRow?.answer] }],
      ['picking roles', 'rolePick', 10, M, 'PUT', `${base}/onboarding/roles`, { roleIds: [] }],
      ['giving a role', 'roleGrant', 60, O, 'PUT', `${base}/roles/${staff.id}/members/${M.id}`],
      ['taking a role', 'roleGrant', 60, O, 'DELETE', `${base}/roles/${staff.id}/members/${N.id}`],
      ['your status', 'status', 20, M, 'PUT', '/api/users/me/status', { status: 'invisible' }],
      ['your custom status', 'status', 20, M, 'PUT', '/api/users/me/custom-status', { text: 'busy' }],
      ['editing a message', 'edit', 30, M, 'PATCH', `${base}/channels/${general}/messages/${said.messageId}`, { content: 'later words' }],
      ['changing a forum post', 'edit', 30, M, 'PATCH', `${base}/channels/${forum}/posts/${post}`, { closed: true }],
      ['who to message', 'people', 120, M, 'GET', '/api/dms/people'],
      ['mentions on Home', 'homeLists:mentions', 240, M, 'GET', '/api/users/me/mentions'],
      ['threads on Home', 'homeLists:threads', 240, M, 'GET', '/api/users/me/threads'],
      ['a server’s threads', 'homeLists:serverThreads', 240, M, 'GET', `${base}/threads`],
      ['a server’s invites', 'inviteList', 30, M, 'GET', `${base}/invites`],
    ]
    for (const [what, name, max, who, method, path, body] of tries) {
      await full(name, who, max)
      const r = await http(who.cookie, method, path, body)
      check(`${what}, past its limit`, [429, true], [r.status, /a lot at once/.test(r.json?.message ?? '')])
      if (name === 'memberList') {
        // …in that server only: the same person's lists of another server aren't held up
        const other = (await http(M.cookie, 'POST', '/api/servers', { name: 'Elsewhere' })).json.server
        check('…in that server only: their own other server’s list answers', 200, (await http(M.cookie, 'GET', `/api/servers/${other.id}/members`)).status)
        await http(M.cookie, 'DELETE', `/api/servers/${other.id}`)
      }
      await redis.del(keyOf(name, who))
    }
    check('someone else isn’t held up', 200, (await http(N.cookie, 'GET', `${base}/members`)).status)
    // A webhook posting too fast, in its own words from the same seconds as Retry-After (the seams batch: it said "Wait
    // a minute." whatever was left)
    const hook = (await http(O.cookie, 'POST', `${base}/channels/${general}/webhooks`, { name: 'Feed' })).json
    const hookId = hook.webhook?.id ?? hook.id, hookToken = hook.webhook?.token ?? hook.token
    await redis.set(`limit:webhook:wh:${hookId}`, 30, 'EX', 45)
    const posted = await fetch(`${BASE}/api/webhooks/${hookId}/${hookToken}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept-Language': 'en' }, body: JSON.stringify({ content: 'x' }) })
    const postedWords = (await posted.json().catch(() => null))?.message, postedAfter = Number(posted.headers.get('retry-after'))
    check('a webhook posting too fast: 429, "Wait a moment" with under a minute left, Retry-After the seconds left (45 at most)', [429, 'This webhook is posting too fast. Wait a moment and try again.', true],
      [posted.status, postedWords, postedAfter > 0 && postedAfter <= 45])
    await redis.del(`limit:webhook:wh:${hookId}`)
    // A forum post closed and opened again as fast as it goes: 30 a minute taken, the rest refused; someone else's edit
    // and a moderator closing twenty posts aren't held up by it
    await redis.del(`limit:edit:${M.id}`)
    const flips = await Promise.all(Array.from({ length: 40 }, (_, i) => http(M.cookie, 'PATCH', `${base}/channels/${forum}/posts/${post}`, { closed: i % 2 === 0 }).then((r) => r.status)))
    // (N's message written straight in: the channel is in slow mode by now)
    const nSaid = { messageId: (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'my own words') returning id`, [general, N.id]))[0].id }
    const nEdit = await http(N.cookie, 'PATCH', `${base}/channels/${general}/messages/${nSaid.messageId}`, { content: 'my own words, fixed' })
    const seeded = await query(`with m as (insert into messages (channel_id, author_id, content, created_at) select $1, $2, 'seeded post ' || g, now() from generate_series(1, 20) g returning id)
      insert into forum_posts (message_id, channel_id, title) select id, $1, 'Seeded post' from m returning message_id`, [forum, N.id])
    await redis.del(`limit:edit:${O.id}`)
    const closes = []
    for (const p of seeded) closes.push((await http(O.cookie, 'PATCH', `${base}/channels/${forum}/posts/${p.message_id}`, { closed: true })).status)
    console.log(`  40 changes to one post at once: ${flips.filter((x) => x === 200).length} taken, ${flips.filter((x) => x === 429).length} refused; another's edit ${nEdit.status}; a moderator's 20 closes ${closes.filter((x) => x === 200).length} taken`)
    check('40 changes to one forum post at once: 30 taken, 10 refused (429); someone else\'s edit (200) and a moderator closing 20 posts (20 × 200) go through',
      [30, 10, 200, 20], [flips.filter((x) => x === 200).length, flips.filter((x) => x === 429).length, nEdit.status, closes.filter((x) => x === 200).length])
    await redis.del(`limit:edit:${M.id}`, `limit:edit:${O.id}`)
    const nowhere = crypto.randomUUID()
    const asked = await http(M.cookie, 'GET', `/api/servers/${nowhere}/members`)
    check('a server they aren’t in answers 404 and makes no limit’s key', [404, 0], [asked.status, (await redis.keys(`limit:member*:${M.id}:${nowhere}`)).length])
  }
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) for (const name of ['search', 'memberList', 'memberListAll', 'memberIds', 'react', 'rolePick', 'roleGrant', 'status', 'edit', 'people', 'homeLists', 'inviteList']) await redis.del(`limit:${name}:${u.id}`, `limit:${name}:${u.id}:${serverIdForCleanup}`)
  redis.disconnect()
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
  await query(`delete from "user" where email like 'it-actlim-seed-%@test.local'`)
}
await finish()
