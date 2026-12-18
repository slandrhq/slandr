// 1.0.0 (0103-legal-code S3): the record of the exact text. Every save of the front page (the rules and terms people
// accept) and of the privacy notice (shown, never accepted) adds a row nobody updates or deletes; the settings point at
// the current one. A sign-up sends the revisions its page showed, and one saved since is refused (ABOUT_CHANGED,
// PRIVACY_CHANGED) by email, by invite and through a provider; an older app sending none is recorded against the
// current ones. Accepting later names {version, revision}, so a quiet save made while someone reads is refused, never
// accepted unseen. The Admins see each account's line and History's count; the data download carries the texts.
// Saving a sign-in provider restarts the server, so this needs one that comes back by itself (a loop, or Docker).
// Puts the instance's front page, privacy notice and registration back when done, and removes the rows it added.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import {
  check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, jar, query, connect, emit, setRank, fixtureInvite, deleteInvite,
  sleep, startMockOidc, checkAnswer, PASSWORD, T, BASE, ORIGIN, REPO,
} from './helpers.mjs'

const { unzipSync, strFromU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')

const P = 'it-terms'
await cleanupLeftovers(P)
const users = []
const sockets = []
const [saved] = await query(`select about, about_version, about_updated_at, about_news_at, about_news_by, about_change_note, about_revision,
  privacy, privacy_updated_at, privacy_revision, open_registration from instance_settings where id = 1`)
const [{ max: firstRow }] = await query(`select coalesce(max(id), 0)::int max from instance_document_revisions`)
let role = null, provider = null, admin = null

const info = async () => (await http(null, 'GET', '/api/instance')).json.instance
const rowOf = async (id) => (await query(`select id, document, version, body, saved_by, accept_again, change_note, before_record from instance_document_revisions where id = $1`, [id]))[0]
const settings = async () => (await query(`select about_version v, about_revision a, privacy_revision p from instance_settings where id = 1`))[0]
const record = async (id) => (await query(`select about_accepted_version v, about_accepted_at t, about_accepted_revision r, privacy_revision_at_sign_up p from "user" where id = $1`, [id]))[0]
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })
let n = 0
const email = (tag) => `${P}-${tag}-${++n}-${T}@test.local`
// An email sign-up, as a page or an older app sends it
async function emailSignUp(body) {
  const res = await http(null, 'POST', '/api/auth/sign-up/email', { password: PASSWORD, name: `Terms ${n}`, ...body }, await checkAnswer('sign-up'))
  if (res.json?.user?.id) users.push({ id: res.json.user.id, email: body.email, cookie: res.setCookie.map((c) => c.split(';')[0]).join('; ') })
  return res
}

// The sign-in provider (the suites' own), through as a browser goes
async function through(j, who, body) {
  provider.mock.who = who
  const start = j.take(await http(j.header, 'POST', '/api/auth/sign-in/social', {
    provider: 'mockid', callbackURL: `${ORIGIN}/`, errorCallbackURL: `${ORIGIN}/sign-in/provider`, requestSignUp: true, ...body,
  }))
  if (start.status !== 200) return { status: start.status, json: start.json }
  const page = await fetch(start.json.url, { redirect: 'manual' })
  const back = await fetch(page.headers.get('location'), { redirect: 'manual', headers: { Cookie: j.header } })
  j.take({ setCookie: back.headers.getSetCookie() })
  const location = back.headers.get('location') ?? ''
  return { status: back.status, location, error: location ? new URL(location).searchParams.get('error') : null }
}
async function restarted(want) {
  const until = Date.now() + 90_000
  await sleep(1500)
  while (Date.now() < until) {
    try {
      const res = await fetch(`${BASE}/api/instance`)
      if (res.ok && (await res.json()).instance.signInProviders.some((p) => p.id === 'mockid') === want) return true
    } catch { /* restarting */ }
    await sleep(500)
  }
  return false
}

