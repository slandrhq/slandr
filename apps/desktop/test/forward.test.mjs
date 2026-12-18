// 0.10.0 DA (S43): a request to an instance goes with its cookies only from that instance's own page (forward.js), and
// instances are told apart by their whole origin (origins.js). Plain Node, no Electron.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initiatorOf, planFor } from '../src/forward.js'
import { findByOrigin, findForLink, keyFolderOf, legacyKeyFolderOf, legacyOwnerOf, originOf } from '../src/origins.js'

const B = { origin: 'https://kestrel.lan' }

test('the initiator is the referrer’s origin, http(s) only', () => {
  assert.equal(initiatorOf('https://kestrel.lan/channels/1?x=2'), 'https://kestrel.lan')
  assert.equal(initiatorOf('http://127.0.0.2:3188/'), 'http://127.0.0.2:3188')
  for (const none of ['', null, undefined, 'slandr-app://welcome/', 'chrome-extension://abc/x.html', 'about:client', 'data:text/html,x', 'not a url']) assert.equal(initiatorOf(none), null, String(none))
})

test('the instance’s own page: its cookies, and its Origin on a write that has none', () => {
  const ref = 'https://kestrel.lan/servers/1'
  assert.deepEqual(planFor({ method: 'GET', referrer: ref }, B), { own: true, initiator: B.origin, credentials: 'include', origin: null })
  assert.deepEqual(planFor({ method: 'HEAD', referrer: ref }, B), { own: true, initiator: B.origin, credentials: 'include', origin: null })
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) assert.deepEqual(planFor({ method, referrer: ref }, B), { own: true, initiator: B.origin, credentials: 'include', origin: B.origin }, method)
  assert.equal(planFor({ method: 'POST', referrer: ref, hasOrigin: true }, B).origin, null)
})

test('anyone else: signed out, with their Origin (or null) on every method; reads as no-cors', () => {
  const cases = [
    ['another instance’s page', 'http://127.0.0.2:3188/', 'http://127.0.0.2:3188'],
    ['a player frame', 'https://www.youtube-nocookie.com/embed/x', 'https://www.youtube-nocookie.com'],
    ['the same host on http', 'http://kestrel.lan/', 'http://kestrel.lan'],
    ['the same host on another port', 'https://kestrel.lan:8443/', 'https://kestrel.lan:8443'],
    ['a subdomain', 'https://evil.kestrel.lan/', 'https://evil.kestrel.lan'],
    ['no referrer', '', 'null'],
    ['an extension page', 'chrome-extension://abc/p.html', 'null'],
    ['the welcome page', 'slandr-app://welcome/', 'null'],
  ]
  for (const [label, referrer, origin] of cases) {
    for (const method of ['GET', 'HEAD']) assert.deepEqual(planFor({ method, referrer }, B), { own: false, initiator: origin === 'null' ? null : origin, credentials: 'omit', origin, mode: 'no-cors' }, `${label} ${method}`)
    for (const method of ['POST', 'DELETE']) assert.deepEqual(planFor({ method, referrer, hasOrigin: true }, B), { own: false, initiator: origin === 'null' ? null : origin, credentials: 'omit', origin }, `${label} ${method}`)
  }
})

test('origins: whole, http(s) only', () => {
  assert.equal(originOf('https://Kestrel.LAN:443/x'), 'https://kestrel.lan')
  assert.equal(originOf('http://kestrel.lan:80'), 'http://kestrel.lan')
  for (const no of ['slandr-app://welcome/', 'file:///x', 'ws://kestrel.lan/', '', null]) assert.equal(originOf(no), null)
})

