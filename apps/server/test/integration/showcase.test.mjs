// 0.9.19: the seed tool (deploy/slandr showcase, src/scripts/showcase.ts) on a tiny seed, fixtures/showcase/tiny: two
// demo accounts, two channels (a help channel it never touches, and the cast's), a poll, a picture, a thread, a pin,
// an event a day out. Run twice (the second adds nothing), --rewrite, --backdate, then --reset. And the route the tool
// revokes its tokens with when it's done.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, notConfirmed, setRank, BASE, ORIGIN, PASSWORD, REPO } from './helpers.mjs'

const P = 'it-showcase'
const SERVER = 'Showcase Fixture'
const FIXTURE = path.join(REPO, 'apps/server/test/integration/fixtures/showcase/tiny')
const NAMES = ['Fixture Ada', 'Fixture Bo']
await cleanupLeftovers(P)

/**
 * Runs the tool from the checkout as the given admin; resolves with its exit code and what it printed. With `stopAt`,
 * it's sent SIGINT once its output says that.
 */
function tool(admin, ...args) {
  const stopAt = typeof args[0] === 'object' && args[0] ? args.shift().stopAt : null
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/scripts/showcase.ts', ...args, ...(admin ? ['--email', admin.email] : [])], {
      cwd: path.join(REPO, 'apps/server'),
      env: { ...process.env, SHOWCASE_PASSWORD: PASSWORD, SHOWCASE_API: BASE, SHOWCASE_ORIGIN: ORIGIN },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d; if (stopAt && out.includes(stopAt) && !child.stopped) { child.stopped = true; child.kill('SIGINT') } })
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
