// Uploads: avatars and server icons are re-encoded to 512px WebP with no
// metadata, served from /media, replaced and removed cleanly, and only by
// the right people.
import { createRequire } from 'node:module'
import {
  REPO, BASE, ORIGIN, check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, sleep,
} from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-media'
const WEB = process.env.WEB_URL
await cleanupLeftovers(P)

const upload = async (cookie, path, buffer, filename = 'image.png') => {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  const res = await fetch(BASE + path, { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN }, body: form })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const fetchMedia = async (url) => {
  const res = await fetch(BASE + url)
  return {
    status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), body: Buffer.from(await res.arrayBuffer()),
    guards: ['content-security-policy', 'cross-origin-resource-policy', 'x-content-type-options'].map((h) => res.headers.get(h)),
  }
}

// A photo-like JPEG with EXIF (camera orientation and a GPS-ish comment).
const jpeg = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#b0573a' } })
  .jpeg().withExif({ IFD0: { Make: 'TestCam', ImageDescription: 'secret location' } }).toBuffer()
// An animated GIF: two frames.
const frame = (color) => sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toBuffer()
const gif = await sharp([await frame('#ff0000'), await frame('#0000ff')], { join: { animated: true } }).gif().toBuffer()

const O = await signUp(P, 'owner', 'Media Owner'), M = await signUp(P, 'member', 'Media Member')
const sockets = []