test('an instance is found by its whole origin; a link prefers https', () => {
  const list = [{ id: 's', origin: 'https://kestrel.lan' }, { id: 'h', origin: 'http://kestrel.lan' }, { id: 'p', origin: 'http://pi.lan:8080' }]
  assert.equal(findByOrigin(list, 'https://kestrel.lan')?.id, 's')
  assert.equal(findByOrigin(list, 'http://kestrel.lan')?.id, 'h')
  assert.equal(findByOrigin(list, 'https://kestrel.lan:8443'), null)
  assert.equal(findByOrigin(list, 'http://pi.lan'), null)
  assert.equal(findByOrigin(list, 'https://pi.lan:8080'), null)
  assert.equal(findByOrigin([{ id: 'h', origin: 'http://kestrel.lan' }], 'https://kestrel.lan'), null)
  assert.equal(findForLink(list, 'kestrel.lan')?.id, 's')
  assert.equal(findForLink(list.slice(1), 'kestrel.lan')?.id, 'h')
  assert.equal(findForLink(list, 'pi.lan:8080')?.id, 'p')
  assert.equal(findForLink(list, 'other.lan'), null)
  assert.equal(findForLink(list, ''), null)
})

test('keys: an https instance keeps its folder; http on the same host gets its own', () => {
  assert.equal(keyFolderOf('https://kestrel.lan'), 'kestrel.lan')
  assert.equal(keyFolderOf('https://kestrel.lan:8443'), 'kestrel.lan%3A8443')
  assert.equal(keyFolderOf('http://kestrel.lan'), 'http+kestrel.lan')
  assert.equal(keyFolderOf('http://kestrel.lan:8080'), 'http+kestrel.lan%3A8080')
  assert.notEqual(keyFolderOf('http://kestrel.lan'), keyFolderOf('https://kestrel.lan'))
  assert.equal(keyFolderOf('slandr-app://welcome'), null)
  assert.equal(legacyKeyFolderOf('http://kestrel.lan:8080'), 'kestrel.lan_8080')
  assert.equal(legacyKeyFolderOf('https://kestrel.lan'), 'kestrel.lan')
})

test('keys: no two origins share a folder, and nothing but a plain host gets one (fix round 1)', () => {
  const origins = ['http://chat:3000', 'http://chat_3000', 'https://chat:3000', 'https://chat_3000', 'http://chat', 'https://chat', 'https://[::1]:3000', 'https://[::1]', 'http://10.0.0.5:8080', 'https://xn--bcher-kva.example']
  const names = origins.map(keyFolderOf)
  assert.equal(new Set(names).size, origins.length, JSON.stringify(names))
  for (const n of names) assert.match(n, /^(http\+)?[a-z0-9.%A-F-]+$/)
  for (const bad of ['https://..', 'https://.', 'https://.hidden', 'http://..:3000']) assert.equal(keyFolderOf(bad), null, bad)
})

test('keys: an older version\'s folder goes to the one instance it can be, or to nobody', () => {
  const L = (...o) => o.map((origin) => ({ origin }))
  assert.equal(legacyOwnerOf(L('https://chat:3000'), 'chat_3000'), 'https://chat:3000')
  assert.equal(legacyOwnerOf(L('http://kestrel.lan', 'https://kestrel.lan'), 'kestrel.lan'), 'https://kestrel.lan')
  assert.equal(legacyOwnerOf(L('http://kestrel.lan'), 'kestrel.lan'), 'http://kestrel.lan')
  assert.equal(legacyOwnerOf(L('https://chat:3000', 'https://chat_3000'), 'chat_3000'), null, 'two hosts that shared the old name')
  assert.equal(legacyOwnerOf(L('http://chat:3000', 'http://chat_3000'), 'chat_3000'), null)
  assert.equal(legacyOwnerOf(L('https://other.lan'), 'kestrel.lan'), null)
})

