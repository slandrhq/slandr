// Requests no page of the app makes, by hand (1.0.1): a NUL in a body, a query string, a path or a message sent over the
// live connection, and an id that isn't one. Each was a 500 and an entry in Recent errors; now a 400 (a NUL in a body or
// query), a 404 (in a path, or an id that can't be one) or "Invalid message data", and nothing is written down. What
// looks near it still goes through: text in every script, tabs and line breaks, an escaped \u0000 as words, files, a
// webhook's post. And clearing a lock for a malformed server id, which cleared every server's, changes nothing.
// Then an error that does happen, with long words made to be slow to clean (HEALTH_TEST_ENDPOINTS' test-error): nobody
// else waits while it's logged, and Recent errors says which file and line, with nothing of what the query was given.
import { createRequire } from 'node:module'
import { readFileSync } from 'fs'
import { check, finish, http, signUp, signIn, joinByInvite, deleteAccount, cleanupLeftovers, connect, emit, sleep, query, BASE, ORIGIN, REPO } from './helpers.mjs'

const { zipSync } = createRequire(`${REPO}/apps/server/package.json`)('fflate')

const P = 'it-odd'
const NUL = '\u0000'
const U = '00000000-0000-4000-8000-000000000000'
await cleanupLeftovers(P)
const C = await signIn('creator@test.local')
const O = await signUp(P, 'owner', 'Odd Owner')
const M = await signUp(P, 'member', 'Odd Member')
const sockets = []
/** Recent errors' lines, each as many times as it was said: the ones that name any of `words` */
const errorsAbout = async (...words) => {
  const lines = (await http(C.cookie, 'GET', '/api/instance/host/errors?service=server')).json?.lines ?? []
  return lines.filter((l) => words.some((w) => l.text.includes(w))).reduce((n, l) => n + l.count, 0)
}
const ODD = ['invalid byte sequence', 'invalid input syntax', 'unsupported Unicode escape', 'Failed to save message', 'null character']
try {
  const { server, defaultChannelId } = (await http(O.cookie, 'POST', '/api/servers', { name: 'Odd Requests' })).json
  const base = `/api/servers/${server.id}`
  await joinByInvite(O, server.id, M)
  const pages = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'handbook', type: 'pages' })).json.channel
  const page = (await http(O.cookie, 'POST', `/api/channels/${pages.id}/pages`, { title: 'Page one', content: 'as it was' })).json.page
  const hook = (await http(O.cookie, 'POST', `${base}/channels/${defaultChannelId}/webhooks`, { name: 'Odd hook' })).json.webhook
  const hookPath = new URL(hook.url).pathname
  const status = async (cookie, method, path, body, headers) => (await http(cookie, method, path, body, headers)).status
  const before = await errorsAbout(...ODD)

  // ------------------------------------------------------------------ a NUL
  const bodies = {
    'a server’s name': await status(O.cookie, 'PATCH', base, { name: `a${NUL}b` }),
    'a new server’s name': await status(O.cookie, 'POST', '/api/servers', { name: `a${NUL}b` }),
    'a page’s words': await status(O.cookie, 'PUT', `/api/channels/${pages.id}/pages/${page.id}`, { title: 'Page one', content: `${'a'.repeat(90_000)}${NUL}`, baseVersion: 1 }),
    'your own name': await status(M.cookie, 'POST', '/api/auth/update-user', { name: `a${NUL}b` }),
    'deep in lists': await status(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [], deep: [[{ deeper: [{ words: `x${NUL}` }] }]] }),
    'a key’s name': await status(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [], [`k${NUL}`]: 1 }),
    'a lock’s reason': await status(C.cookie, 'PUT', '/api/instance/locks', { serverId: server.id, key: 'slowMode', value: { seconds: 5 }, reason: `be${NUL}cause` }),
    'a webhook’s post': await status(null, 'POST', hookPath, { content: `a${NUL}b` }),
    'a sign-in, signed out': await status(null, 'POST', '/api/auth/sign-in/email', { email: `a${NUL}@test.local`, password: 'password1234' }),
  }
  check('a NUL in a body, nested or in a key’s name, or signed out: 400 each', Object.fromEntries(Object.keys(bodies).map((k) => [k, 400])), bodies)
  const same = (await http(O.cookie, 'GET', `/api/channels/${pages.id}/pages/${page.id}`)).json.page
  check('…and nothing changed: the server’s name, the page', ['Odd Requests', 'as it was', 1], [(await query('select name from servers where id = $1', [server.id]))[0].name, same.content, same.version])
  const queries = {
    'searching members': await status(M.cookie, 'GET', `${base}/members?q=a%00b`),
    'a name given twice': await status(M.cookie, 'GET', `${base}/members?q=a&q=b%00`),
    'searching messages': await status(M.cookie, 'GET', `${base}/search?q=hello&authorId=a%00b`),
    'searching people': await status(M.cookie, 'GET', '/api/friends/people?q=a%00b'),
    'the audit log': await status(C.cookie, 'GET', '/api/instance/audit?q=a%00b'),
    'a reset link’s token': await status(null, 'GET', '/api/password-resets/token?token=a%00b'),
  }
  check('a NUL in a query string: 400 each', Object.fromEntries(Object.keys(queries).map((k) => [k, 400])), queries)
  const cursor = (c) => Buffer.from(JSON.stringify(c)).toString('base64url')
  check('…and in a members’ page mark made by hand, or a number in it past what the database counts to: 400', [400, 400, 400],
    [await status(M.cookie, 'GET', `${base}/members?after=${cursor([0, 0, `a${NUL}`, 'x'])}`), await status(M.cookie, 'GET', `${base}/members?after=${cursor([1e12, 0, 'a', 'x'])}`), await status(M.cookie, 'GET', `${base}/members?after=${cursor([0, 0.5, 'a', 'x'])}`)])
  const paths = {
    'an account': await status(M.cookie, 'GET', '/api/users/a%00b'),
    'a member': await status(O.cookie, 'DELETE', `${base}/members/a%00b`),
    'a reset request': await status(C.cookie, 'DELETE', '/api/instance/reset-requests/a%00b'),
    'a friend link, signed in': await status(M.cookie, 'GET', '/api/friends/links/a%00b'),
  }
  check('a NUL in a path: 404 each', Object.fromEntries(Object.keys(paths).map((k) => [k, 404])), paths)

  // A form with a file, which the request's own check never sees: its text, the file's name, a theme's own words
  const upload = async (to, blob, name, fields = {}) => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.append(k, v)
    form.append('file', new Blob([blob]), name)
    const r = await fetch(`${BASE}${base}/${to}`, { method: 'POST', body: form, headers: { Cookie: O.cookie, Origin: ORIGIN } })
    return [r.status, await r.json().catch(() => null)]
  }
  const wav = Buffer.alloc(8044, 128)
  wav.write('RIFF', 0); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40)
  const themeFile = JSON.parse(readFileSync(new URL('fixtures/themes/arcade.slandr-theme.json', import.meta.url), 'utf8'))
  const theme = (change) => Buffer.from(JSON.stringify({ ...themeFile, fonts: undefined, display: undefined, ...change }))
  check('a NUL in a form: a sound’s name, its file’s name, a theme’s own name: 400 each', [400, 400, 400], [
    (await upload('sounds', wav, 'a.wav', { name: `a${NUL}b` }))[0], (await upload('sounds', wav, `a${NUL}b.wav`))[0], (await upload('themes', theme({ name: `a${NUL}b` }), 'a.json'))[0]])
  const kept = await upload('themes', theme({}), `a${NUL}b.json`)
  check('…a theme’s file name is kept without it, and the same sound without one goes in', [201, 'ab.json', 201], [kept[0], kept[1]?.uploads?.[0]?.fileName ?? kept[1], (await upload('sounds', wav, 'a.wav', { name: 'ab' }))[0]])
  const gif = readFileSync(new URL('fixtures/bounce.gif', import.meta.url))
  const named = await upload('gifs', gif, `a${NUL}b.gif`, { name: `a${NUL}b` })
  check('…a server’s GIF with one in its name: 400, and the same without one goes in', [400, 201], [named[0], (await upload('gifs', gif, 'a.gif', { name: 'ab' }))[0]])
  // (a zip's: its files' names and its own are kept without it)
  const zips = [await upload('gifs/zip', zipSync({ [`c${NUL}d.gif`]: gif }), `z${NUL}ip.zip`), await upload('sounds/zip', zipSync({ [`e${NUL}f.wav`]: wav }), 'zip.zip')]
  const inZips = [...await query('select alt as name from server_gifs where server_id = $1', [server.id]), ...await query('select name from server_sounds where server_id = $1', [server.id])].map((r) => r.name).sort()
  check('…and a zip of GIFs or sounds with one in a file’s name and in its own: what’s in it goes in, named without it', [[200, 1], [200, 1], ['ab', 'ab', 'cd', 'ef'], 'zip.zip'],
    [...zips.map(([s, j]) => [s, j?.added]), inZips, (await query(`select details->>'file' as file from audit_log where server_id = $1 and action = 'gif.add-zip'`, [server.id]))[0]?.file])

  // ------------------------------------------------------------------ over the live connection
  const s = await connect(O)
  sockets.push(s)
  await emit(s, 'channel:join', { channelId: defaultChannelId })
  const send = (more) => emit(s, 'message:send', { nonce: crypto.randomUUID(), channelId: defaultChannelId, ...more })
  const said = [await send({ content: `a${NUL}b` }), await send({ content: '', poll: { question: 'Which?', answers: [{ text: 'this' }, { text: `that${NUL}` }], multiple: false, hours: 24 } })]
  check('a message, and a poll’s answer, with a NUL: refused as it’s read', [[false, 'Invalid message data'], [false, 'Invalid message data']], said.map((r) => [r.success, r.error]))

  // ------------------------------------------------------------------ ids that aren't
  const ids = {}
  for (const id of ['x', '1', 'a%27b', `${U}0`]) {
    ids[id] = [
      await status(O.cookie, 'POST', `${base}/held/${id}/post`), await status(O.cookie, 'POST', `${base}/held/${id}/refuse`), await status(M.cookie, 'DELETE', `/api/held/${id}`),
      await status(O.cookie, 'GET', `/api/polls/${id}`), await status(O.cookie, 'PUT', `/api/polls/${id}/votes`, { answerIds: [U] }),
      await status(O.cookie, 'PATCH', `${base}/emoji/${id}`, { name: 'odd' }), await status(O.cookie, 'DELETE', `${base}/emoji/${id}`),
      await status(O.cookie, 'PUT', `${base}/channels/${defaultChannelId}/permissions/role/${id}`, { allow: 0, deny: 0 }), await status(O.cookie, 'DELETE', `${base}/channels/${defaultChannelId}/access/role/${id}`),
      await status(O.cookie, 'GET', `/api/channels/${pages.id}/pages/${id}`), await status(O.cookie, 'PUT', `/api/channels/${pages.id}/pages/${id}`, { title: 'x', content: 'x', baseVersion: 1 }),
      await status(O.cookie, 'GET', `/api/channels/${pages.id}/pages/${id}/versions`),
    ]
  }
  check('held messages’, polls’, emoji’s, a role’s and pages’ ids that can’t be one: 404 each', Object.fromEntries(Object.keys(ids).map((k) => [k, Array(12).fill(404)])), ids)

  // ------------------------------------------------------------------ what's near it goes through
  const TEXT = 'Ünïcode العربية 日本語 हिन्दी 👩‍👩‍👧‍👦 🇺🇸 \t tab\nline \\u0000 \\0 %00 \u200B\u2028 \uD83D'
  const renamed = await http(O.cookie, 'PATCH', base, { name: 'Ödd 日本語 👍' })
  const saved = await http(O.cookie, 'PUT', `/api/channels/${pages.id}/pages/${page.id}`, { title: 'Page one', content: `${TEXT}${'字'.repeat(50_000)}`, baseVersion: 1 })
  const message = await send({ content: TEXT })
  const posted = await http(null, 'POST', hookPath, { content: TEXT })
  const form = new FormData()
  form.append('file', new Blob([Buffer.from([0, 1, 2, 0, 0, 255])], { type: 'application/x-odd' }), 'odd.bin')
  const file = await fetch(`${BASE}/api/attachments?channelId=${defaultChannelId}`, { method: 'POST', body: form, headers: { Cookie: O.cookie, Origin: ORIGIN } })
  check('every script, emoji, tabs, line breaks and the words \\u0000 and %00 go through: a name, a page of 50,000, a message, a webhook’s post, and a file full of NULs',
    [200, 'Ödd 日本語 👍', 200, true, true, 201, 201], [renamed.status, renamed.json?.server?.name ?? (await query('select name from servers where id = $1', [server.id]))[0].name, saved.status, saved.json?.page?.content?.startsWith('Ünïcode'), message.success, posted.status, file.status])
  check('…and the same routes with a real id that’s gone or a person’s: as before', [404, 404, 200], [
    await status(O.cookie, 'GET', `/api/polls/${U}`), await status(O.cookie, 'GET', `/api/channels/${pages.id}/pages/${U}`),
    await status(O.cookie, 'PUT', `${base}/channels/${defaultChannelId}/permissions/user/${M.id}`, { allow: 0, deny: 0 }),
  ])
  await sleep(300)
  check('none of it is in Recent errors', before, await errorsAbout(...ODD))

  // ------------------------------------------------------------------ clearing a lock
  const locks = async () => (await query(`select server_id, key from setting_locks where key = 'slowMode' and (server_id is null or server_id = $1) order by server_id nulls first`, [server.id])).map((r) => r.server_id)
  const had = (await locks()).includes(null) // (an instance whose Admin set it keeps it)
  if (!had) await http(C.cookie, 'PUT', '/api/instance/locks', { serverId: null, key: 'slowMode', value: { seconds: 5 } })
  await http(C.cookie, 'PUT', '/api/instance/locks', { serverId: server.id, key: 'slowMode', value: { seconds: 30 } })
  const wrong = []
  for (const id of [server.id.slice(0, -1), 'x', '', `${server.id}&serverId=${server.id}`, 'null']) wrong.push(await status(C.cookie, 'DELETE', `/api/instance/locks/slowMode?serverId=${id}`))
  check('clearing a lock for a server id that isn’t one: 404, both locks still there', [[404, 404, 404, 404, 404], [null, server.id]], [wrong, await locks()])
  const own = await status(C.cookie, 'DELETE', `/api/instance/locks/slowMode?serverId=${server.id}`)
  check('…the server’s own cleared by its id, the instance’s left', [200, [null]], [own, await locks()])
  if (!had) check('…and the instance’s cleared with no server named', [200, []], [await status(C.cookie, 'DELETE', '/api/instance/locks/slowMode'), await locks()])

  // ------------------------------------------------------------------ an error with long words, logged
  const failing = (words) => http(C.cookie, 'GET', `/api/instance/host/test-error?query=1&email=planted-words&token=${words}`)
  if ((await failing('short')).status === 404) console.log('  SKIP  an error with long words: HEALTH_TEST_ENDPOINTS is off on this server')
  else {
    // (a request's address may be 16 KB: about the most of it. '/src/' took 1.0.0 the cube of its length: minutes)
    const KINDS = { letters: 'a'.repeat(12_000), 'a path’s pieces': '/src/'.repeat(1_200), 'a frame': `%0A%20%20%20%20at%20${'a'.repeat(11_000)}`, 'blank lines': '%0A'.repeat(4_000), spaces: '%20'.repeat(4_000), 'almost emails': 'a@'.repeat(6_000) }
    const waits = {}
    for (const [kind, words] of Object.entries(KINDS)) {
      let most = 0, going = true
      const others = (async () => { while (going) { const t = performance.now(); await fetch(`${BASE}/api/instance`); most = Math.max(most, performance.now() - t); await sleep(5) } })()
      await sleep(50)
      const r = await failing(words)
      await sleep(100)
      going = false
      await others
      waits[kind] = [r.status, most < 400]
      console.log(`  (${kind}: ${words.length} characters, another request waited ${Math.round(most)} ms at most)`)
    }
    check('a failed query with long words is a 500, and no other request waits for its logging', Object.fromEntries(Object.keys(KINDS).map((k) => [k, [500, true]])), waits)
    await sleep(300)
    const lines = (await http(C.cookie, 'GET', '/api/instance/host/errors?service=server')).json.lines.filter((l) => l.text.includes('insert into verification'))
    const last = lines.at(-1)?.text ?? ''
    check('Recent errors says what failed, what it answered, and the file and line; nothing of what the query was given', [true, true, true, false],
      [last.includes('params: ‹values›'), /caused by: duplicate key value .*\(23505\)/.test(last), / at (?:src|dist)\/\S+:\d+ · GET \/api\/instance\/host\/test-error$/.test(last), lines.some((l) => /planted-words|aaaaaa|\/src\/\/src|short/.test(l.text))])
  }
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const sv of await query(`select id from servers where owner_id = $1`, [O.id])) await http(O.cookie, 'DELETE', `/api/servers/${sv.id}`)
  await deleteAccount(O)
  await deleteAccount(M)
}
await finish()
