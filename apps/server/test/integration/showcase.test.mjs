// 0.9.19: the seed tool (deploy/slandr showcase, src/scripts/showcase.ts) on a tiny seed, fixtures/showcase/tiny: two
// demo accounts, two channels (a help channel it never touches, and the cast's), a poll, a picture, a thread, a pin,
// an event a day out. Run twice (the second adds nothing), --rewrite, --backdate, then --reset. And the route the tool
// revokes its tokens with when it's done.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, notConfirmed, setRank, BASE, ORIGIN, PASSWORD, REPO } from './helpers.mjs'
import { Permissions } from '@slandr/shared'

const P = 'it-showcase'
const SERVER = 'Showcase Fixture'
const FIXTURE = path.join(REPO, 'apps/server/test/integration/fixtures/showcase/tiny')
const NAMES = ['Fixture Ada', 'Fixture Bo']
await cleanupLeftovers(P)

/**
 * Runs the tool from the checkout as the given admin; resolves with its exit code and what it printed. With `stopAt`,
 * it's sent SIGINT (or `signal`) once its output says that; `env` is added to its settings.
 */
function tool(admin, ...args) {
  const { stopAt = null, signal = 'SIGINT', env = {} } = typeof args[0] === 'object' && args[0] ? args.shift() : {}
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/scripts/showcase.ts', ...args, ...(admin ? ['--email', admin.email] : [])], {
      cwd: path.join(REPO, 'apps/server'),
      env: { ...process.env, SHOWCASE_PASSWORD: PASSWORD, SHOWCASE_API: BASE, SHOWCASE_ORIGIN: ORIGIN, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d; if (stopAt && out.includes(stopAt) && !child.stopped) { child.stopped = true; child.kill(signal) } })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}
const serverRow = async () => (await query(`select id, demo_at, demo_help_channel_id from servers where name = $1 and demo_at is not null`, [SERVER]))[0]
const OVERLAY = path.join(REPO, 'apps/server/test/integration/fixtures/showcase/tiny-overlay.json')
const cast = () => query(`select id, name, bio, demo_at from "user" where name = any($1) and demo_at is not null order by name`, [NAMES])
const messagesOf = (serverId) => query(`select m.id, m.content, m.parent_id, m.pinned_at, m.created_at, u.name author, c.name channel from messages m join channels c on c.id = m.channel_id left join "user" u on u.id = m.author_id where c.server_id = $1 and m.deleted_at is null order by m.created_at, m.id`, [serverId])
// Leftovers of a run that stopped: its server and demo accounts
async function clearFixture() {
  try { await clearFixtureRows() } catch (e) { console.log(`(clearing the fixture: ${e.message})`) }
}
async function clearFixtureRows() {
  for (const s of await query(`select id from servers where name = $1`, [SERVER])) await query(`delete from servers where id = $1`, [s.id])
  await query(`delete from "user" where name = any($1) and demo_at is not null`, [NAMES])
}
await clearFixture()