try {
  await query(`update instance_settings set about = '', about_version = 0, about_revision = null, privacy = '', privacy_revision = null, open_registration = false where id = 1`)
  const A = await signUp(P, 'admin', 'Ada Admin'), U = await signUp(P, 'user', 'Uma User', { host: false }), E = await signUp(P, 'editor', 'Eli Editor', { host: false })
  const M = await signUp(P, 'mod', 'Mo Moderator', { host: false })
  users.push(A, U, E, M)
  admin = A
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ nothing written: as before
  let i = await info()
  check('nothing written: the public info says so, with no revisions', [false, null, { written: false, revision: null, updatedAt: null }], [i.about.written, i.about.revision, i.privacy])
  check('the privacy notice is read signed out, empty', [200, '', null], await http(null, 'GET', '/api/instance/privacy').then((r) => [r.status, r.json.privacy.body, r.json.privacy.revision]))
  {
    await query(`update instance_settings set open_registration = true where id = 1`)
    const r = await emailSignUp({ email: email('plain') })
    check('with nothing written, a sign-up is as before: no box, no revisions recorded', [200, null, null], [r.status, ...(r.json?.user ? Object.values(await record(r.json.user.id)).slice(2) : ['no user'])])
    const none = await emailSignUp({ email: email('nonep0'), privacyRevision: 0 })
    check('…and a page that showed no privacy notice says so (0): made, with none recorded', [200, null], [none.status, none.json?.user ? (await record(none.json.user.id)).p : 'no user'])
    await query(`update instance_settings set open_registration = false where id = 1`)
  }

  // ------------------------------------------------------------ the record of each save
  const body1 = '## Rules\n\n1. Be kind.'
  const first = await http(A.cookie, 'PUT', '/api/instance/about', { body: body1 })
  const R1 = (await settings()).a
  check('saving the front page adds a row with the whole text, its version and who saved it', [200, 'front', 0, body1, A.id, false, false],
    [first.status, ...Object.values(await rowOf(R1)).slice(1, 5), (await rowOf(R1)).accept_again, (await rowOf(R1)).before_record])
  check('…and the page and the public info name it', [R1, R1, true], [first.json.about.revision, (await info()).about.revision, R1 > firstRow])
  check('…and the editor holds what they saved', [0, R1], await record(A.id).then((r) => [r.v, r.r]))
  const body2 = body1 + '\n2. Quietly fixed a typo.'
  await http(A.cookie, 'PUT', '/api/instance/about', { body: body2 })
  const R2 = (await settings()).a
  check('a quiet save adds another row, the version unchanged', [true, 0, body2, R1], [R2 > R1, (await rowOf(R2)).version, (await rowOf(R2)).body, (await rowOf(R1)).id])
  check('…and the earlier text is kept as it was', body1, (await rowOf(R1)).body)

  const notice1 = '# Privacy\n\nWe keep your email address to sign you in.'
  check('a User cannot write the privacy notice', 403, (await http(U.cookie, 'PUT', '/api/instance/privacy', { body: notice1 })).status)
  check('signed out cannot write it', 401, (await http(null, 'PUT', '/api/instance/privacy', { body: notice1 })).status)
  check('too long is refused', 400, (await http(A.cookie, 'PUT', '/api/instance/privacy', { body: 'x'.repeat(60_001) })).status)
  const wrote = await http(A.cookie, 'PUT', '/api/instance/privacy', { body: notice1 })
  const P1 = (await settings()).p
  check('an Admin writes the privacy notice: a row of its own, version 0', [200, 'privacy', 0, notice1, P1], [wrote.status, (await rowOf(P1)).document, (await rowOf(P1)).version, (await rowOf(P1)).body, wrote.json.privacy.revision])
  i = await info()
  check('the public info has it written, with its revision', [true, P1], [i.privacy.written, i.privacy.revision])
  check('signed out, /api/instance/privacy serves it', [200, notice1], await http(null, 'GET', '/api/instance/privacy').then((r) => [r.status, r.json.privacy.body]))
  check('saving it asks nobody to accept anything: the version stays', 0, (await settings()).v)
  check('in the audit log', 1, (await query(`select 1 from audit_log where actor_id = $1 and action = 'privacy.update'`, [A.id])).length)

  ;[role] = await query(`insert into instance_roles (name, permissions, position) values ($1, 65536, 5) returning id`, [`${P} editors ${T}`])
  await query(`update "user" set instance_role_id = $1 where id = $2`, [role.id, E.id])
  check('a custom role with Edit the front page writes the privacy notice', 200, (await http(E.cookie, 'PUT', '/api/instance/privacy', { body: notice1 + '\n\nEdited.' })).status)
  const P2 = (await settings()).p

  // A text changed by hand (in SQL), not by a save, has no row naming it: the pointer is emptied (migration 0170's
  // trigger), so nobody is recorded against a row whose text isn't the one in force
  {
    await query(`update instance_settings set about = about || $1 where id = 1`, ['\n\n(edited by hand)'])
    check('a front page changed by hand: no revision named, still written', [null, true, null], [(await settings()).a, (await info()).about.written, (await info()).about.revision])
    const invite = await fixtureInvite()
    const hand = await emailSignUp({ email: email('hand'), inviteCode: invite.code, acceptAbout: true })
    await deleteInvite(invite.id)
    check('…a sign-up then holds the version, with no revision recorded (not a row whose text differs)', [200, 0, null, true],
      [hand.status, ...(hand.json?.user ? await record(hand.json.user.id).then((r) => [r.v, r.r, r.t instanceof Date]) : ['no user'])])
    await http(A.cookie, 'PUT', '/api/instance/about', { body: body2 })
    check('…and the next save names its row again', true, (await settings()).a > R2)
  }

  // ------------------------------------------------------------ accepting later: the attack is a quiet save while reading
  {
    // U loads the page (its version and revision), an editor quietly saves meanwhile, U accepts what they read
    await query(`update "user" set about_accepted_version = null, about_accepted_at = null, about_accepted_revision = null where id = $1`, [U.id])
    const read = (await http(U.cookie, 'GET', '/api/instance/about')).json.about
    await http(E.cookie, 'PUT', '/api/instance/about', { body: body2 + '\n3. Changed while you read.' })
    const R3 = (await settings()).a
    const late = await http(U.cookie, 'POST', '/api/instance/about/accept', { version: read.version, revision: read.revision })
    check('a quiet save between reading and accepting: the accept is refused (409), nothing accepted unseen', [409, null, null], [late.status, ...(await record(U.id).then((r) => [r.v, r.r]))])
    const fresh = (await http(U.cookie, 'GET', '/api/instance/about')).json.about
    const ok = await http(U.cookie, 'POST', '/api/instance/about/accept', { version: fresh.version, revision: fresh.revision })
    check('…reading it again and accepting works, and records the revision read', [200, 0, R3, true], [ok.status, ...(await record(U.id).then((r) => [r.v, r.r, r.t instanceof Date]))])
    const firstTime = (await record(U.id)).t.getTime()
    await http(E.cookie, 'PUT', '/api/instance/about', { body: body2 + '\n3. Changed while you read, twice.' })
    const R4 = (await settings()).a
    const again = await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 0, revision: R4 })
    check('accepting a later revision of the same version moves the revision, not the time', [200, R4, firstTime], [again.status, ...(await record(U.id).then((r) => [r.r, r.t.getTime()]))])
    const older = await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 0 })
    check('an older app (no revision) is checked by the version only, and recorded against the current text', [200, R4], [older.status, (await record(U.id)).r])
    check('a revision that was never the front page’s is refused', 409, (await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 0, revision: P2 })).status)
    check('a version or revision past what the database holds is a bad request, not an error', [400, 400],
      [(await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 1e15 })).status, (await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 0, revision: 1e15 })).status])
  }

  // ------------------------------------------------------------ signing up: every path sends what it showed
  let cur = await settings()
  await query(`update instance_settings set open_registration = true where id = 1`)
  {
    const stale = await emailSignUp({ email: email('stale'), acceptAbout: true, aboutRevision: R1, privacyRevision: cur.p })
    check('email, open registration: a front page saved since the page showed it is refused ABOUT_CHANGED (409)', [409, 'ABOUT_CHANGED', true, 0],
      [stale.status, stale.json?.code, /The rules changed while you were reading/.test(stale.json?.message ?? ''), (await query(`select 1 from "user" where email = $1`, [`${P}-stale-${n}-${T}@test.local`])).length])
    const staleNotice = await emailSignUp({ email: email('stalep'), acceptAbout: true, aboutRevision: cur.a, privacyRevision: P1 })
    check('…a privacy notice saved since is refused PRIVACY_CHANGED (409)', [409, 'PRIVACY_CHANGED'], [staleNotice.status, staleNotice.json?.code])
    // A page that showed no notice (0), and one written since (fix round 1, N1): refused as a changed one is
    const unseen = await emailSignUp({ email: email('unseenp'), acceptAbout: true, aboutRevision: cur.a, privacyRevision: 0 })
    check('…a privacy notice first written while the page showed none is refused PRIVACY_CHANGED (409), nothing made', [409, 'PRIVACY_CHANGED', 0],
      [unseen.status, unseen.json?.code, (await query(`select count(*)::int n from "user" where email = $1`, [email('unseenp')]))[0].n])
    const okay = await emailSignUp({ email: email('ok'), acceptAbout: true, aboutRevision: cur.a, privacyRevision: cur.p })
    check('…the current ones: made, recording the revision accepted and the notice in force', [200, 0, cur.a, cur.p, true],
      [okay.status, ...(okay.json?.user ? await record(okay.json.user.id).then((r) => [r.v, r.r, r.p, r.t instanceof Date]) : ['no user'])])
    const session = (await http(users.at(-1).cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json
    check('…none of it in the session', [true, false, false], [!!session?.user, 'aboutAcceptedRevision' in (session?.user ?? {}), 'privacyRevisionAtSignUp' in (session?.user ?? {})])
    const old = await emailSignUp({ email: email('old'), acceptAbout: true })
    check('an older app’s copy (acceptAbout, no revisions): made, recorded against the current ones', [200, cur.a, cur.p],
      [old.status, ...(old.json?.user ? await record(old.json.user.id).then((r) => [r.r, r.p]) : ['no user'])])
    const unticked = await emailSignUp({ email: email('unticked'), aboutRevision: cur.a, privacyRevision: cur.p })
    check('without the box, still ABOUT_NOT_ACCEPTED, word for word', [403, 'ABOUT_NOT_ACCEPTED', true],
      [unticked.status, unticked.json?.code, /Accept the rules and terms on .*’s front page to create your account\./.test(unticked.json?.message ?? '')])
    const forged = await emailSignUp({ email: email('forged'), acceptAbout: true, aboutRevision: 2_000_000_000 })
    check('a made-up revision is refused, not recorded', [409, 'ABOUT_CHANGED'], [forged.status, forged.json?.code])
    const bad = await emailSignUp({ email: email('bad'), acceptAbout: true, aboutRevision: 'one' })
    const huge = await emailSignUp({ email: email('huge'), acceptAbout: true, aboutRevision: 1e15 })
    check('a revision that isn’t a number, or past what the database holds, is refused as a bad request', [400, 400], [bad.status, huge.status])
  }
  await query(`update instance_settings set open_registration = false where id = 1`)
  {
    const invite = await fixtureInvite()
    const stale = await emailSignUp({ email: email('inv'), inviteCode: invite.code, acceptAbout: true, aboutRevision: R1, privacyRevision: cur.p })
    check('email with an invite: ABOUT_CHANGED, and the invite isn’t used', [409, 'ABOUT_CHANGED', 0], [stale.status, stale.json?.code, (await query(`select use_count from invites where id = $1`, [invite.id]))[0].use_count])
    const ok = await emailSignUp({ email: email('inv'), inviteCode: invite.code, acceptAbout: true, aboutRevision: cur.a, privacyRevision: cur.p })
    check('…with the current ones, made and recorded', [200, cur.a, cur.p, 1],
      [ok.status, ...(ok.json?.user ? await record(ok.json.user.id).then((r) => [r.r, r.p]) : ['no user', null]), (await query(`select use_count from invites where id = $1`, [invite.id]))[0].use_count])
    await deleteInvite(invite.id)
  }

  // ------------------------------------------------------------ through a provider: "New here?" and an invite
  provider = await startMockOidc(Number(process.env.MOCK_OIDC_PORT) || 4455)
  await query(`delete from account where provider_id = 'mockid'`)
  if ((await query(`select 1 from sign_in_providers where id = 'mockid'`)).length) {
    await http(A.cookie, 'DELETE', '/api/instance/sign-in/mockid')
    await restarted(false)
    A.cookie = (await signIn(A.email)).cookie
  }
  const added = await http(A.cookie, 'POST', '/api/instance/sign-in', { kind: 'oidc', name: 'Mockid', issuer: provider.issuer, clientId: 'slandr', clientSecret: 's3cret' })
  check('the suites’ provider is added (the server restarts)', [202, true], [added.status, await restarted(true)])
  A.cookie = (await signIn(A.email)).cookie
  U.cookie = (await signIn(U.email)).cookie
  E.cookie = (await signIn(E.email)).cookie
  M.cookie = (await signIn(M.email)).cookie
  const who = (tag) => ({ sub: `${P}-${tag}-${T}`, email: `${P}-${tag}-${T}@test.local`, email_verified: true, name: `Prov ${tag}` })
  const madeBy = async (tag) => (await query(`select id from "user" where email = $1`, [who(tag).email]))[0]?.id
  await query(`update instance_settings set open_registration = true where id = 1`)
  {
    const b = jar()
    const stale = await through(b, who('newhere'), { additionalData: { name: 'New Here', acceptAbout: true, aboutRevision: R1, privacyRevision: cur.p } })
    check('provider through "New here?": a front page saved since is refused (about_changed), nothing made', ['about_changed', undefined], [stale.error, await madeBy('newhere')])
    const staleP = await through(jar(), who('newhere'), { additionalData: { name: 'New Here', acceptAbout: true, aboutRevision: cur.a, privacyRevision: P1 } })
    check('…a privacy notice saved since: privacy_changed', ['privacy_changed', undefined], [staleP.error, await madeBy('newhere')])
    const unseenP = await through(jar(), who('newhere'), { additionalData: { name: 'New Here', acceptAbout: true, aboutRevision: cur.a, privacyRevision: 0 } })
    check('…a page that showed no privacy notice, one written since: privacy_changed', ['privacy_changed', undefined], [unseenP.error, await madeBy('newhere')])
    const huge = await through(jar(), who('newhere'), { additionalData: { name: 'New Here', acceptAbout: true, aboutRevision: 1e15 } })
    check('…a revision past what the database holds: about_changed, not an error', ['about_changed', undefined], [huge.error, await madeBy('newhere')])
    const ok = await through(jar(), who('newhere'), { additionalData: { name: 'New Here', acceptAbout: true, aboutRevision: cur.a, privacyRevision: cur.p } })
    const id = await madeBy('newhere')
    if (id) users.push({ id })
    check('…the current ones: made, recording both revisions and the time', [null, 0, cur.a, cur.p, true], [ok.error, ...(id ? await record(id).then((r) => [r.v, r.r, r.p, r.t instanceof Date]) : ['no user'])])
    const oldApp = await through(jar(), who('oldapp'), { additionalData: { name: 'Old App', acceptAbout: true } })
    const oid = await madeBy('oldapp')
    if (oid) users.push({ id: oid })
    check('…an older app (no revisions in the state): made, against the current ones', [null, cur.a, cur.p], [oldApp.error, ...(oid ? await record(oid).then((r) => [r.r, r.p]) : ['no user'])])
  }
  await query(`update instance_settings set open_registration = false where id = 1`)
  {
    const invite = await fixtureInvite()
    const stale = await through(jar(), who('provinv'), { additionalData: { inviteCode: invite.code, name: 'Prov Inv', acceptAbout: true, aboutRevision: R1 } })
    check('provider through an invite: about_changed, the invite named for the way back, the invite not used', [`${ORIGIN}/sign-in/provider?error=about_changed&invite=${invite.code}`, undefined, 0],
      [stale.location, await madeBy('provinv'), (await query(`select use_count from invites where id = $1`, [invite.id]))[0].use_count])
    const ok = await through(jar(), who('provinv'), { additionalData: { inviteCode: invite.code, name: 'Prov Inv', acceptAbout: true, aboutRevision: cur.a, privacyRevision: cur.p } })
    const id = await madeBy('provinv')
    if (id) users.push({ id })
    check('…the current ones: made, recorded', [null, cur.a, cur.p], [ok.error, ...(id ? await record(id).then((r) => [r.r, r.p]) : ['no user'])])
    await deleteInvite(invite.id)
  }
  await query(`delete from account where provider_id = 'mockid'`)
  await http(A.cookie, 'DELETE', '/api/instance/sign-in/mockid')
  check('the provider is taken away again (the server restarts)', true, await restarted(false))
  for (const u of [A, U, E, M]) u.cookie = (await signIn(u.email)).cookie

  // ------------------------------------------------------------ the accounts the system makes
  const bot = (await http(A.cookie, 'POST', '/api/bots', { name: 'Terms Bot' })).json?.bot
  if (bot) users.push({ id: bot.id })
  check('a bot holds the version, with no time and no revision', [0, null, null, null], bot ? Object.values(await record(bot.id)) : ['no bot'])

  // ------------------------------------------------------------ many at once
  {
    await query(`update instance_settings set open_registration = true where id = 1`)
    const readers = []
    for (let k = 0; k < 100; k++) readers.push(await signUp(P, `r${k}`, `Reader ${k}`, { host: false }))
    users.push(...readers)
    await query(`update "user" set about_accepted_version = null, about_accepted_at = null, about_accepted_revision = null where id = any($1)`, [readers.map((r) => r.id)])
    // Each answer to the sign-up check made beforehand, so the 100 go at once
    const answers = []
    for (let k = 0; k < 100; k++) answers.push(await checkAnswer('sign-up'))
    const results = { signUps: {}, accepts: {} }
    const tally = (bag, key) => { bag[key] = (bag[key] ?? 0) + 1 }
    const sent = new Map()
    let saving = true
    const saves = (async () => {
      for (let k = 0; k < 22; k++) {
        await http(E.cookie, 'PUT', '/api/instance/about', { body: `${body2}\n\nSave ${k} of ${T}.`, ...(k === 7 || k === 15 ? { acceptAgain: true } : {}) })
        await sleep(15)
      }
      saving = false
    })()
    const jobs = []
    for (let k = 0; k < 100; k++) {
      jobs.push((async () => {
        await sleep(k * 4)
        const shown = (await info()).about
        const em = `${P}-many-${k}-${T}@test.local`
        const r = await http(null, 'POST', '/api/auth/sign-up/email', { email: em, password: PASSWORD, name: `Many ${k}`, acceptAbout: true, aboutRevision: shown.revision }, answers[k])
        tally(results.signUps, r.status === 200 ? 200 : `${r.status} ${r.json?.code ?? ''}`)
        if (r.json?.user?.id) { users.push({ id: r.json.user.id }); sent.set(r.json.user.id, { revision: shown.revision, version: shown.version }) }
      })())
      jobs.push((async () => {
        await sleep(k * 4)
        const page = (await http(readers[k].cookie, 'GET', '/api/instance/about')).json.about
        const r = await http(readers[k].cookie, 'POST', '/api/instance/about/accept', { version: page.version, revision: page.revision })
        tally(results.accepts, r.status)
        if (r.status === 200) sent.set(readers[k].id, { revision: page.revision, version: page.version })
      })())
    }
    await Promise.all([...jobs, saves])
    console.log(`  (many at once: sign-ups ${JSON.stringify(results.signUps)}, accepts ${JSON.stringify(results.accepts)}, saving still at the end: ${saving})`)
    // Every record names a front page row that is what that account was sent, at that row's own version
    const rows = await query(`select u.id, u.about_accepted_version v, u.about_accepted_revision r, d.version dv, d.document from "user" u left join instance_document_revisions d on d.id = u.about_accepted_revision where u.id = any($1)`, [[...sent.keys()]])
    const wrong = rows.filter((r) => r.r !== sent.get(r.id).revision || r.document !== 'front' || r.v !== r.dv)
    check('100 sign-ups and 100 accepts beside 20 quiet saves and 2 accept-again ones: every record is the text that account was shown, at its version', [true, 0],
      [rows.length > 0 && rows.length === sent.size, wrong.length])
    const refusals = Object.keys(results.signUps).filter((k) => k !== '200' && k !== '409 ABOUT_CHANGED')
    const acceptRefusals = Object.keys(results.accepts).filter((k) => k !== '200' && k !== '409')
    check('…an account that hit a save got ABOUT_CHANGED or 409, never anything else', [[], []], [refusals, acceptRefusals])
    // (how many hit one: depends on the timing; said in the output above)
    await query(`update instance_settings set open_registration = false where id = 1`)
  }

  // ------------------------------------------------------------ honest use: nothing being edited
  {
    await query(`update instance_settings set open_registration = true where id = 1`)
    cur = await settings()
    const answers = []
    for (let k = 0; k < 200; k++) answers.push(await checkAnswer('sign-up'))
    const codes = {}
    await Promise.all(answers.map(async (a, k) => {
      await sleep(k * 3)
      const shown = (await info())
      const em = `${P}-honest-${k}-${T}@test.local`
      const r = await http(null, 'POST', '/api/auth/sign-up/email', { email: em, password: PASSWORD, name: `Honest ${k}`, acceptAbout: true, aboutRevision: shown.about.revision, privacyRevision: shown.privacy.revision }, a)
      const key = r.status === 200 ? '200' : `${r.status} ${r.json?.code ?? ''}`
      codes[key] = (codes[key] ?? 0) + 1
      if (r.json?.user?.id) users.push({ id: r.json.user.id })
    }))
    console.log(`  (200 sign-ups from one address with nothing edited: ${JSON.stringify(codes)})`)
    check('200 sign-ups from one address with nothing edited: none refused by the new check', [0, 0], [codes['409 ABOUT_CHANGED'] ?? 0, codes['409 PRIVACY_CHANGED'] ?? 0])
    await query(`update instance_settings set open_registration = false where id = 1`)
  }

  // ------------------------------------------------------------ a moderator posting while the page is quietly saved
  {
    const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Terms Server' })).json
    const { joinByInvite } = await import('./helpers.mjs')
    await joinByInvite(A, created.server.id, M)
    const sM = await connect(M)
    sockets.push(sM)
    await http(M.cookie, 'POST', '/api/instance/about/accept', { version: (await settings()).v })
    const before = (await send(sM, created.defaultChannelId, 'before the quiet save')).success
    await http(E.cookie, 'PUT', '/api/instance/about', { body: `${body2}\n\nA quiet one while Mo posts.` })
    const after = (await send(sM, created.defaultChannelId, 'after the quiet save')).success
    check('a moderator posting while the front page is quietly saved keeps posting', [true, true], [before, after])
    await http(A.cookie, 'DELETE', `/api/servers/${created.server.id}`)
  }

  // ------------------------------------------------------------ the Admins' view
  cur = await settings()
  {
    const list = await http(E.cookie, 'GET', '/api/instance/about/revisions')
    const people = (await query(`select count(*)::int n from "user" where not is_bot and not is_webhook and demo_at is null and deactivated_at is null`))[0].n
    const counted = `select count(*)::int n from "user" where not is_bot and not is_webhook and demo_at is null and deactivated_at is null and about_accepted_version >= $1 and (about_accepted_at is not null or created_at < '2026-10-27')`
    const done = (await query(counted, [cur.v]))[0].n
    check('History: newest first, the current one named, and the count of accounts holding the current version', [200, cur.a, cur.a, cur.v, { accepted: done, of: people }],
      [list.status, list.json.revisions[0].id, list.json.current, list.json.version, list.json.accepted])
    check('…each row without its text, with who saved it', [false, E.id], [('body' in list.json.revisions[0]), list.json.revisions[0].savedBy?.id])
    // More than a page of saves (quiet ones)
    for (let k = (await query(`select count(*)::int n from instance_document_revisions where document = 'front'`))[0].n; k < 105; k++) await http(E.cookie, 'PUT', '/api/instance/about', { body: `${body2}\n\nPage filler ${k}.` })
    cur = await settings()
    check('…100 a page, and the next page from where it stopped', [100, true, true], await http(E.cookie, 'GET', '/api/instance/about/revisions').then(async (r) => {
      const next = await http(E.cookie, 'GET', `/api/instance/about/revisions?before=${r.json.revisions.at(-1).id}`)
      return [r.json.revisions.length, r.json.more, next.json.revisions[0].id < r.json.revisions.at(-1).id]
    }))
    const privacyList = await http(E.cookie, 'GET', '/api/instance/about/revisions?document=privacy')
    check('the privacy notice’s History', [200, [P2, P1], P2, undefined], [privacyList.status, privacyList.json.revisions.slice(0, 2).map((r) => r.id), privacyList.json.current, privacyList.json.accepted])
    check('one revision with its whole text', [200, body1], await http(E.cookie, 'GET', `/api/instance/about/revisions/${R1}`).then((r) => [r.status, r.json.revision?.body]))
    check('History needs Edit the front page', [403, 403, 401], [(await http(U.cookie, 'GET', '/api/instance/about/revisions')).status, (await http(U.cookie, 'GET', `/api/instance/about/revisions/${R1}`)).status, (await http(null, 'GET', '/api/instance/about/revisions')).status])
    check('a revision that doesn’t exist, or isn’t a number', [404, 404, 404], await Promise.all(['999999999', 'x', '99999999999999'].map((id) => http(E.cookie, 'GET', `/api/instance/about/revisions/${id}`).then((r) => r.status))))
    // An account from before 0.9.19 kept the version only: no time, no revision
    await query(`update "user" set about_accepted_version = $2, about_accepted_at = null, about_accepted_revision = null where id = $1`, [M.id, cur.v])
    const row = await http(A.cookie, 'GET', `/api/instance/users/${M.id}`)
    check('the Users page’s line: the version, no time and no revision for an account from before the record', [200, { version: cur.v, at: null, revision: null }], [row.status, row.json.user?.accepted])
    // (fix round 1, N3) M was made today: holding the version with no time is "made while the front page was empty",
    // as the line says, so History's count leaves it out; dated before 0.9.19, it counts, as the line says
    const countNow = async () => (await http(E.cookie, 'GET', '/api/instance/about/revisions')).json.accepted
    const holds = await countNow()
    await query(`update "user" set created_at = '2026-10-01' where id = $1`, [M.id])
    const old = await countNow()
    check('History counts as the Users line does: an account made since 0.9.19 holding the version with no time isn’t counted; one from before is',
      [(await query(counted, [cur.v]))[0].n - 1, (await query(counted, [cur.v]))[0].n, holds.of], [holds.accepted, old.accepted, old.of])
    const all = await http(A.cookie, 'GET', '/api/instance/users')
    const u = all.json.users.find((x) => x.id === U.id)
    check('…and for an account that accepted, its version, time and revision', [true, true], [u?.accepted?.revision > 0, typeof u?.accepted?.at === 'string'])
  }

  // ------------------------------------------------------------ the data download
  {
    const S = users.find((x) => x.cookie && x.email?.includes('-ok-'))
    check('asking for your data', 202, (await http(S.cookie, 'POST', '/api/users/me/export')).status)
    let made = 'making'
    for (let k = 0; k < 60 && made === 'making'; k++) { await sleep(500); made = (await http(S.cookie, 'GET', '/api/users/me/export')).json.export.status }
    const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: S.cookie, Origin: ORIGIN } })
    const profile = made === 'ready' ? JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['profile.json'])) : {}
    const mine = await record(S.id)
    check('your data: the revision you accepted and its text, and the privacy notice in force when you signed up', ['ready', mine.r, (await rowOf(mine.r)).body, { revision: mine.p, text: (await rowOf(mine.p)).body }],
      [made, profile.aboutAcceptedRevision, profile.aboutAcceptedText, profile.privacyNoticeAtSignUp])
  }

  // ------------------------------------------------------------ an editor's account deleted: their rows stay
  {
    const theirs = (await query(`select id from instance_document_revisions where saved_by = $1 order by id`, [E.id])).map((r) => r.id)
    await deleteAccount(E)
    users.splice(users.indexOf(E), 1)
    const after = await query(`select id, saved_by from instance_document_revisions where id = any($1) order by id`, [theirs])
    check('deleting an editor’s account keeps their rows, saved_by emptied', [true, 0, theirs, [null]],
      [theirs.length > 20, (await query(`select 1 from "user" where id = $1`, [E.id])).length, after.map((r) => r.id), [...new Set(after.map((r) => r.saved_by))]])
  }
} finally {
  for (const s of sockets) s.disconnect()
  if (provider) {
    await query(`delete from account where provider_id = 'mockid'`)
    if (admin && (await query(`select 1 from sign_in_providers where id = 'mockid'`)).length) {
      admin.cookie = (await signIn(admin.email)).cookie
      await http(admin.cookie, 'DELETE', '/api/instance/sign-in/mockid')
      await restarted(false)
    }
    provider.close?.()
  }
  await query(`update instance_settings set about = $1, about_version = $2, about_updated_at = $3, about_news_at = $4, about_news_by = $5, about_change_note = $6, about_revision = $7,
    privacy = $8, privacy_updated_at = $9, privacy_revision = $10, open_registration = $11 where id = 1`,
  [saved.about, saved.about_version, saved.about_updated_at, saved.about_news_at, saved.about_news_by, saved.about_change_note, saved.about_revision,
    saved.privacy, saved.privacy_updated_at, saved.privacy_revision, saved.open_registration])
  // Through the app where the suite holds a session; the many made at once, by their rows
  for (const u of users) {
    if (u.cookie) await deleteAccount(u)
    else if (u.id) await query(`delete from "user" where id = $1`, [u.id])
  }
  // The suite's own rows (the record never deletes one; a test instance shouldn't keep a suite's)
  await query(`update "user" set about_accepted_revision = null where about_accepted_revision > $1`, [firstRow])
  await query(`update "user" set privacy_revision_at_sign_up = null where privacy_revision_at_sign_up > $1`, [firstRow])
  await query(`delete from instance_document_revisions where id > $1`, [firstRow])
  if (role) await query(`delete from instance_roles where id = $1`, [role.id])
}
await finish()
