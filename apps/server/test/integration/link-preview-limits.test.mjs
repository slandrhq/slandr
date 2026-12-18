// 0.10.0, S26 (F4-D2): a link's preview is fetched only for a link in a message the asker reads, and fetching is
// counted: 30 fetches in 10 minutes per account and 600 for the instance (named limits, lib/rateLimit.ts's
// mayFetchPreview), where reading a kept preview counts only against the 120 asks a minute. Measured as an attack: many
// links with no message, a message the asker can't see, five accounts posting 120 fresh links each, then twenty more
// (the instance's count), and someone scrolling back through kept previews past their week with both counts spent.
// Without the internet: one stand-in on this machine answers for YouTube and Steam (PREVIEW_TEST_ENDPOINTS), as
// link-preview-sites does, and counts what the server asked it.
// Needs named limits on with the test hooks: a server with RATE_LIMITS=on, PREVIEW_TEST_ENDPOINTS=on and NODE_ENV=test
// (in production the stand-in is never used), and the same three here (CI's step for it sets them on both). With the
// limits on but the hooks said off here, it fails without asking anything; if the server ignores the stand-in anyway,
// it fails at the first link and asks nothing more.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, REPO, envVar } from './helpers.mjs'

if (envVar('RATE_LIMITS') !== 'on') {
  console.log('  SKIP  named limits with the test hooks are off on this server (RATE_LIMITS=on, PREVIEW_TEST_ENDPOINTS=on)')
  await finish()
}
// Never against the real sites: without the stand-in this suite would make the server fetch hundreds of real previews
if (envVar('PREVIEW_TEST_ENDPOINTS') !== 'on' || envVar('NODE_ENV') === 'production') {
  check('the preview stand-in is on (PREVIEW_TEST_ENDPOINTS=on, NODE_ENV not production)', true, false)
  await finish()
}
const P = 'it-lplim'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const TEST_KEY = 'slandr:test:previews-url'
const savedTest = await redis.get(TEST_KEY)
const [saved] = await query(`select link_previews, loose_previews from instance_settings where id = 1`)
const forget = async (...patterns) => { for (const pattern of patterns) { const keys = await redis.keys(pattern); if (keys.length) await redis.del(...keys) } }
const forgetLimits = () => forget('limit:previewFetch*', 'limit:linkPreview:*')

// ------------------------------------------------------------ the stand-in: YouTube's oEmbed and Steam's store, each with a picture
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const asked = []
const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const standIn = createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  const [, host, ...rest] = u.pathname.split('/')
  const site = new URL(`http://${host}/${rest.join('/')}${u.search}`)
  asked.push(host)
  if (host === 'www.youtube.com') {
    const id = new URL(site.searchParams.get('url') ?? 'https://x/').searchParams.get('v')
    return json(res, { title: `Clip ${id}`, author_name: 'Bench Notes', thumbnail_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` })
  }
  if (host === 'store.steampowered.com') {
    const id = site.searchParams.get('appids')
    return json(res, { [id]: { success: true, data: { name: `Game ${id}`, required_age: 0, content_descriptors: { ids: [] }, developers: ['Studio'], header_image: `https://shared.akamai.steamstatic.com/apps/${id}/header.jpg` } } })
  }
  if (host === 'i.ytimg.com' || host === 'shared.akamai.steamstatic.com') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
  res.writeHead(404); res.end()
})
await new Promise((r) => standIn.listen(0, '127.0.0.1', r))
const sites = () => asked.filter((h) => h === 'www.youtube.com' || h === 'store.steampowered.com').length
const pictures = () => asked.filter((h) => h === 'i.ytimg.com' || h === 'shared.akamai.steamstatic.com').length