let A, U
const scratch = mkdtempSync(path.join(os.tmpdir(), 'slandr-showcase-'))
try {
  A = await signUp(P, 'a', 'Ada Admin')
  U = await signUp(P, 'u', 'Una User', { host: false })
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ the seed alone
  const checked = await tool(null, FIXTURE, '--check')
  check('--check reads the seed, says what’s in it and touches nothing', [0, true, true, undefined], [checked.code, /the seed is fine/.test(checked.out), /2 demo accounts \(Fixture Ada, Fixture Bo\)/.test(checked.out), await serverRow()])
  const broken = path.join(scratch, 'broken')
  mkdirSync(path.join(broken, 'media'), { recursive: true })
  const seed = JSON.parse(readFileSync(path.join(FIXTURE, 'seed.json'), 'utf8'))
  seed.categories[0].channels[1].messages[0].text = 'Hey @everyone'
  seed.server.id = '00000000-0000-4000-8000-000000000000'
  writeFileSync(path.join(broken, 'seed.json'), JSON.stringify(seed))
  copyFileSync(path.join(FIXTURE, 'media/dot.svg'), path.join(broken, 'media/dot.svg'))
  const bad = await tool(A, broken)
  check('a seed with @everyone or an unknown key (a server id) is refused before anything is made', [1, true, true, undefined], [bad.code, /No @everyone/.test(bad.out), /Unrecognized key/i.test(bad.out), await serverRow()])
  check('a User (no Manage users) can’t run it', 1, (await tool(U, FIXTURE)).code)
  check('…and made nothing', [undefined, 0], [await serverRow(), (await cast()).length])

  // ------------------------------------------------------------ only plain files inside the folder, before anything else
  // --api at a port nothing answers on: a refusal that comes first never reaches the network
  const NOWHERE = ['--api', 'http://127.0.0.1:9']
  const copyFixture = (name) => {
    const dir = path.join(scratch, name)
    mkdirSync(path.join(dir, 'media'), { recursive: true })
    copyFileSync(path.join(FIXTURE, 'seed.json'), path.join(dir, 'seed.json'))
    return dir
  }
  const linkedFile = copyFixture('linked-file')
  symlinkSync('/proc/self/environ', path.join(linkedFile, 'media/dot.svg'))
  const lf = await tool(A, linkedFile, ...NOWHERE)
  check('a media file that’s a symbolic link (to the container’s secrets) is refused before any call', [1, true, false], [lf.code, /media\/dot\.svg is a symbolic link/.test(lf.out), /No Slandr/.test(lf.out)])
  const linkedDir = path.join(scratch, 'linked-dir')
  mkdirSync(linkedDir)
  copyFileSync(path.join(FIXTURE, 'seed.json'), path.join(linkedDir, 'seed.json'))
  symlinkSync(path.join(FIXTURE, 'media'), path.join(linkedDir, 'media'))
  const ld = await tool(A, linkedDir, ...NOWHERE)
  check('…a media folder that’s a link too', [1, true], [ld.code, /reached through a symbolic link/.test(ld.out)])
  const linkedSeed = path.join(scratch, 'linked-seed')
  mkdirSync(linkedSeed)
  symlinkSync(path.join(FIXTURE, 'seed.json'), path.join(linkedSeed, 'seed.json'))
  check('…and a seed.json that’s a link', true, /seed\.json is a symbolic link/.test((await tool(A, linkedSeed, ...NOWHERE)).out))
  const notJson = copyFixture('not-json')
  writeFileSync(path.join(notJson, 'seed.json'), '{ "format": 1,\n  SECRET-WORDS-HERE }')
  const nj = await tool(A, notJson, ...NOWHERE)
  check('a seed that isn’t JSON: where, never what it says', [1, true, false], [nj.code, /seed\.json isn’t JSON/.test(nj.out), nj.out.includes('SECRET-WORDS')])
  const words = copyFixture('words')
  copyFileSync(path.join(FIXTURE, 'media/dot.svg'), path.join(words, 'media/dot.svg'))
  const wordsSeed = JSON.parse(readFileSync(path.join(FIXTURE, 'seed.json'), 'utf8'))
  wordsSeed.categories[0].channels[1].messages[0].text = 'Hello @bo: the club’s social media/x.com page is up.'
  writeFileSync(path.join(words, 'seed.json'), JSON.stringify(wordsSeed))
  check('a message that says “media/x.com” is words, not a file the seed names', [0, true], await tool(null, words, '--check').then((r) => [r.code, /the seed is fine/.test(r.out)]))
  const big = copyFixture('big')
  copyFileSync(path.join(FIXTURE, 'media/dot.svg'), path.join(big, 'media/dot.svg'))
  writeFileSync(path.join(big, 'media/dot.svg'), Buffer.alloc(11 * 1024 * 1024, 32))
  check('a picture over 10 MB is refused', true, /at most 10 MB/.test((await tool(A, big, ...NOWHERE)).out))

  // ------------------------------------------------------------ a real server of the same name is never adopted
  const real = (await http(A.cookie, 'POST', '/api/servers', { name: SERVER })).json.server
  const channelsOfReal = async () => (await query(`select name from channels where server_id = $1 order by name`, [real.id])).map((r) => r.name).join()
  const realBefore = await channelsOfReal()
  const adopt = await tool(A, FIXTURE)
  check('a server of yours by the seed’s name that isn’t Demo: it stops and changes nothing', [1, true, 0, realBefore, null], [adopt.code, /isn’t a demo server/.test(adopt.out), (await cast()).length, await channelsOfReal(), (await query(`select demo_at from servers where id = $1`, [real.id]))[0].demo_at])
  const resetReal = await tool(A, FIXTURE, '--reset')
  check('--reset with no demo server of that name deletes nothing', [0, true, true], [resetReal.code, /no demo server called/.test(resetReal.out), !!(await query(`select 1 from servers where id = $1`, [real.id]))[0]])
  await http(A.cookie, 'DELETE', `/api/servers/${real.id}`)

  // ------------------------------------------------------------ the first run
  const first = await tool(A, FIXTURE)
  if (first.code !== 0) console.log(first.out)
  check('the first run builds it', 0, first.code)
  const server = await serverRow()
  const people = await cast()
  check('the cast: two demo accounts, with the seed’s About', [2, 'A demo account of the showcase suite.'], [people.length, people[0].bio])
  const [ada, bo] = people
  check('a demo server, the seed’s help channel its help channel', [true, 'ask'], [!!server?.demo_at, (await query(`select name from channels where id = $1`, [server?.demo_help_channel_id]))[0]?.name])
  const messages = await messagesOf(server.id)
  check('every message, in the seed’s order, mentions written as the app writes them', [
    `Hello <@${bo.id}>, welcome.`, `Thanks, <@${ada.id}>!`, 'Tea or coffee?', 'A picture.', 'The host says hi.',
  ], messages.map((m) => m.content))
  check('by the cast, and the host’s by whoever ran it', ['Fixture Ada', 'Fixture Bo', 'Fixture Ada', 'Fixture Bo', 'Ada Admin'], messages.map((m) => m.author))
  check('the reply is in the first message’s thread, and that one is pinned', [messages[0].id, true], [messages[1].parent_id, !!messages[0].pinned_at])
  check('nothing in the help channel', 0, messages.filter((m) => m.channel === 'ask').length)
  check('reactions, a server emoji among them', ['custom', 'custom', '👋'], (await query(`select r.emoji from message_reactions r where r.message_id = $1 order by r.emoji`, [messages[0].id])).map((r) => (r.emoji.startsWith('custom:') ? 'custom' : r.emoji)))
  check('the poll’s votes', [['Coffee', 'Fixture Bo'], ['Tea', 'Fixture Ada']], (await query(`select a.text, u.name from poll_votes v join poll_answers a on a.id = v.answer_id join "user" u on u.id = v.user_id order by a.text`, [])).filter((r) => NAMES.includes(r.name)).map((r) => [r.text, r.name]))
  check('the picture, as a PNG made from the SVG, with its alt text', [1, 'A blue dot'], await query(`select a.alt_text from attachments a where a.message_id = $1`, [messages[3].id]).then((r) => [r.length, r[0]?.alt_text]))
  const [event] = await query(`select id, starts_at, place from server_events where server_id = $1`, [server.id])
  // 7 PM tomorrow on Denver's clock
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 86_400_000))
  check('the event: 7 PM a day from today, on the seed zone’s clock', [tomorrow, '19:00'], [
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(event.starts_at),
    new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Denver', hour: '2-digit', minute: '2-digit', hour12: false }).format(event.starts_at),
  ])
  check('an event at a fixed date that has passed is left out, and said', [0, true], [(await query(`select count(*)::int n from server_events where server_id = $1 and name = 'Fixture old meetup'`, [server.id]))[0].n, /has passed/.test(first.out)])
  check('the cast are interested; the admin who ran it isn’t', ['Fixture Ada', 'Fixture Bo'], (await query(`select u.name from server_event_interest i join "user" u on u.id = i.user_id where i.event_id = $1 order by u.name`, [event.id])).map((r) => r.name))
  check('the cast’s tokens were all revoked at the end', [true], [...new Set((await query(`select revoked_at is not null revoked from bot_tokens where bot_id = any($1)`, [people.map((p) => p.id)])).map((r) => r.revoked))])
  const chat = (await query(`select id from channels where server_id = $1 and name = 'chat'`, [server.id]))[0].id
  const send = 2n
  const everyone = (await query(`select o.deny from channel_overrides o join roles r on r.id::text = o.subject_id where o.channel_id = $1 and o.kind = 'role'`, [chat]).catch(() => []))[0]
  check('#chat is the cast’s: everyone else can’t post there', true, everyone ? (BigInt(everyone.deny) & send) === send : null)
  const safety = (await http(A.cookie, 'GET', `/api/servers/${server.id}/safety`)).json
  check('spam limits are back on after the run', true, safety?.spamLimits ?? safety?.safety?.spamLimits)
  check('the starting channels went; the seed’s are there', ['Talk', 'ask', 'chat'], (await query(`select name from channels where server_id = $1 order by name`, [server.id])).map((r) => r.name))

  // ------------------------------------------------------------ the second run adds nothing
  // As if the last run was days ago: the event ended long since (off the list), and moves to the dates this run gives it
  await query(`update server_events set starts_at = starts_at - interval '4 days', ends_at = ends_at - interval '4 days' where id = $1`, [event.id])
  // A moderator's own choice on #chat's override for everyone: kept
  const ATTACH = 16n
  await query(`update channel_overrides set deny = deny | $2 where channel_id = $1 and kind = 'role'`, [chat, String(ATTACH)])
  const second = await tool(A, FIXTURE)
  check('a second run works and says so', [0, true], [second.code, /made or changed this run \(1\)/.test(second.out)])
  check('…the same accounts, nothing posted twice', [people.map((p) => p.id), messages.map((m) => m.id)], [(await cast()).map((p) => p.id), (await messagesOf(server.id)).map((m) => m.id)])
  check('…and the event, ended days ago, moved on to tomorrow’s date (the same event, not a new one)', event.starts_at.toISOString(), (await query(`select starts_at from server_events where id = $1`, [event.id]))[0].starts_at.toISOString())
  check('…a moderator’s other bits on #chat’s override stay, with the posting rule', [true, true], await query(`select deny from channel_overrides where channel_id = $1 and kind = 'role'`, [chat]).then(([o]) => [(BigInt(o.deny) & ATTACH) === ATTACH, (BigInt(o.deny) & send) === send]))
  check('…one event still', 1, (await query(`select count(*)::int n from server_events where server_id = $1`, [server.id]))[0].n)

  // ------------------------------------------------------------ an overlay
  const hostLine = (await messagesOf(server.id)).find((m) => m.content === 'The host says hi.')
  const withIt = await tool(A, FIXTURE, '--with', OVERLAY)
  const overlaid = await messagesOf(server.id)
  check('--with: the overlay’s line in place of the seed’s is the same message, edited', [0, 'The host says hi, from the overlay.', true], [withIt.code, overlaid.find((m) => m.id === hostLine.id)?.content, !overlaid.some((m) => m.content === 'The host says hi.')])
  check('…its new line is added, pinned', [1, true], ((l) => [l.length, !!l[0]?.pinned_at])(overlaid.filter((m) => m.content === 'A pinned line of this instance’s own.')))
  // As deploy/slandr mounts it: the file alone in a folder of its own (/seed-overlay/overlay.json)
  mkdirSync(path.join(scratch, 'seed-overlay'))
  const mounted = path.join(scratch, 'seed-overlay/overlay.json')
  copyFileSync(OVERLAY, mounted)
  check('…and a second run with it, mounted as deploy/slandr mounts it, adds nothing', [0, overlaid.length, true], await tool(A, FIXTURE, '--with', mounted).then(async (r) => [r.code, (await messagesOf(server.id)).length, /nothing, it was all there/.test(r.out)]))
  const badOverlay = path.join(scratch, 'bad-overlay.json')
  writeFileSync(badOverlay, JSON.stringify({ format: 1, channels: { nowhere: { messages: [{ id: 'x', by: 'host', text: 'x' }] } } }))
  check('an overlay naming a channel the seed hasn’t is refused', [1, true], await tool(A, FIXTURE, '--with', badOverlay, ...NOWHERE).then((r) => [r.code, /#nowhere/.test(r.out)]))
  const linkedOverlay = path.join(scratch, 'linked-overlay.json')
  symlinkSync(OVERLAY, linkedOverlay)
  check('…and one that’s a symbolic link', true, /is a symbolic link/.test((await tool(A, FIXTURE, '--with', linkedOverlay, ...NOWHERE)).out))

  // ------------------------------------------------------------ stopped part way
  const stopped = await tool(A, { stopAt: '· #chat' }, FIXTURE, '--with', OVERLAY, '--rewrite', 'chat')
  const safety2 = (await http(A.cookie, 'GET', `/api/servers/${server.id}/safety`)).json
  check('stopped with Ctrl-C: it says so, revokes the cast’s tokens and turns spam limits back on', [130, true, 0, true], [
    stopped.code, /stopped \(SIGINT\)/.test(stopped.out),
    (await query(`select count(*)::int n from bot_tokens where bot_id = any($1) and revoked_at is null`, [people.map((p) => p.id)]))[0].n,
    safety2?.spamLimits ?? safety2?.safety?.spamLimits,
  ])
  check('…and the next run picks up where it stopped', 0, (await tool(A, FIXTURE, '--with', OVERLAY)).code)

  // A real member's message in the cast's channel and the help channel: never touched
  const ask = (await query(`select id from channels where server_id = $1 and name = 'ask'`, [server.id]))[0].id
  await query(`insert into server_members (server_id, user_id) values ($1, $2) on conflict do nothing`, [server.id, U.id])
  await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'A real question'), ($3, $2, 'A real reply')`, [ask, U.id, chat])

  // ------------------------------------------------------------ --rewrite
  const rewritten = await tool(A, FIXTURE, '--with', OVERLAY, '--rewrite', 'chat')
  if (rewritten.code) console.log(rewritten.out)
  const after = await messagesOf(server.id)
  check('--rewrite chat: the seed’s posts there again (the overlay’s two among them), new ones', [0, 6, true], [rewritten.code, after.filter((m) => m.channel === 'chat' && m.author !== 'Una User').length, !after.some((m) => m.id === messages[0].id)])
  check('…a real member’s messages stay, in #chat and the help channel', ['A real question', 'A real reply'], after.filter((m) => m.author === 'Una User').map((m) => m.content).sort())
  check('--rewrite of the help channel is refused', [1, true], await tool(A, FIXTURE, '--rewrite', 'ask').then((r) => [r.code, /never touched/.test(r.out)]))

  // ------------------------------------------------------------ --backdate
  const backdated = await tool(A, FIXTURE, '--with', OVERLAY, '--backdate')
  if (backdated.code) console.log(backdated.out)
  const old = await messagesOf(server.id)
  const seedOnes = old.filter((m) => m.author !== 'Una User')
  check('--backdate spreads the seed’s posts over past days, in order', [0, true, true], [backdated.code, seedOnes.every((m) => m.created_at < new Date(Date.now() - 15 * 60_000)), seedOnes.map((m) => m.content).join('|') === after.filter((m) => m.author !== 'Una User').map((m) => m.content).join('|')])
  check('…the reply still after its message', true, seedOnes.find((m) => m.parent_id).created_at > seedOnes[0].created_at)
  check('…and a real member’s messages keep their times', true, old.filter((m) => m.author === 'Una User').every((m) => m.created_at > new Date(Date.now() - 15 * 60_000)))

  // A seed of the fixture's with these channels after its own, its media's files as given (name -> from)
  const seedWith = (name, channels, media) => {
    const dir = path.join(scratch, name)
    mkdirSync(path.join(dir, 'media'), { recursive: true })
    const made = JSON.parse(readFileSync(path.join(FIXTURE, 'seed.json'), 'utf8'))
    made.categories[0].channels.push(...channels)
    writeFileSync(path.join(dir, 'seed.json'), JSON.stringify(made))
    for (const [as, from] of Object.entries({ 'dot.svg': path.join(FIXTURE, 'media/dot.svg'), ...media })) copyFileSync(from, path.join(dir, 'media', as))
    return dir
  }
  const channelId = async (name) => (await query(`select id from channels where server_id = $1 and name = $2`, [server.id, name]))[0]?.id
  const live = async (channel) => (await messagesOf(server.id)).filter((m) => m.channel === channel)

  // ------------------------------------------------------------ --rewrite where real people have been
  const places = (v) => [
    { name: 'lounge', posting: 'cast', messages: [
      { id: 'l1', by: 'ada', text: 'The first line.' },
      { id: 'l2', by: 'bo', text: 'A drawing of a dot.', files: [{ file: `media/${v}.svg`, alt: 'A dot' }] },
      { id: 'l3', by: 'ada', thread: 'l2', text: 'Nice dot.' },
      { id: 'l4', by: 'host', thread: 'l2', text: 'The host’s seeded reply.' },
      { id: 'l5', by: 'bo', text: 'A second drawing.', files: [{ file: `media/${v}.svg`, alt: 'A dot' }] },
      { id: 'l6', by: 'host', thread: 'l5', text: 'The host’s other seeded reply.' },
      { id: 'l7', by: 'ada', text: 'The last line.' },
    ] },
    { name: 'shots', type: 'gallery', posting: 'cast', posts: ['One', 'Two', 'Three', 'Four'].map((t, i) => ({ id: `s${i + 1}`, by: i % 2 ? 'bo' : 'ada', title: `Shot ${t}`, text: `Words ${v}.`, files: [{ file: `media/${v}.svg`, alt: `A dot, ${v}` }], replies: [{ id: `s${i + 1}r`, by: 'bo', text: i === 3 ? `A reply, ${v}.` : 'A reply.' }] })) },
    { name: 'book', type: 'pages', posting: 'cast', pages: [
      { id: 'p1', by: 'ada', title: 'How it works', text: `Page ${v}.\n\n![A dot](media/${v}.svg)`, replies: [{ id: 'p1r', by: 'bo', text: 'Good page.' }, { id: 'p1s', by: 'ada', text: `Comment ${v}.` }] },
      { id: 'p2', by: 'ada', title: 'Plain words', text: 'No picture here.' },
    ] },
  ]
  const dot = path.join(FIXTURE, 'media/dot.svg')
  const before = seedWith('people-old', places('old'), { 'old.svg': dot })
  const newer = seedWith('people-new', places('new'), { 'new.svg': dot })
  const built = await tool(A, before)
  if (built.code) console.log(built.out)
  check('(a seed with a channel, a gallery and pages, built)', 0, built.code)
  const at = { lounge: await channelId('lounge'), shots: await channelId('shots'), book: await channelId('book') }
  const titles = async () => Object.fromEntries((await query(`select f.title, f.message_id from forum_posts f join messages m on m.id = f.message_id where m.channel_id = $1 and m.deleted_at is null`, [at.shots])).map((r) => [r.title, r.message_id]))
  const oldPosts = await titles()
  const lineId = async (text) => (await live('lounge')).find((m) => m.content === text)?.id
  const drawing = await lineId('A drawing of a dot.')
  const pageOf = async (title) => (await query(`select id, version, content, thread_root_id from pages where channel_id = $1 and title = $2`, [at.book, title]))[0]
  const page1 = await pageOf('How it works'), page2 = await pageOf('Plain words')
  const persons = [
    [at.lounge, U.id, 'Una under the drawing', drawing], [at.lounge, U.id, 'Una in the channel', null],
    [at.shots, U.id, 'Una under shot one', oldPosts['Shot One']], [at.shots, A.id, 'The host’s own words', oldPosts['Shot Three']],
    [at.shots, U.id, 'Una under shot four', oldPosts['Shot Four']], [at.book, U.id, 'Una’s comment', page1.thread_root_id],
  ]
  for (const p of persons) await query(`insert into messages (channel_id, author_id, content, parent_id) values ($1, $2, $3, $4)`, p)
  await query(`insert into held_messages (server_id, channel_id, author_id, parent_id, nonce, content, held_by, filter_name) values ($1, $2, $3, $4, 'held-1', 'Una, waiting', 'filter', 'x')`, [server.id, at.lounge, U.id, await lineId('The last line.')])
  // Whether each is still there, under what it was said under, that still there too
  const reachable = async () => (await query(`select m.content from messages m left join messages p on p.id = m.parent_id where m.content = any($1) and m.deleted_at is null and (m.parent_id is null or (p.id = any($2::uuid[]) and p.deleted_at is null)) order by m.content`, [persons.map((p) => p[2]), persons.map((p) => p[3]).filter(Boolean)])).map((r) => r.content)
  const everyone6 = persons.map((p) => p[2]).sort()
  const doubled = async () => (await query(`select coalesce(f.title, m.content) words, count(*)::int n from messages m left join forum_posts f on f.message_id = m.id where m.channel_id = any($1) and m.deleted_at is null group by m.channel_id, m.parent_id, m.author_id, 1 having count(*) > 1`, [Object.values(at)])).map((r) => r.words)
  const REWRITE = ['--rewrite', 'lounge', '--rewrite', 'shots', '--rewrite', 'book']
  const over = await tool(A, newer, ...REWRITE)
  if (over.code) console.log(over.out)
  check('--rewrite where a member and the host have replied: it works, and their messages are all there, under what they were said under', [0, everyone6], [over.code, await reachable()])
  check('…nothing is there twice', [], await doubled())
  const newPosts = await titles()
  check('…the posts they replied under are the same ones, and the other is a new one', [true, false, true, true], ['One', 'Two', 'Three', 'Four'].map((t) => newPosts[`Shot ${t}`] === oldPosts[`Shot ${t}`]))
  check('…in the channel too (the host’s own seeded reply keeps nothing; a reply held for a moderator does)', [drawing, true, true], [await lineId('A drawing of a dot.'), !!(await lineId('A second drawing.')), /“The last line\.” by Fixture Ada stays as it is, with what’s under it: Una User \(a reply waiting for a moderator\)/.test(over.out)])
  const pictures = (id) => query(`select a.filename from attachments a where a.message_id = $1`, [id]).then((r) => r.map((x) => x.filename.replace(/\..*/, '')).join())
  check('…pictures: the old one where they replied, the new one where nobody had', ['old', 'new', 'old', 'new'], await Promise.all([drawing, await lineId('A second drawing.'), newPosts['Shot One'], newPosts['Shot Two']].map(pictures)))
  check('…each of them named, with who replied', [true, true, true, true], [/“A drawing of a dot\.” by Fixture Bo stays as it is, with what’s under it: Una User/, /“Shot One” by Fixture Ada stays as it is, with what’s under it: Una User/, /“Shot Three” by Fixture Ada stays as it is, with what’s under it: you/, /“Shot Four” has a real person’s replies or reactions and older lines of the seed’s under it/].map((re) => re.test(over.out)))
  const page1b = await pageOf('How it works')
  check('…a page is changed in place: the same one, a version on, its text the seed’s; one that’s as the seed has it isn’t saved again', [page1.id, page1.thread_root_id, page1.version + 1, true, page2.version], [page1b.id, page1b.thread_root_id, page1b.version, page1b.content.startsWith('Page new.'), (await pageOf('Plain words')).version])
  check('…its comments: the member’s, the cast’s as the seed has them', ['Comment new.', 'Good page.', 'Una’s comment'], (await query(`select content from messages where parent_id = $1 and deleted_at is null order by content`, [page1.thread_root_id])).map((r) => r.content))
  const ids6 = async () => (await messagesOf(server.id)).map((m) => m.id).sort().join()
  const settledAt = await ids6()
  const plain6 = await tool(A, newer)
  check('a plain run after it changes nothing', [0, true, true], [plain6.code, /nothing, it was all there/.test(plain6.out), settledAt === await ids6()])
  const twice = await tool(A, newer, ...REWRITE)
  check('a second --rewrite: the same, nothing doubled', [0, everyone6, []], [twice.code, await reachable(), await doubled()])

  // Killed outright in the middle, then run again
  const counts = async () => [(await live('lounge')).length, (await live('shots')).length, (await live('book')).length]
  const whole = await counts()
  for (const stopAt of ['#lounge: deleted', '· #shots', '#shots: deleted', '· #book']) {
    const killed = await tool(A, { stopAt, signal: 'SIGKILL' }, newer, ...REWRITE)
    const next = await tool(A, newer)
    check(`killed at “${stopAt}”: the next run ends with every post once, and the members’ as they were`, [null, 0, whole, [], everyone6, true], [killed.code, next.code, await counts(), await doubled(), await reachable(), /spam limits are off/.test(next.out)])
  }
  await http(A.cookie, 'PATCH', `/api/servers/${server.id}/safety`, { spamLimits: true })
  await query(`update pages set content = '…' where id = $1`, [page1.id])
  check('a page left unfinished by a run that was killed is finished by the next, with its comments', [0, true, page1.id, everyone6], [(await tool(A, newer)).code, (await pageOf('How it works')).content.startsWith('Page new.'), (await pageOf('How it works')).id, await reachable()])
  const byUna = await pageOf('Plain words')
  await query(`update pages set updated_by = $2, content = 'Una’s text' where id = $1`, [byUna.id, U.id])
  const theirs = await tool(A, newer, '--rewrite', 'book')
  check('a page a member saved last stays, and is named', [0, 'Una’s text', true], [theirs.code, (await pageOf('Plain words')).content, /the page “Plain words” stays as it is, as Una User saved it last/.test(theirs.out)])
  // A member's name with terminal codes and a line break in it, as the app lets anyone choose: printed escaped, on its own line
  const renamed = await http(U.cookie, 'POST', '/api/auth/update-user', { name: 'Una\u001b]0;owned\u0007\u001b[2K\n  + an extra line' })
  const named = await tool(A, newer, '--rewrite', 'book')
  // eslint-disable-next-line no-control-regex
  check('…by a name with terminal codes and a line break: printed as plain escaped text', [200, 0, null, true, false], [renamed.status, named.code, named.out.match(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g),
    named.out.includes('stays as it is, as Una\\u001b]0;owned\\u0007\\u001b[2K\\u000a  + an extra line saved it last'), named.out.split('\n').some((l) => l.startsWith('  + an extra line'))])
  await http(U.cookie, 'POST', '/api/auth/update-user', { name: 'Una User' })

  // ------------------------------------------------------------ --rewrite where real people have reacted and voted, and nothing else
  const PEOPLE = { question: 'Which one?', answers: [{ text: 'This', votes: ['ada'] }, { text: 'That', votes: ['bo'] }] }
  const touched = (v) => [
    { name: 'touched', posting: 'cast', messages: [
      { id: 't1', by: 'ada', text: 'Reacted to.', reactions: { '🎉': ['bo'] } },
      { id: 't2', by: 'bo', poll: PEOPLE },
      { id: 't3', by: 'ada', text: 'With a reply.' }, { id: 't4', by: 'bo', thread: 't3', text: 'The cast’s reply.' },
      { id: 't5', by: 'ada', text: 'Only the cast reacted.', reactions: { '🎉': ['bo'] } },
      { id: 't6', by: 'bo', poll: { ...PEOPLE, question: 'Only the cast voted?' } },
      { id: 't7', by: 'ada', text: 'Same words.' }, { id: 't8', by: 'bo', thread: 't7', text: `Reply ${v}.` },
      { id: 't9', by: 'ada', text: `Changed, ${v}.` },
    ] },
    { name: 'notes', type: 'pages', posting: 'cast', pages: [{ id: 'n1', by: 'ada', title: 'Notes', text: `Notes ${v}.`, replies: [{ id: 'n1a', by: 'bo', text: `Note ${v}.` }] }] },
  ]
  const touchedOld = seedWith('touched-old', touched('old'), {}), touchedNew = seedWith('touched-new', touched('new'), {})
  const builtT = await tool(A, touchedOld)
  if (builtT.code) console.log(builtT.out)
  const inT = async () => (await query(`select m.id, coalesce(p.question, m.content) words, m.parent_id from messages m left join polls p on p.message_id = m.id join channels c on c.id = m.channel_id where c.server_id = $1 and c.name in ('touched', 'notes') and m.deleted_at is null`, [server.id]))
  const idT = async (words) => (await inT()).filter((m) => m.words === words).map((m) => m.id)
  const wereT = Object.fromEntries((await inT()).map((m) => [m.words, m.id]))
  const unas = ['Reacted to.', 'The cast’s reply.', 'Same words.', 'Changed, old.', 'Note old.']
  for (const w of unas) await query(`insert into message_reactions (message_id, user_id, emoji) values ($1, $2, '👍')`, [wereT[w], U.id])
  await query(`insert into poll_votes (poll_id, answer_id, user_id) select a.poll_id, a.id, $2 from poll_answers a join polls p on p.id = a.poll_id where p.message_id = $1 and a.text = 'This'`, [wereT['Which one?'], U.id])
  const hers = async () => [
    (await query(`select count(*)::int n from message_reactions r join messages m on m.id = r.message_id and m.deleted_at is null where r.user_id = $1 and r.message_id = any($2)`, [U.id, unas.map((w) => wereT[w])]))[0].n,
    (await query(`select count(*)::int n from poll_votes v join polls p on p.id = v.poll_id join messages m on m.id = p.message_id and m.deleted_at is null where v.user_id = $1 and m.id = $2`, [U.id, wereT['Which one?']]))[0].n]
  check('(a seed built, with five of a member’s reactions and a vote of hers in it)', [0, [5, 1]], [builtT.code, await hers()])
  const T = ['--rewrite', 'touched', '--rewrite', 'notes']
  const overT = await tool(A, touchedNew, ...T)
  if (overT.code) console.log(overT.out)
  check('--rewrite where a member has only reacted and voted: her reactions and her vote are all there', [0, [5, 1]], [overT.code, await hers()])
  check('…what only the cast reacted to or voted in is posted again, once', [[true, 1], [true, 1]], await Promise.all(['Only the cast reacted.', 'Only the cast voted?'].map(async (w) => { const now = await idT(w); return [now[0] !== wereT[w], now.length] })))
  check('…a line whose words changed is posted beside the one she reacted to, and a page is changed in place', [1, 1, true], [(await idT('Changed, new.')).length, (await idT('Changed, old.')).length, (await query(`select p.content from pages p join channels c on c.id = p.channel_id where c.server_id = $1 and c.name = 'notes'`, [server.id]))[0].content === 'Notes new.'])
  check('…each is named, with what she did', [true, true, true, true, true], [/“Reacted to\.” by Fixture Ada stays as it is, with what’s under it: Una User reacted there\./, /“Which one\?” by Fixture Bo stays as it is, with what’s under it: one real person voted in it\./, /“With a reply\.” by Fixture Ada stays as it is, with what’s under it: Una User reacted there\./,
    /t7 has a real person’s replies or reactions and older lines of the seed’s under it/, /the page “Notes” has a real person’s replies or reactions and older lines/].map((re) => re.test(overT.out)))
  const idsT = async () => (await inT()).map((m) => m.id).sort().join()
  const settledT = await idsT()
  const plainT = await tool(A, touchedNew)
  check('…a plain run after it changes nothing', [0, true], [plainT.code, settledT === await idsT()])
  const twiceT = await tool(A, touchedNew, ...T)
  check('…and a second --rewrite leaves hers again, and doubles nothing', [0, [5, 1], (await inT()).length, 1], [twiceT.code, await hers(), settledT.split(',').length, (await idT('Changed, new.')).length])

  // ------------------------------------------------------------ --rewrite: a full page, the host's older lines, what waits, what's locked
  const picturesOf40 = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a${i}.svg`, dot]))
  const corners = (v) => [
    { name: 'front', posting: 'host', messages: [{ id: 'f1', by: 'host', pin: true, text: 'Welcome to the corners.' }, { id: 'f2', by: 'host', pin: true, text: `The look is ${v}.` }] },
    { name: 'room', posting: 'cast', messages: [
      { id: 'r1', by: 'ada', text: 'Quick one, @bo: is it on?' }, { id: 'r2', by: 'host', thread: 'r1', text: `The host says ${v}.` },
      { id: 'r3', by: 'bo', text: 'A thing.' }, { id: 'r4', by: 'ada', thread: 'r3', text: 'Nice thing.' }, { id: 'r5', by: 'bo', thread: 'r3', text: 'Very.' },
      { id: 'r6', by: 'ada', text: 'A quiet thing.', pin: true }, { id: 'r7', by: 'bo', thread: 'r6', text: 'Shh.' },
      { id: 'r8', by: 'bo', text: 'The end of the room.' },
    ] },
    { name: 'board', type: 'forum', posting: 'cast', posts: [{ id: 'b1', by: 'ada', title: 'Locked up', text: 'A post.', replies: [{ id: 'b1a', by: 'bo', text: 'First reply.' }, { id: 'b1b', by: 'bo', text: 'Second reply.' }] }] },
    { name: 'album', type: 'pages', posting: 'cast', pages: [{ id: 'al', by: 'ada', title: 'Album', text: `Album ${v}.\n\n${Object.keys(picturesOf40).map((f) => `![A dot](media/${f})`).join('\n')}`, replies: [{ id: 'al1', by: 'bo', text: `Good album, ${v}.` }] }] },
    { name: 'beyond', posting: 'cast', messages: [{ id: 'y1', by: 'ada', text: `Beyond, ${v}.` }] },
  ]
  const cornersBlue = seedWith('corners-blue', corners('blue'), picturesOf40), cornersRed = seedWith('corners-red', corners('red'), picturesOf40)
  const cornered = await tool(A, cornersBlue)
  if (cornered.code) console.log(cornered.out)
  check('(a seed with those, built)', 0, cornered.code)
  // (a reorder takes at most five moves between categories, and this server has more channels than that)
  const order = async () => (await http(A.cookie, 'GET', `/api/servers/${server.id}/channels`)).json.channels
  const inOrder = (await order()).map((c) => c.id), ofSeed = corners('blue').map((c) => c.name)
  await http(A.cookie, 'PUT', `/api/servers/${server.id}/channels/order`, { channelIds: [...inOrder].reverse() })
  const tidied = await tool(A, cornersBlue)
  check('channels put in another order by hand are in the seed’s again after a run', [true, 0, ofSeed], [inOrder.length > 6, tidied.code, (await order()).map((c) => c.name).filter((n) => ofSeed.includes(n))])
  const held = (text, channel, parent, ago = 0) => query(`insert into held_messages (server_id, channel_id, author_id, parent_id, nonce, content, held_by, filter_name, created_at) values ($1, $2, $3, $4, gen_random_uuid()::text, $5, 'filter', 'x', now() - make_interval(hours => $6)) returning id`, [server.id, channel, U.id, parent, text, ago]).then(([r]) => r.id)
  const idOf = async (channel, text) => (await live(channel)).find((m) => m.content === text)?.id

  // A page out of room for pictures: a member's words in its History, and a comment that waits for a moderator
  const albumAt = await channelId('album')
  const album = async () => (await query(`select id, thread_root_id, content, version from pages where channel_id = $1`, [albumAt]))[0]
  const firstAlbum = await album()
  const saved = await http(A.cookie, 'PUT', `/api/channels/${albumAt}/pages/${firstAlbum.id}`, { title: 'Album', content: `Una’s long account.\n\n${firstAlbum.content}`, baseVersion: firstAlbum.version })
  check('(a page with a member’s words in its History)', 200, saved.status)
  const waits = await held('Una, on the album', albumAt, firstAlbum.thread_root_id)
  const roomy = await tool(A, cornersBlue, '--rewrite', 'album')
  const fullPage = await tool(A, cornersRed, '--rewrite', 'album')
  if (fullPage.code) console.log(fullPage.out)
  const history = () => query(`select count(*)::int n from page_versions where page_id = $1 and content like 'Una’s long account%'`, [firstAlbum.id]).then(([r]) => r.n)
  check('--rewrite of a page with no room for more pictures: the same page stays, with its History, and is named', [0, 0, firstAlbum.id, true, 1, true], [roomy.code, fullPage.code, (await album())?.id, (await album())?.content.startsWith('Album blue.'), await history(), /the page “Album” keeps its text and its pictures: it holds as many pictures as a page may/.test(fullPage.out)])
  check('…the cast’s comments there are the seed’s', ['Good album, red.'], (await query(`select content from messages where parent_id = $1 and deleted_at is null`, [firstAlbum.thread_root_id])).map((r) => r.content))
  // (a member by an invite, who may post there, as whoever's comment waits could)
  await query(`delete from server_members where server_id = $1 and user_id = $2`, [server.id, U.id])
  const { invite } = (await http(A.cookie, 'POST', `/api/servers/${server.id}/invites`, {})).json
  await http(U.cookie, 'POST', `/api/invites/${invite.code}/accept`)
  await http(A.cookie, 'PUT', `/api/servers/${server.id}/channels/${albumAt}/permissions/user/${U.id}`, { allow: String(Permissions.SEND_MESSAGES), deny: '0' })
  const postedLate = await http(A.cookie, 'POST', `/api/servers/${server.id}/held/${waits}/post`, {})
  check('…and the comment that waited can still be posted', [true, 1], [postedLate.status < 300, (await query(`select count(*)::int n from messages where parent_id = $1 and content = 'Una, on the album' and deleted_at is null`, [firstAlbum.thread_root_id]))[0].n])

  // The host's own lines in the seed's older words
  const reworded = await tool(A, cornersRed, '--rewrite', 'front')
  check('--rewrite after a line of the host’s was changed: the older one stays, and is named', [0, ['The look is blue.', 'The look is red.', 'Welcome to the corners.'], true], [reworded.code, (await live('front')).map((m) => m.content).sort(), /#front: a post of yours there isn’t one of the seed’s lines, so it stays: “The look is blue\.”\. If the seed had it before you changed its words, delete it in the app/.test(reworded.out)])
  const quick = (await live('room')).find((m) => m.content.startsWith('Quick one')).id
  const answered = await tool(A, cornersRed, '--rewrite', 'room')
  check('…a reply of the host’s: its message stays, named with the cast’s names, the older reply named too', [0, true, true], [answered.code, (await live('room')).some((m) => m.id === quick), /“Quick one, @Fixture Bo: is it on\?” by Fixture Ada stays as it is, with what’s under it: you replied there.+If your “The host says blue\.” there is an older line of the seed’s, delete that one first/.test(answered.out)])
  await query(`update messages set deleted_at = now() where content = 'The host says blue.'`)

  // A reply that waits behind 200 older ones, which is all the server lists
  const roomAt = await channelId('room'), thing = await idOf('room', 'A thing.')
  await held('Una, behind them', roomAt, thing)
  await query(`insert into held_messages (server_id, channel_id, author_id, nonce, content, held_by, filter_name, created_at) select $1, $2, $3, 'many-' || n, 'An older one', 'filter', 'x', now() - interval '1 day' from generate_series(1, 200) n`, [server.id, roomAt, U.id])
  const behind = await tool(A, cornersRed, '--rewrite', 'room')
  check('--rewrite while 200 messages wait for a moderator: the post with a reply behind them stays, and the run says so', [0, thing, true], [behind.code, await idOf('room', 'A thing.'), /#room: .*“A thing\.” by Fixture Bo.* stay as they are: 200 messages or more wait for a moderator on this server/.test(behind.out)])
  await query(`delete from held_messages where server_id = $1 and channel_id = $2`, [server.id, roomAt])

  // Locked by a moderator, with one of the cast's replies gone
  const goes = async (channel, text) => query(`update messages set deleted_at = now() where id = $1`, [await idOf(channel, text)])
  await goes('room', 'Nice thing.'); await goes('room', 'Very.'); await goes('room', 'Shh.'); await goes('board', 'Second reply.'); await goes('beyond', 'Beyond, red.')
  await query(`update messages set thread_locked_at = now() where id = any($1)`, [[await idOf('room', 'A thing.'), await idOf('board', 'A post.')]])
  await query(`update messages set replies_locked = true where id = $1`, [await idOf('room', 'A quiet thing.')])
  const shut = await tool(A, cornersRed)
  if (shut.code) console.log(shut.out)
  check('a locked thread or post that lacks the cast’s replies: they’re left out and said, and the run goes on to the end', [0, true, true, true, true], [shut.code, /#room: “A thing\.” is locked, or its replies are turned off, so 2 of the seed’s replies there weren’t added/.test(shut.out), /#room: “A quiet thing\.” is locked.+one of the seed’s replies there wasn’t added/.test(shut.out), /#board: “Locked up” is locked.+one of the seed’s replies there wasn’t added/.test(shut.out), !!await idOf('beyond', 'Beyond, red.')])
  await query(`update messages set thread_locked_at = null, replies_locked = false where channel_id in (select id from channels where server_id = $1)`, [server.id])
  const opened = await tool(A, cornersRed)
  check('…and once unlocked, a run adds them, once', [0, [1, 1, 1, 1]], [opened.code, await Promise.all([['room', 'Nice thing.'], ['room', 'Very.'], ['room', 'Shh.'], ['board', 'Second reply.']].map(async ([c, text]) => (await live(c)).filter((m) => m.content === text).length))])

  // ------------------------------------------------------------ the revoke route
  const ada2 = people[0].id
  await notConfirmed(A)
  const t = await http(A.cookie, 'POST', `/api/instance/demo-accounts/${ada2}/token`)
  check('a new token asks Confirm it’s you', [403, 'CONFIRM_FIRST'], [t.status, t.json?.code])
  check('a User can’t revoke a demo account’s tokens', 403, (await http(U.cookie, 'DELETE', `/api/instance/demo-accounts/${ada2}/token`)).status)
  check('…nor an Admin those of an ordinary account', 409, (await http(A.cookie, 'DELETE', `/api/instance/demo-accounts/${U.id}/token`)).status)
  await query(`update bot_tokens set revoked_at = null where bot_id = $1`, [ada2])
  check('an Admin revokes them: 204, and none works', [204, 0], [(await http(A.cookie, 'DELETE', `/api/instance/demo-accounts/${ada2}/token`)).status, (await query(`select count(*)::int n from bot_tokens where bot_id = $1 and revoked_at is null`, [ada2]))[0].n])
  const revokes = async () => (await query(`select count(*)::int n from audit_log where target_user_id = $1 and action = 'user.demo-token-off'`, [ada2]))[0].n
  const audited = await revokes()
  await http(A.cookie, 'DELETE', `/api/instance/demo-accounts/${ada2}/token`)
  check('…audited (user.demo-token-off), and not again when there was nothing to revoke', [true, audited], [audited >= 1, await revokes()])

  // ------------------------------------------------------------ --reset
  // Ada is in another demo server too (a showcase that reuses her by name): she stays
  const other = (await http(A.cookie, 'POST', '/api/servers', { name: 'Showcase Fixture, the other' })).json.server
  await http(A.cookie, 'POST', `/api/instance/servers/${other.id}/demo`, { helpChannelId: null })
  await query(`insert into server_members (server_id, user_id) values ($1, $2)`, [other.id, people[0].id])
  const reset = await tool(A, FIXTURE, '--reset')
  check('--reset deletes the server and the cast’s demo accounts', [0, undefined, ['Fixture Ada']], [reset.code, await serverRow(), (await cast()).map((p) => p.name)])
  check('…but not one that’s in another server too, and says so', true, /Fixture Ada \([^)]+\): kept, it's in another server too/.test(reset.out))
  await http(A.cookie, 'DELETE', `/api/servers/${other.id}`)
} finally {
  await clearFixture()
  rmSync(scratch, { recursive: true, force: true })
  for (const u of [A, U]) if (u) await deleteAccount(u)
}
await finish()
