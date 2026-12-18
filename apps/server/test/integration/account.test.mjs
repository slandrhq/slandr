// Your account: profile (name, bio), when the password last changed,
// changing it, and sessions (list, sign one out, sign out the others), with
// revoked devices' live connections dropped at once. Deleting an account
// takes its files with it (0.9.19, part ten): its picture and banner, its
// server profile's picture and banner, its own GIF and its data download's zip, each
// gone from storage (looked for on the disk too when the API stores on one
// of its own: UPLOADS_DIR).
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, sleep, query, PASSWORD, BASE, ORIGIN, REPO } from './helpers.mjs'

const P = 'it-acct'
await cleanupLeftovers(P)

const A = await signUp(P, 'a', 'Acct A'), B = await signUp(P, 'b', 'Acct B'), X = await signUp(P, 'x', 'Acct X')
const sockets = []
let password = PASSWORD
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50) } return false }

try {
  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Acct Server' })).json.server.id
  await joinByInvite(A, serverId, B)

  // ------------------------------------------------------------ profile
  const bs = await connect(B)
  sockets.push(bs)
  const heard = []
  bs.on('user:updated', (e) => heard.push(e.user))
  await sleep(200)

  check('bio saved', 200, (await http(A.cookie, 'POST', '/api/auth/update-user', { name: 'Acct Alpha', bio: '  Builds things.  ' })).status)
  check('bio trimmed, in the session', ['Acct Alpha', 'Builds things.'], [
    (await http(A.cookie, 'GET', '/api/auth/me')).json.user.name,
    (await http(A.cookie, 'GET', '/api/auth/me')).json.user.bio,
  ])
  check('server-mates hear the change', true, await waitFor(() => heard.some((u) => u.name === 'Acct Alpha' && u.bio === 'Builds things.')))
  check('public profile shows the bio', 'Builds things.', (await http(B.cookie, 'GET', `/api/users/${A.id}`)).json.user.bio)
  check('long bio refused', 400, (await http(A.cookie, 'POST', '/api/auth/update-user', { bio: 'x'.repeat(191) })).status)
  check('bio cleared', null, (await http(A.cookie, 'POST', '/api/auth/update-user', { bio: null }), (await http(A.cookie, 'GET', '/api/auth/me')).json.user.bio ?? null))
  check('strangers still can’t see the profile', 404, (await http(X.cookie, 'GET', `/api/users/${A.id}`)).status)

  // ------------------------------------------------------------ appearance
  const heardBefore = heard.length
  check('appearance saved', 200, (await http(A.cookie, 'POST', '/api/auth/update-user', { theme: 'dark', accent: 'iris', density: 'compact' })).status)
  const meNow = (await http(A.cookie, 'GET', '/api/auth/me')).json.user
  check('appearance in the session', ['dark', 'iris', 'compact'], [meNow.theme, meNow.accent, meNow.density])
  check('unknown theme refused', 400, (await http(A.cookie, 'POST', '/api/auth/update-user', { theme: 'neon' })).status)
  check('unknown accent refused', 400, (await http(A.cookie, 'POST', '/api/auth/update-user', { accent: 'teal' })).status)
  await sleep(300)
  check('appearance is private: nobody is told', heardBefore, heard.length)
  const channelList = (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels`)).json.channels
  check('channels carry when you last read them', true, channelList.every((c) => typeof c.lastReadAt === 'string'))

  // ------------------------------------------------------------ sessions
  const second = await signIn(A.email)
  const secondSocket = await connect(second)
  sockets.push(secondSocket)
  const list = (await http(A.cookie, 'GET', '/api/users/me/sessions')).json.sessions
  check('two sessions, this one first', [2, true, false], [list.length, list[0].current, list[1].current])
  check('no tokens exposed', false, list.some((s) => 'token' in s))
  check('entries carry what the page shows', ['createdAt', 'current', 'id', 'ipAddress', 'lastActiveAt', 'userAgent'], Object.keys(list[0]).sort())
  check('cannot revoke this device here', 400, (await http(A.cookie, 'DELETE', `/api/users/me/sessions/${list[0].id}`)).status)
  const bSession = (await http(B.cookie, 'GET', '/api/users/me/sessions')).json.sessions[0]
  check("someone else's session: not found", 404, (await http(A.cookie, 'DELETE', `/api/users/me/sessions/${bSession.id}`)).status)
  check('sign the other device out', 204, (await http(A.cookie, 'DELETE', `/api/users/me/sessions/${list[1].id}`)).status)
  check('its live connection drops at once', true, await waitFor(() => !secondSocket.connected))
  check('its cookie no longer works', 401, (await http(second.cookie, 'GET', '/api/auth/me')).status)
  check('this device still works', 200, (await http(A.cookie, 'GET', '/api/auth/me')).status)

  const third = await signIn(A.email), fourth = await signIn(A.email)
  const all = await http(A.cookie, 'DELETE', '/api/users/me/sessions')
  check('sign out everywhere else', [200, 2], [all.status, all.json?.signedOut])
  check('only this device left', 1, (await http(A.cookie, 'GET', '/api/users/me/sessions')).json.sessions.length)
  check('others are signed out', [401, 401], [(await http(third.cookie, 'GET', '/api/auth/me')).status, (await http(fourth.cookie, 'GET', '/api/auth/me')).status])

  // ------------------------------------------------------------ password
  const before = (await http(A.cookie, 'GET', '/api/users/me/account')).json.passwordChangedAt
  check('password date known', true, !!before)
  const wrong = await http(A.cookie, 'POST', '/api/auth/change-password', { currentPassword: 'not-it-at-all', newPassword: 'another-password-1' })
  check('wrong current password', 400, wrong.status)

  const other = await signIn(A.email)
  const otherSocket = await connect(other)
  sockets.push(otherSocket)
  const changed = await http(A.cookie, 'POST', '/api/auth/change-password', { currentPassword: password, newPassword: 'another-password-1', revokeOtherSessions: true })
  check('password changed', 200, changed.status)
  password = 'another-password-1'
  // Revoking other sessions also replaces this device's session cookie.
  const fresh = changed.setCookie.length ? changed.setCookie.map((c) => c.split(';')[0]).join('; ') : A.cookie
  A.cookie = fresh
  check('other devices signed out', 401, (await http(other.cookie, 'GET', '/api/auth/me')).status)
  check('their live connection drops', true, await waitFor(() => !otherSocket.connected))
  const after = (await http(A.cookie, 'GET', '/api/users/me/account')).json.passwordChangedAt
  check('password date moves', true, new Date(after) > new Date(before))
  check('new password signs in', 200, (await http(null, 'POST', '/api/auth/sign-in/email', { email: A.email, password })).status)

  // ------------------------------------------------------------ deleting an account takes its files
  const D = await signUp(P, 'd', 'Acct Dee')
  await joinByInvite(A, serverId, D)
  const png = await createRequire(`${REPO}/apps/server/package.json`)('sharp')({ create: { width: 640, height: 640, channels: 3, background: '#4a7a3d' } }).png().toBuffer()
  const upload = async (url) => {
    const form = new FormData()
    form.append('file', new Blob([png], { type: 'image/png' }), 'picture.png')
    return (await fetch(`${BASE}${url}`, { method: 'POST', body: form, headers: { cookie: D.cookie, origin: ORIGIN } })).status
  }
  check('a picture, a banner, a picture and banner for one server, and a GIF of its own', [200, 200, 200, 200, true],
    [await upload('/api/users/me/avatar'), await upload('/api/users/me/banner'), await upload(`/api/servers/${serverId}/profiles/me/avatar`), await upload(`/api/servers/${serverId}/profiles/me/banner`), [200, 201].includes(await upload('/api/gifs/mine'))])
  check('a data download asked for', 202, (await http(D.cookie, 'POST', '/api/users/me/export')).status)
  const end = Date.now() + 60_000
  while (Date.now() < end && (await http(D.cookie, 'GET', '/api/users/me/export')).json?.export?.status === 'making') await sleep(300)
  const [own] = await query(`select image, banner from "user" where id = $1`, [D.id])
  const [profile] = await query(`select avatar, banner from server_members where user_id = $1 and server_id = $2`, [D.id, serverId])
  const [zip] = await query(`select file_key from data_exports where user_id = $1`, [D.id])
  const [gif] = await query(`select url from saved_gifs where user_id = $1`, [D.id])
  const media = [own.image, own.banner, profile.avatar, profile.banner, gif?.url]
  const fetched = async (url) => (await fetch(`${BASE}${url}`)).status
  check('…each stored under its own id, and the download ready', [true, [200, 200, 200, 200, 200], true],
    [media.every((u) => new RegExp(`^/media/(avatars|banners|gifs)/${D.id}/`).test(u ?? '')), await Promise.all(media.map(fetched)), !!zip?.file_key])
  const uploads = process.env.UPLOADS_DIR
  const onDisk = (key) => existsSync(path.join(uploads, key))
  if (uploads) check('…on this API’s own disk', [true, true, true, true, true, true], [...media.map((u) => onDisk(u.slice('/media/'.length))), onDisk(zip.file_key)])
  check('the account deleted', 200, (await http(D.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })).status)
  await sleep(300)
  check('its picture, banner, server profile’s picture and banner and its GIF are gone', [404, 404, 404, 404, 404], await Promise.all(media.map(fetched)))
  if (uploads) check('…from the disk, with its data download’s zip', [false, false, false, false, false, false], [...media.map((u) => onDisk(u.slice('/media/'.length))), onDisk(zip.file_key)])
  else console.log('  SKIP  the data download’s zip on disk (the API doesn’t store on a disk of its own here: run with UPLOADS_DIR)')

  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const s of sockets) s.disconnect()
  await http(A.cookie, 'POST', '/api/auth/delete-user', { password })
  for (const u of [B, X]) await deleteAccount(u)
}
await finish()
