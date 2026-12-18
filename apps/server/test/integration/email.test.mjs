// Outgoing email (6.5): settings are checked against the mail server before
// they're saved, the password is encrypted and never returned, a test email
// arrives. A saved password is sent only to the server it was saved for
// (0.9.13): with another server, port, username or encryption it has to be
// entered again, and nothing connects anywhere until it is. The saves are
// the Creator's (anyone else's new server waits for the Creator: the mail
// path's own suite, mail-path.test.mjs). Runs against Mailpit and puts the
// instance's settings back after.
import {
  check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, T,
  MAILPIT, MAILPIT_SMTP, takeOverEmail, restoreEmail, inbox, sleep, startMailTrap, confirm } from './helpers.mjs'

const P = 'it-email'
await cleanupLeftovers(P)

let saved, trap
const users = []
try {
  saved = await takeOverEmail()
  const admin = await signUp(P, 'admin', 'Email Admin'), plain = await signUp(P, 'user', 'Email User')
  users.push(admin, plain)
  // A temporary Creator (0.9.13: the Creator's save is at once), who has just confirmed it's them.
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [admin.id])
  await confirm(admin)
  await query(`update instance_settings set email_enabled = false where id = 1`)
  const from = `Slandr Test <no-reply-${T}@test.local>`

  // ------------------------------------------------------------ settings
  check('non-admins cannot see email settings', 403, (await http(plain.cookie, 'GET', '/api/instance/email')).status)
  // bit: instance MANAGE_EMAIL refused
  check('non-admins cannot change them', 403, (await http(plain.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, from })).status)
  check('bad sender refused', 400, (await http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, from: 'not an address' })).status)
  const wrongPort = await http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, port: 1, from })
  check('unreachable server refused, nothing saved', [400, true, false], [wrongPort.status, /Couldn't reach .* Nothing was saved/.test(wrongPort.json?.error ?? ''), (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled])
  check('a username needs a password', 400, (await http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, username: 'someone', from })).status)

  const put = await http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, from })
  check('working settings saved and email on', [200, true, 'localhost', 1025], [put.status, put.json?.email?.enabled, put.json?.email?.host, put.json?.email?.port])
  check('public info says email works', true, (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled)
  check('password never returned', false, 'password' in (put.json?.email ?? {}))

  // A saved password is encrypted at rest. (Mailpit accepts any login.)
  const withLogin = await http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, username: 'mailer', password: 'hunter2-secret', from })
  check('login settings saved', [200, true], [withLogin.status, withLogin.json?.email?.passwordSet])
  const [stored] = await query(`select smtp_password from instance_settings where id = 1`)
  check('password encrypted at rest', [true, false], [!!stored.smtp_password, (stored.smtp_password ?? '').includes('hunter2')])
  const kept = await http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, username: 'mailer', password: '', from })
  check('blank password keeps the saved one', [200, stored.smtp_password !== null], [kept.status, (await query(`select smtp_password from instance_settings where id = 1`))[0].smtp_password !== null])

  // ------------------------------------------------------------ a saved password goes nowhere new (0.9.13)
  // The password saved above is for mailer at localhost:1025 with no encryption. The trap is another mail server:
  // whatever logs in there, it remembers.
  trap = await startMailTrap()
  const NEEDED = 'Enter the password again: the server, port, username or encryption changed.'
  const put2 = (body) => http(admin.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, username: 'mailer', password: '', from, ...body })
  const settings = async () => (({ smtp_host, smtp_port, smtp_username, smtp_encryption }) => [smtp_host, smtp_port, smtp_username, smtp_encryption])((await query(`select smtp_host, smtp_port, smtp_username, smtp_encryption from instance_settings where id = 1`))[0])
  const lastAudit = async () => (({ actorName: _, ...details }) => details)((await query(`select details from audit_log where actor_id = $1 and action = 'email.update' order by created_at desc limit 1`, [admin.id]))[0]?.details ?? {})
  const there = () => [trap.seen.connections, trap.seen.logins.map((l) => l.password)]
  const capitals = await put2({ host: ' LOCALHOST ' })
  check('the same server in capitals, with a space, is the same server', 200, capitals.status)
  check('…recorded as kept, never the password itself', ['kept', false], [(await lastAudit())?.password, JSON.stringify(await lastAudit()).includes('hunter2')])
  await put2({})

  const elsewhere = await put2({ host: trap.host, port: trap.port })
  check('another server with the password left empty is refused, saying why', [400, NEEDED], [elsewhere.status, elsewhere.json?.error])
  check('…nothing connected there, so the saved password went nowhere', [0, []], there())
  check('…and nothing was saved', ['localhost', 1025, 'mailer', 'none'], await settings())
  const otherPort = await put2({ port: trap.port })
  check('only the port changed: the same', [400, NEEDED, 0, []], [otherPort.status, otherPort.json?.error, ...there()])

  const moved = await put2({ host: trap.host, port: trap.port, password: 'trap-pass-1' })
  check('with the password given, another server is accepted', [200, [trap.host, trap.port, 'mailer', 'none'], ['trap-pass-1']], [moved.status, await settings(), trap.seen.logins.map((l) => l.password)])
  check('…recorded with what it is now and where it was, never the password', [trap.host, trap.port, 'none', 'mailer', from, 'replaced', 'localhost', 1025, true, 9],
    (({ host, port, encryption, username, from: sender, password, hostWas, portWas, toldOldServer, ...rest }) => [host, port, encryption, username, sender, password, hostWas, portWas, toldOldServer, 9 + Object.keys(rest).length])(await lastAudit()))
  trap.forget()
  const otherName = await put2({ host: trap.host, port: trap.port, username: 'someone-else' })
  check('only the username changed: refused, nothing connected', [400, NEEDED, 0, []], [otherName.status, otherName.json?.error, ...there()])
  const otherLock = await put2({ host: trap.host, port: trap.port, encryption: 'starttls' })
  check('only the encryption changed: refused, nothing connected', [400, NEEDED, 0, []], [otherLock.status, otherLock.json?.error, ...there()])
  const same = await put2({ host: trap.host, port: trap.port })
  check('nothing of the four changed: the saved password is used, where it was saved for', [200, 1, ['trap-pass-1']], [same.status, ...there()])
  const noLogin = await put2({ username: '' })
  check('a server that takes no login needs none, and the saved password is dropped', [200, null], [noLogin.status, (await query(`select smtp_password from instance_settings where id = 1`))[0].smtp_password])
  check('back to Mailpit, with its password', 200, (await put2({ password: 'hunter2-secret' })).status)

  // ------------------------------------------------------------ test email
  const test = await http(admin.cookie, 'POST', '/api/instance/email/test')
  check('test email sent to you', [200, admin.email], [test.status, test.json?.sentTo])
  // (The Creator's inbox also holds the notices of the changes above, 0.9.13.)
  let tests = []
  for (const end = Date.now() + 5000; !tests.length && Date.now() < end; await sleep(150)) tests = (await inbox(admin.email)).filter((m) => /Test email from/.test(m.subject))
  check('it arrives', 1, tests.length)
  // The logo (0.7.0): in the HTML by its cid, attached inline, so it shows where remote images are blocked.
  const [found] = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${admin.email}" subject:"Test email from"`)}`)).json()).messages
  const full = await (await fetch(`${MAILPIT}/api/v1/message/${found.ID}`)).json()
  check('it carries the logo, inline', [true, 1, 'image/png'], [/src="cid:slandr-logo"/.test(full.HTML), full.Inline?.length, full.Inline?.[0]?.ContentType])
  check('its button is in the brand color', true, /background:#7b1b4e/.test(full.HTML) || !/<a href/.test(full.HTML))
  check('from the configured sender', true, (await query(`select smtp_from from instance_settings`))[0].smtp_from === from)
  check('last test recorded', true, !!(await http(admin.cookie, 'GET', '/api/instance/email')).json.email.lastTestAt)

  // ------------------------------------------------------------ turning off
  const off = await http(admin.cookie, 'DELETE', '/api/instance/email')
  check('turn email off', [200, false], [off.status, off.json?.email?.enabled])
  check('no test email while off', 409, (await http(admin.cookie, 'POST', '/api/instance/email/test')).status)
  check('settings kept for next time', 'localhost', off.json?.email?.host)
  // Turning it back on is a save like any other: the kept password goes with the kept settings only.
  trap.forget()
  const onElsewhere = await put2({ host: trap.host, port: trap.port })
  check('turned back on with another server and no password: refused, nothing connected, still off', [400, NEEDED, 0, []], [onElsewhere.status, onElsewhere.json?.error, ...there()])
  check('…still off', false, (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled)
  const onAgain = await put2({})
  check('turned back on as it was: the kept password works', [200, true], [onAgain.status, onAgain.json?.email?.enabled])
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  if (trap) await trap.close()
  if (saved) await restoreEmail(saved)
  for (const u of users) {
    await query(`update "user" set role = 'member' where id = $1`, [u.id])
    await deleteAccount(u)
  }
}
await finish()
