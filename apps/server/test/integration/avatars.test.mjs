// Letter avatars and profile cards (5.2, 3.5): a letter (any alphabet) on
// one of eight colors, or your photo; everyone sees your choice as `image`
// ("letter:<letter>:<color>", a photo URL, or null for the defaults), live;
// your accent colors your profile card, so it's in the member list.
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-avatars'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Otto Owner'), U = await signUp(P, 'user', 'Una User')
const sockets = []
try {
  const serverId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Faces' })).json.server.id
  await joinByInvite(O, serverId, U)
  const imageOf = async (who) => (await http(O.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === who.id)?.image
  const update = (who, body) => http(who.cookie, 'POST', '/api/auth/update-user', body)

  check('new accounts: the default letter avatar', null, await imageOf(U))
  const oS = await connect(O)
  sockets.push(oS)
  const updates = []
  oS.on('user:updated', (e) => updates.push(e.user))

  // ------------------------------------------------------------ choosing
  check('pick a letter and a color', 200, (await update(U, { avatarLetter: 'Q', avatarColor: 'mint' })).status)
  check('everyone sees it', 'letter:Q:mint', await imageOf(U))
  await sleep(300)
  check('live', 'letter:Q:mint', updates.find((u) => u.id === U.id)?.image)
  check('any alphabet', ['letter:Ж:mint', 'letter:ק:mint'], [
    await update(U, { avatarLetter: 'Ж' }).then(() => imageOf(U)),
    await update(U, { avatarLetter: 'ק' }).then(() => imageOf(U)),
  ])
  check('one letter only', [400, 400, 400], [
    (await update(U, { avatarLetter: 'AB' })).status,
    (await update(U, { avatarLetter: '7' })).status,
    (await update(U, { avatarLetter: '🙂' })).status,
  ])
  check('only the eight colors', 400, (await update(U, { avatarColor: 'plum' })).status)

  // ------------------------------------------------------------ a photo
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3d4f9a' } }).png().toBuffer()
  const form = new FormData()
  form.append('file', new Blob([png]), 'me.png')
  const uploaded = await fetch(BASE + '/api/users/me/avatar', { method: 'POST', headers: { Cookie: U.cookie, Origin: ORIGIN }, body: form })
  check('upload a photo', 200, uploaded.status)
  check('the photo shows', true, /^\/media\/avatars\//.test(await imageOf(U) ?? ''))
  await update(U, { avatarStyle: 'letter' })
  check('back to the letter, which was kept', 'letter:ק:mint', await imageOf(U))
  const account = (await query(`select image from "user" where id = $1`, [U.id]))[0]
  check('the photo is kept too', true, !!account.image)
  await update(U, { avatarStyle: 'photo' })
  check('and shows again', true, /^\/media\/avatars\//.test(await imageOf(U) ?? ''))

  // ------------------------------------------------------------ profile card
  await update(U, { accent: 'ocean' })
  check('the member list carries their accent', 'ocean', (await http(O.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === U.id)?.accent)
  check('Rose is gone', 400, (await update(U, { accent: 'rose' })).status)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of [O, U]) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