test('keys (fix round 2): a Windows device name, a name past 255 and the owner file can\'t collide or fail', () => {
  assert.equal(keyFolderOf('https://con'), '%63on')
  assert.equal(keyFolderOf('https://nul.lan'), '%6Eul.lan')
  assert.equal(keyFolderOf('https://com1'), '%63om1')
  assert.equal(keyFolderOf('https://com1:3000'), 'com1%3A3000', 'not a device name with its port')
  assert.equal(keyFolderOf('http://con'), 'http+con', 'http+ isn’t a device name')
  assert.equal(keyFolderOf('https://console.lan'), 'console.lan')
  assert.notEqual(keyFolderOf('https://owners.json'), '.owners.json')
  const label = (c) => c.repeat(63)
  const long = `http://${label('a')}.${label('b')}.${label('c')}.${label('d').slice(0, 61)}:65535`
  const name = keyFolderOf(long)
  assert.ok(name.length <= 255, String(name.length))
  assert.notEqual(name, keyFolderOf(long.replace(':65535', ':65534')))
  assert.equal(keyFolderOf('https://kestrel.lan'), 'kestrel.lan', 'an existing folder is still found')
  // (fix round 3) A final dot, which Windows drops from a folder name: another origin, another folder
  assert.equal(keyFolderOf('https://chat.example.com.'), 'chat.example.com%2E')
  assert.equal(keyFolderOf('https://con.'), '%63on%2E')
  assert.equal(keyFolderOf('http://kestrel.lan.:8080'), 'http+kestrel.lan.%3A8080', 'a dot before the port isn’t final')
  assert.notEqual(keyFolderOf('https://chat.example.com.'), keyFolderOf('https://chat.example.com'))
  assert.notEqual(keyFolderOf('https://con.'), keyFolderOf('https://con'))
})

test('another host (fix round 1): a local one only from a local page; anyone else signed out, a write as CORS', async () => {
  const { foreignPlan } = await import('../src/forward.js')
  const { mayFallBackToHttp } = await import('../src/addresses.js')
  const plan = (url, referrer, method = 'GET') => foreignPlan({ url, referrer, method }, mayFallBackToHttp)
  // A public instance's player frame reaching home: refused, reads and writes, whatever the method
  for (const target of ['http://192.168.1.1/admin', 'http://127.0.0.1:2375/containers/create', 'http://nas.local/', 'http://router/', 'http://[::1]:11434/api', 'http://10.0.0.5:8080/'])
    for (const m of ['GET', 'PUT', 'POST']) assert.deepEqual(plan(target, 'https://www.youtube-nocookie.com/embed/x', m), { refuse: true }, `${m} ${target}`)
  assert.deepEqual(plan('http://192.168.1.1/', null), { refuse: true }, 'no page to say where it came from')
  assert.deepEqual(plan('http://192.168.1.1/', 'https://chat.example.com/channels/1'), { refuse: true }, 'a public instance’s own page')
  // A LAN instance's page reaching its LAN: as a browser lets it
  assert.deepEqual(plan('http://192.168.1.20/pic.png', 'http://kestrel.lan/channels/1'), { refuse: false, same: false, credentials: 'omit', origin: 'http://kestrel.lan', mode: 'cors' }, 'read only with the host’s say-so')
  // Public hosts: the page's own as it came; anyone else's signed out, with its Origin, reads as pictures, writes as CORS
  assert.deepEqual(plan('https://www.youtube-nocookie.com/youtubei/v1/log', 'https://www.youtube-nocookie.com/embed/x', 'POST'), { refuse: false, same: true })
  assert.deepEqual(plan('https://i.ytimg.com/vi/x/hq.jpg', 'https://www.youtube-nocookie.com/embed/x'), { refuse: false, same: false, credentials: 'omit', origin: 'https://www.youtube-nocookie.com', mode: 'no-cors' })
  assert.deepEqual(plan('https://fresnel.vimeocdn.com/add', 'https://player.vimeo.com/video/1', 'POST'), { refuse: false, same: false, credentials: 'omit', origin: 'https://player.vimeo.com', mode: 'cors' })
  assert.deepEqual(plan('https://cdn.example/x.js', null), { refuse: false, same: false, credentials: 'omit', origin: 'null', mode: 'no-cors' })
})