try {
  const serverId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Media Server' })).json.server.id
  await joinByInvite(O, serverId, M)
  const ms = await connect(M)
  sockets.push(ms)
  const heard = { user: [], server: [] }
  ms.on('user:updated', (e) => heard.user.push(e.user))
  ms.on('server:updated', (e) => heard.server.push(e.server))
  await sleep(200)

  // ------------------------------------------------------------ avatar
  const first = await upload(O.cookie, '/api/users/me/avatar', jpeg, 'photo.jpg')
  check('avatar upload', 200, first.status)
  const url1 = first.json?.image
  check('stored under /media/avatars/<you>/', true, new RegExp(`^/media/avatars/${O.id}/[a-f0-9]{32}\\.webp$`).test(url1 ?? ''))
  const served = await fetchMedia(url1)
  // 0.10.0 (S71): a day in a browser, 10 minutes in a cache in between, never for good, so a removed one stops showing
  check('served as webp, cached for a day (10 minutes in a cache in between)', [200, 'image/webp', 'public, max-age=86400, s-maxage=600'], [served.status, served.type, served.cache])
  // 0.10.0 (S105): as attachments are, opened on its own it can run nothing, and only this site's own pages load it
  check('…opened on its own it runs nothing, and only this site’s pages may load it', ["default-src 'none'; sandbox", 'same-origin', 'nosniff'], served.guards)
  const meta = await sharp(served.body).metadata()
  check('re-encoded: 512 square webp', ['webp', 512, 512], [meta.format, meta.width, meta.height])
  check('metadata stripped', [undefined, undefined], [meta.exif, meta.icc])
  check('session shows it', url1, (await http(O.cookie, 'GET', '/api/auth/me')).json?.user?.image)
  await sleep(300)
  check('server-mates hear user:updated', [url1], heard.user.map((u) => u.image))
  check('members list has it', url1, (await http(M.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === O.id)?.image)

  // ------------------------------------------------------------ nginx in front (the web image, when WEB_URL is set)
  // 0.10.0 (S71): nginx keeps its copy 10 minutes whatever the API says (not the year the API used to say, which nginx
  // obeyed over its own 7 days), and passes the API's headers on to the browser
  if (!WEB) console.log('  SKIP  nginx in front (WEB_URL isn’t set: the web image in front of this API)')
  else {
    const via = async () => { const r = await fetch(`${WEB}${url1}`); await r.arrayBuffer(); return [r.status, r.headers.get('x-cache'), r.headers.get('cache-control'), /default-src 'none'; sandbox/.test(r.headers.get('content-security-policy') ?? ''), r.headers.get('cross-origin-resource-policy')] }
    const once = await via(), twice = await via()
    check('through nginx: fetched once, then from its cache, with the API’s headers', [[200, 'MISS', 'public, max-age=86400, s-maxage=600', true, 'same-origin'], [200, 'HIT', 'public, max-age=86400, s-maxage=600', true, 'same-origin']], [once, twice])
  }

  const second = await upload(O.cookie, '/api/users/me/avatar', gif, 'party.gif')
  check('gif upload', 200, second.status)
  const gifMeta = await sharp((await fetchMedia(second.json.image)).body, { animated: true }).metadata()
  // 0.7.7: an animated GIF stays animated, with a still beside it.
  check('gif stays animated (WebP), with a still beside it', [true, 'webp', true, 200], [(gifMeta.pages ?? 1) > 1, gifMeta.format, second.json.image.endsWith('.anim.webp'), (await fetchMedia(second.json.image.replace('.anim.webp', '.webp'))).status])
  check('replacing deletes the old file', 404, (await fetchMedia(url1)).status)

  check('not an image', 400, (await upload(O.cookie, '/api/users/me/avatar', Buffer.from('hello, not a picture'), 'notes.png')).status)
  check('over 8 MB (0.7.7)', 413, (await upload(O.cookie, '/api/users/me/avatar', Buffer.alloc(8 * 1024 * 1024 + 10, 7), 'huge.png')).status)
  check('nothing uploaded', 400, (await fetch(BASE + '/api/users/me/avatar', { method: 'POST', headers: { Cookie: O.cookie, Origin: ORIGIN } })).status)
  check('signed out', 401, (await upload('', '/api/users/me/avatar', jpeg)).status)
  check('still can’t set an avatar by URL', 400, (await http(O.cookie, 'POST', '/api/auth/update-user', { image: 'https://tracker.example/p.png' })).status)

  check('remove avatar', 204, (await http(O.cookie, 'DELETE', '/api/users/me/avatar')).status)
  check('image cleared', null, (await http(O.cookie, 'GET', '/api/auth/me')).json?.user?.image)
  check('removed file gone', 404, (await fetchMedia(second.json.image)).status)

  // ------------------------------------------------------------ server icon
  check('member cannot set the icon', 403, (await upload(M.cookie, `/api/servers/${serverId}/icon`, jpeg)).status)
  const icon = await upload(O.cookie, `/api/servers/${serverId}/icon`, jpeg)
  check('owner sets the icon', [200, true], [icon.status, new RegExp(`^/media/icons/${serverId}/[a-f0-9]{32}\\.webp$`).test(icon.json?.server?.iconUrl ?? '')])
  await sleep(300)
  check('icon change is live', [icon.json.server.iconUrl], heard.server.map((s) => s.iconUrl))
  check('icon served', 200, (await fetchMedia(icon.json.server.iconUrl)).status)
  const icon2 = await upload(O.cookie, `/api/servers/${serverId}/icon`, gif)
  check('replacing the icon deletes the old file', 404, (await fetchMedia(icon.json.server.iconUrl)).status)

  // ------------------------------------------------------------ serving
  check('outside the media folders', 404, (await fetchMedia('/media/../package.json')).status)
  check('not one of ours', 404, (await fetchMedia(`/media/avatars/${O.id}/secret.png`)).status)
  const unknown = await fetchMedia(`/media/avatars/${O.id}/${'0'.repeat(32)}.webp`)
  check('unknown file: 404, which nothing in between may keep', [404, null], [unknown.status, unknown.cache])
  check('still there', 200, (await fetchMedia(icon2.json.server.iconUrl)).status)

  // Deleting a server takes its icon with it; deleting an account, its avatar.
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  check('server deleted: icon file gone', 404, (await fetchMedia(icon2.json.server.iconUrl)).status)
  const mAvatar = (await upload(M.cookie, '/api/users/me/avatar', jpeg)).json.image
  check('member avatar served', 200, (await fetchMedia(mAvatar)).status)
  await deleteAccount(M)
  await sleep(200)
  check('account deleted: avatar file gone', 404, (await fetchMedia(mAvatar)).status)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of [O, M]) await deleteAccount(u)
}
await finish()
