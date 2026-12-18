// 0.9.20, languages: which language the API answers in. Every /api answer says it (Content-Language): the account's
// language once it has chosen one, else the best of what the request accepts among the languages the instance offers,
// else the instance's own. The pseudo-language (en-XA) is accepted on any instance, for the suites.
// Part two: the account's language saved (Account settings → Language), told to its other tabs, refused when the
// instance turned it off (Front page → Language, Edit the front page), and the instance's languages in its public info.
// Parts S1 and S2: the server's own words. Content-Language names the language an answer's words are in: a language
// whose words the server hasn't got yet answers in English (until the first translation lands, only the pseudo-language
// has them), so which language a request asked for is checked by the unit tests (test/unit/languages.test.mjs). Here:
// an error from each group of routes and a socket answer in the pseudo-language, an account's language over its
// browser's, a count, a validation message with a named value, an email and a notice in the reader's language, Vary.
// Puts the instance's languages back as they were.
import { unzipSync, strFromU8 } from 'fflate'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, emit, setRank, sleep, fixtureInvite, deleteInvite, takeOverEmail, restoreEmail, emailOn, waitForMail, clearResetLimits, BASE, ORIGIN, PASSWORD, T, checkAnswer } from './helpers.mjs'

const P = 'it-lang'
await cleanupLeftovers(P)
const [saved] = await query(`select language, languages from instance_settings where id = 1`)

const said = async (acceptLanguage, path = '/api/instance') => {
  const res = await fetch(BASE + path, { headers: { Origin: ORIGIN, ...(acceptLanguage !== null && { 'Accept-Language': acceptLanguage }) } })
  await res.arrayBuffer()
  return res.headers.get('content-language')
}
// The pseudo-language's mark: every phrase of it is ⟦…⟧
const pseudo = (s) => typeof s === 'string' && /^⟦[\s\S]*⟧$/.test(s)

// What the instance's own language is (English unless an Admin chose another): what's left when nothing else matches
const own = await said(null)
check('with no Accept-Language: the instance’s language', true, typeof own === 'string' && own.length >= 2)
check('a browser in English: English', 'en', await said('en-US,en;q=0.9'))
// (the server's words in these come with their translations: English until then, and the answer says so)
check('Spanish, Brazilian and Portugal’s Portuguese, French, Japanese: English until the server has their words', ['en', 'en', 'en', 'en', 'en'],
  [await said('es-MX,es;q=0.9,en;q=0.8'), await said('pt-BR'), await said('pt-PT,pt;q=0.9'), await said('fr-CA'), await said('de-DE,de;q=0.9,ja;q=0.8,en;q=0.7')])
check('only languages not offered: the instance’s', own, await said('de-DE,it;q=0.5'))
check('the pseudo-language, asked for first', 'en-XA', await said('en-XA'))
check('a malformed header: the instance’s', own, await said(';;;,q=1'))
check('an error answer says its language too', 'en-XA', await said('en-XA', '/api/servers/00000000-0000-0000-0000-000000000000'))
{
  const res = await fetch(BASE + '/api/instance', { headers: { Origin: ORIGIN, 'Accept-Language': 'en-XA' } })
  await res.arrayBuffer()
  check('every answer varies with Accept-Language', true, /(^|,\s*)Accept-Language(\s*,|$)/i.test(res.headers.get('vary') ?? ''))
}