// Links of the run's own, never asked before, as their canonical addresses: YouTube ids (11 characters), Steam app ids
const RUN = Date.now().toString(36).slice(-5), RUN_DIGITS = 100_000 + (Date.now() % 900_000)
const all = []
const fresh = () => {
  const n = all.length + 1
  const url = n % 2 ? `https://www.youtube.com/watch?v=L${RUN}${String(n).padStart(5, '0')}` : `https://store.steampowered.com/app/${RUN_DIGITS}${String(n).padStart(4, '0')}`
  all.push(url)
  return url
}
const ours = () => query(`select url, thumbnail_key from link_previews where url = any($1)`, [all])
const uploads = envVar('UPLOADS_DIR')
// (no folder yet: none stored; no folder to look in, as on a server with storage of its own: null)
const files = () => (uploads ? (existsSync(path.join(uploads, 'previews')) ? readdirSync(path.join(uploads, 'previews')).length : 0) : null)

const users = []
let serverId
try {
  await forgetLimits()
  await redis.set(TEST_KEY, `http://127.0.0.1:${standIn.address().port}`)
  await query(`update instance_settings set link_previews = true, loose_previews = false where id = 1`)
  const made = async (tag, count) => { const list = []; for (let i = 0; i < count; i++) list.push(await signUp(P, `${tag}${i}`, `Limits ${tag}${i}`)); users.push(...list); return list }
  const [owner] = await made('o', 1)
  const posters = await made('p', 5), outsiders = await made('x', 3), [reader] = await made('r', 1), wave = await made('q', 20)
  const created = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Preview Limits' })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  await joinByInvite(owner, serverId, ...posters, ...outsiders, reader, ...wave)
  const post = async (user, content, channelId = general) => (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3) returning id`, [channelId, user.id, content]))[0].id
  const ask = (user, url, messageId) => http(user.cookie, 'GET', `/api/link-previews?url=${encodeURIComponent(url)}${messageId ? `&messageId=${messageId}` : ''}`)
  const tally = (answers) => answers.reduce((o, r) => ({ ...o, [r.status]: (o[r.status] ?? 0) + 1 }), {})
  const files0 = files(), sites0 = sites()
  // The server asks the stand-in, not the real site: one link asked first, or nothing more is asked
  const first = fresh()
  const firstId = await post(owner, `First: ${first}`)
  const firstAsk = await ask(owner, first, firstId)
  if (!(firstAsk.status === 200 && sites() - sites0 === 1)) {
    check('the server asks the stand-in for a link\'s preview (its test hook on)', [200, 1], [firstAsk.status, sites() - sites0])
    throw new Error('the stand-in was never asked: stopping before asking anything more')
  }
  await forgetLimits()
  const sites0b = sites()

  // ------------------------------------------------------------ no message: nothing fetched, nothing kept
  const loose = Array.from({ length: 300 }, fresh)
  const bare = await Promise.all(loose.map((url, i) => ask(outsiders[i % 3], url)))
  check('300 links asked with no message by three accounts at once: 300 × 404 NO_PREVIEW', [{ 404: 300 }, true], [tally(bare), bare.every((r) => r.json?.code === 'NO_PREVIEW')])
  check('…the sites asked nothing, no row kept, no picture stored', [0, 1, files0 === null ? null : files0 + 1], [sites() - sites0b, (await ours()).length, files()])
  console.log(`  (measured: ${JSON.stringify(tally(bare))}; the sites asked ${sites() - sites0b}, ${(await ours()).length - 1} rows, ${files() === null ? '?' : files() - files0 - 1} pictures)`)

  // ------------------------------------------------------------ a message the asker can't see
  const staff = (await http(owner.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'staff-previews', type: 'text', isPrivate: true })).json.channel.id
  const secret = fresh()
  const inStaff = await post(owner, `Staff only: ${secret}`, staff)
  check('a link in a private channel, asked with its message by someone outside: 404 NO_PREVIEW, never fetched', [404, 'NO_PREVIEW', 0], await ask(outsiders[0], secret, inStaff).then((r) => [r.status, r.json?.code, sites() - sites0b]))

  // ------------------------------------------------------------ five accounts, 40 messages of 3 fresh links each
  await forgetLimits()
  const sites1 = sites(), pictures1 = pictures()
  const batches = await Promise.all(posters.map(async (p) => {
    const links = []
    for (let m = 0; m < 40; m++) { const three = [fresh(), fresh(), fresh()]; const id = await post(p, three.join(' and ')); for (const url of three) links.push({ url, id }) }
    return links
  }))
  const answers = await Promise.all(posters.map((p, i) => Promise.all(batches[i].map(({ url, id }) => ask(p, url, id)))))
  const fetchedBy = answers.map((a) => a.filter((r) => r.status === 200).length)
  check('5 accounts × 120 fresh links in their own messages, at once: 30 fetched each, the rest 404 NO_PREVIEW', [[30, 30, 30, 30, 30], [90, 90, 90, 90, 90]], [fetchedBy, answers.map((a) => a.filter((r) => r.status === 404 && r.json?.code === 'NO_PREVIEW').length)])
  check('…the sites asked 150 times, 150 pictures fetched', [150, 150], [sites() - sites1, pictures() - pictures1])
  console.log(`  (measured: per account ${fetchedBy.join(', ')} fetched of 120; the instance ${sites() - sites1})`)

  // ------------------------------------------------------------ a second account reading them: the kept ones, for nothing
  const kept = batches.flatMap((b, i) => b.filter((_, j) => answers[i][j].status === 200))
  const sites2 = sites()
  const read = await Promise.all(kept.slice(0, 100).map(({ url, id }) => ask(reader, url, id)))
  check('another member reading 100 of them: 100 previews, the sites asked nothing more', [{ 200: 100 }, 0], [tally(read), sites() - sites2])

  // ------------------------------------------------------------ the instance's count: twenty more accounts, 30 fresh links each
  const waveLinks = await Promise.all(wave.map(async (q) => {
    const links = []
    for (let m = 0; m < 10; m++) { const three = [fresh(), fresh(), fresh()]; const id = await post(q, three.join(' ')); for (const url of three) links.push({ url, id }) }
    return links
  }))
  const waveAnswers = (await Promise.all(wave.map((q, i) => Promise.all(waveLinks[i].map(({ url, id }) => ask(q, url, id)))))).flat()
  const waveFetched = waveAnswers.filter((r) => r.status === 200).length
  check('…20 accounts × 30 more at once: the instance stops at 600 fetches in 10 minutes (450 more), the rest 404', [450, 150, 600], [waveFetched, waveAnswers.filter((r) => r.status === 404).length, sites() - sites1])
  console.log(`  (measured: the 20 fetched ${waveFetched} of 600; the instance ${sites() - sites1} in all)`)

  // ------------------------------------------------------------ kept previews past their week, with both counts spent
  // (a minute later, as far as the 120 asks a minute go)
  await forget('limit:linkPreview:*')
  await query(`update link_previews set fetched_at = now() - interval '8 days' where url = any($1)`, [kept.map((k) => k.url)])
  const sites4 = sites()
  const old = await Promise.all(kept.slice(0, 100).map(({ url, id }) => ask(posters[0], url, id)))
  check('scrolling back through 100 kept previews past their 7 days, both counts spent: 100 cards as kept, nothing fetched', [{ 200: 100 }, 0], [tally(old), sites() - sites4])
  check('rows kept: one per link fetched (600, and the first), none for a link refused', 601, (await ours()).length)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  const rows = await ours().catch(() => [])
  await query(`delete from link_previews where url = any($1)`, [rows.map((r) => r.url)])
  if (uploads) for (const r of rows) if (r.thumbnail_key) rmSync(path.join(uploads, r.thumbnail_key), { force: true })
  await forgetLimits()
  await query(`update instance_settings set link_previews = $1, loose_previews = $2 where id = 1`, [saved.link_previews, saved.loose_previews])
  if (savedTest) await redis.set(TEST_KEY, savedTest); else await redis.del(TEST_KEY)
  redis.disconnect()
  standIn.close()
  if (serverId) await query(`delete from servers where id = $1`, [serverId])
  for (const u of users) await deleteAccount(u)
}
await finish()