const users = []
const sockets = []
try {
  await query(`update instance_settings set language = 'en', languages = '{en,es,pt-BR,fr,ja}' where id = 1`)
  const info = (await http(null, 'GET', '/api/instance')).json.instance
  check('the public info: the instance’s language, and every language offered, English first', ['en', ['en', 'es', 'pt-BR', 'fr', 'ja']], [info.language, info.languages])

  const A = await signUp(P, 'a', 'Ana'); users.push(A)
  const B = await signUp(P, 'b', 'Ben'); users.push(B)
  const update = (u, body) => http(u.cookie, 'POST', '/api/auth/update-user', body)
  const sessionLanguage = async (u) => (await http(u.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json.user.language
  const saidTo = async (u, acceptLanguage) => {
    const res = await fetch(`${BASE}/api/users/me`, { headers: { Origin: ORIGIN, Cookie: u.cookie, 'Accept-Language': acceptLanguage } })
    await res.arrayBuffer()
    return res.headers.get('content-language')
  }

  check('a new account has no language: it follows its browser', [null, 'en-XA'], [(await query(`select language from "user" where id = $1`, [A.id]))[0].language, await saidTo(A, 'en-XA')])
  const tab = await connect(A)
  sockets.push(tab)
  const told = []
  tab.on('language:mine', (m) => told.push(m))
  check('choosing French is saved', 200, (await update(A, { language: 'fr' })).status)
  check('…kept with the account, and in the session for every device', ['fr', 'fr'], [(await query(`select language from "user" where id = $1`, [A.id]))[0].language, await sessionLanguage(A)])
  await sleep(300)
  check('…its other tabs are told at once', [{ language: 'fr' }], told)
  check('…and the API answers it in French, whatever its browser accepts (in English until the server has French words)', 'en', await saidTo(A, 'en-XA'))
  check('Japanese and Brazilian Portuguese too, and back to following the browser', [200, 200, 200, 'ja'], [(await update(A, { language: 'pt-BR' })).status, (await update(A, { language: null })).status, (await update(A, { language: 'ja' })).status, await sessionLanguage(A)])
  check('a language Slandr hasn’t got is refused', [400, 400, 'ja'], [(await update(A, { language: 'de' })).status, (await update(A, { language: 'english' })).status, await sessionLanguage(A)])
  check('the pseudo-language is accepted (for the suites)', [200, 'en-XA'], [(await update(B, { language: 'en-XA' })).status, await saidTo(B, 'es')])

  // Sign-up checks what it stores as update-user does (the second read of part one: it stored any language, theme or motion)
  const signUpWith = async (tag, extra) => {
    const invite = await fixtureInvite()
    const email = `${P}-${tag}-${T}@test.local`
    const res = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: `Sign ${tag}`, inviteCode: invite.code, acceptAbout: true, ...extra }, await checkAnswer('sign-up'))
    await deleteInvite(invite.id)
    if (res.json?.user?.id) users.push({ id: res.json.user.id, email, cookie: res.setCookie.map((c) => c.split(';')[0]).join('; ') })
    return res
  }
  const junk = await Promise.all([signUpWith('junk-lang', { language: 'klingon' }), signUpWith('junk-theme', { theme: 'neon' }), signUpWith('junk-motion', { motion: 'wobbly' }), signUpWith('junk-bool', { linkPreviews: 'yes' })])
  check('a sign-up with a language, theme, motion or switch Slandr hasn’t got is refused, and no account is made', [[400, 400, 400, 400], 0],
    [junk.map((r) => r.status), (await query(`select count(*)::int as n from "user" where email like $1`, [`${P}-junk-%-${T}@test.local`]))[0].n])
  const good = await signUpWith('good', { language: 'es', motion: 'calm' })
  check('…one Slandr has is kept', [200, 'es', 'calm'], [good.status, ...Object.values((await query(`select language, motion from "user" where email = $1`, [`${P}-good-${T}@test.local`]))[0] ?? {})])

  // Your data download carries your language and how much moves
  const D = users[users.length - 1]
  await http(D.cookie, 'POST', '/api/users/me/export')
  let made = 'making'
  for (let i = 0; i < 60 && made === 'making'; i++) { await sleep(500); made = (await http(D.cookie, 'GET', '/api/users/me/export')).json?.export?.status }
  const zip = made === 'ready' ? await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: D.cookie, Origin: ORIGIN } }) : null
  const profile = zip ? JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['profile.json'])) : {}
  check('your data: your language and motion among your settings', ['ready', 'es', 'calm'], [made, profile.settings?.language, profile.settings?.motion])

  // Front page → Language: Edit the front page
  const put = (u, body) => http(u.cookie, 'PUT', '/api/instance/language', body)
  check('a User can’t change the instance’s languages', 403, (await put(B, { languages: ['en', 'es'] })).status)
  await setRank(A.id, 'admin')
  const off = await put(A, { languages: ['es', 'ja'] })
  check('an Admin turns French and Portuguese off: English stays on whatever the list says', [200, 'en', ['en', 'es', 'ja']], [off.status, off.json?.language, off.json?.languages])
  check('…the public info says so', ['en', 'es', 'ja'], (await http(null, 'GET', '/api/instance')).json.instance.languages)
  check('…French can’t be chosen now, English and the pseudo-language still can', [400, 'LANGUAGE_OFF', 200, 200], [(await update(B, { language: 'fr' })).status, (await update(B, { language: 'fr' })).json?.code, (await update(B, { language: 'en' })).status, (await update(B, { language: 'en-XA' })).status])
  await update(A, { language: 'ja' })
  await put(A, { languages: ['es'] })
  check('someone whose language was turned off gets their browser’s again', ['en-XA', 'en'], [await saidTo(A, 'en-XA'), await saidTo(A, 'fr-CA')])
  check('a browser asking for a language turned off gets the instance’s', 'en', await said('fr'))
  check('the front page’s language has to be one people can choose', [400, 200, 'es'], [(await put(A, { language: 'fr' })).status, (await put(A, { language: 'es' })).status, (await http(null, 'GET', '/api/instance')).json.instance.language])
  check('…and then it can’t be turned off', [400, ['en', 'es']], [(await put(A, { languages: [] })).status, (await http(null, 'GET', '/api/instance')).json.instance.languages])
  check('…it’s what a browser asking for nothing offered gets (English words until the server has Spanish ones)', 'en', await said('de'))
  check('a language Slandr hasn’t got isn’t a choice for the instance either', [400, 400], [(await put(A, { language: 'de' })).status, (await put(A, { languages: ['en', 'de'] })).status])
  const [entry] = await query(`select action, details from audit_log where actor_id = $1 and action = 'front.language' order by created_at desc limit 1`, [A.id])
  check('each change is in the audit log, with what it was', ['front.language', 'es', 'en'], [entry?.action, entry?.details?.language, entry?.details?.was])
  const entries = async () => (await query(`select count(*)::int as n from audit_log where actor_id = $1 and action = 'front.language'`, [A.id]))[0].n
  const before = await entries()
  check('a save that changes nothing writes no entry', [200, before], [(await put(A, { language: 'es', languages: ['es'] })).status, await entries()])
  check('all back on', [200, ['en', 'es', 'pt-BR', 'fr', 'ja']], [(await put(A, { language: 'en', languages: ['es', 'pt-BR', 'fr', 'ja'] })).status, (await http(null, 'GET', '/api/instance')).json.instance.languages])

  // ------------------------------------------------------------ S1 and S2: the server's own words
  // B's account is in the pseudo-language (above): whatever its browser asks for, the server answers in it
  await update(B, { language: 'en-XA' })
  const asB = async (method, path, body, acceptLanguage = 'en') => {
    const res = await fetch(BASE + path, { method, headers: { Origin: ORIGIN, Cookie: B.cookie, 'Accept-Language': acceptLanguage, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) })
    return { status: res.status, json: await res.json().catch(() => null), language: res.headers.get('content-language') }
  }
  // Signed out, by the browser's language; middleware's words
  const out = await fetch(BASE + '/api/users/me/account', { headers: { Origin: ORIGIN, 'Accept-Language': 'en-XA' } })
  const outJson = await out.json()
  check('signed out, a browser in the pseudo-language: the middleware’s refusal in it', [401, true, true], [out.status, pseudo(outJson.error), pseudo(outJson.message)])
  const outEn = await fetch(BASE + '/api/users/me/account', { headers: { Origin: ORIGIN, 'Accept-Language': 'en' } }).then((r) => r.json())
  check('…and in English for one in English, as before', ['Unauthorized', 'You must be logged in.'], [outEn.error, outEn.message])
  // Sign-in and the account (Better Auth's hooks), users, the instance: an account's language beats its browser's
  const avatar = await asB('POST', '/api/auth/update-user', { image: 'https://example.com/x.png' })
  check('Better Auth’s hook: an avatar by URL refused in the account’s language, though the browser asks for English', [400, true], [avatar.status, pseudo(avatar.json?.message)])
  const theme = await asB('PUT', '/api/users/me/theme', { slandrTheme: 99, name: 'Later', base: 'dark', tokens: {} })
  check('users: a theme from a newer format, its numbers named in the sentence', [400, true, true, true], [theme.status, pseudo(theme.json?.message), /99/.test(theme.json?.message ?? ''), theme.language === 'en-XA'])
  const instanceRefused = await asB('PUT', '/api/instance/language', { languages: ['en', 'es'] })
  check('the instance: a User refused, in the pseudo-language', [403, true], [instanceRefused.status, pseudo(instanceRefused.json?.error)])
  // Servers, channels and messages (S1b): a validation message with a named value, a count, a socket's answer
  const created = await asB('POST', '/api/servers', { name: 'Language test server' })
  const serverId = created.json?.server?.id
  const long = await asB('POST', '/api/servers', { name: 'x'.repeat(300) })
  const nameWords = long.json?.issues?.fieldErrors?.name?.[0] ?? long.json?.message
  check('servers: a name too long, its limit named in the pseudo-language', [400, true, true], [long.status, pseudo(nameWords), /\d/.test(nameWords ?? '')])
  // (one call takes at most 10 people here for a moment: put back after)
  const [{ call_channel_people: people }] = await query(`select call_channel_people from instance_settings where id = 1`)
  await query(`update instance_settings set call_channel_people = 10 where id = 1`)
  const voice = await asB('POST', `/api/servers/${serverId}/channels`, { name: 'too-many', type: 'voice', memberLimit: 50 }).finally(() => query(`update instance_settings set call_channel_people = $1 where id = 1`, [people]))
  check('channels: a count in a sentence (people in one call), in the pseudo-language', [400, true, true], [voice.status, pseudo(voice.json?.message), /10/.test(voice.json?.message ?? '')])
  const zodOwn = await asB('POST', `/api/servers/${serverId}/channels`, { name: 'v', type: 'voice', memberLimit: 99999 })
  check('…and zod’s own words for a schema with none, in it too, the number named', [400, true, true], [zodOwn.status, pseudo(zodOwn.json?.issues?.fieldErrors?.memberLimit?.[0]), /99/.test(zodOwn.json?.issues?.fieldErrors?.memberLimit?.[0] ?? '')])
  const tabB = await connect(B)
  sockets.push(tabB)
  const ack = await emit(tabB, 'message:send', { nonce: 'n', channelId: 'not-a-channel', content: '' })
  check('the socket: its answer in the account’s language', [false, true], [ack?.success, pseudo(ack?.error)])
  // A notice in the reader's language: an instance Admin locks a setting of B's server
  const lockIt = await http(A.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'name', value: { name: 'Language test server' }, reason: 'Kept as it is' })
  await sleep(300)
  const [notice] = await query(`select text from user_notices where user_id = $1 and kind = 'settings-locked' order by created_at desc limit 1`, [B.id])
  check('a notice is written in its reader’s language: the lock, told to the server’s Master', [200, true, true], [lockIt.status, pseudo(notice?.text), /Language test server/.test(notice?.text ?? '')])
  await http(A.cookie, 'DELETE', `/api/instance/locks/name?serverId=${serverId}`)
  // An email in the recipient's language: a reset link asked for in English, for an account in the pseudo-language
  const mail = await takeOverEmail()
  try {
    await emailOn(`no-reply-${T}@test.local`)
    await clearResetLimits()
    const before = (await waitForMail(B.email, 0, 0)).length
    await http(null, 'POST', '/api/auth/request-password-reset', { email: B.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
    const box = await waitForMail(B.email, before + 1, 8000)
    const reset = box.find((m) => pseudo(m.subject))
    check('an email is written in its recipient’s language, whoever asked: the reset link', [true, true], [!!reset, /lang="en-XA"/.test(reset?.html ?? '')])
  } finally {
    await restoreEmail(mail)
  }
  if (serverId) await http(B.cookie, 'DELETE', `/api/servers/${serverId}`, { confirmName: 'Language test server' })
} finally {
  for (const s of sockets) s.disconnect()
  await query(`update instance_settings set language = $1, languages = $2 where id = 1`, [saved.language, saved.languages])
  for (const u of users) await deleteAccount(u)
}

await finish()
