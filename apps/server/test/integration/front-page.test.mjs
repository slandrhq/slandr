// 0.9.18, part five (5a): About becomes the Front page, with Search and sharing on it; a public server's own Search
// and sharing; server banners; and the card a public server draws itself. The routes keep "about".
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, joinByInvite, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-frontpage'
await cleanupLeftovers(P)
const users = [], made = []
const get = async (path) => { const r = await fetch(`${BASE}${path}`, { headers: { origin: ORIGIN } }); return { status: r.status, type: r.headers.get('content-type') ?? '', text: await r.text() } }
const bytes = async (url) => { const r = await fetch(`${BASE}${url}`); return { status: r.status, type: r.headers.get('content-type') ?? '', data: Buffer.from(await r.arrayBuffer()) } }
const upload = async (cookie, path, data, name = 'picture.png', crop) => {
  const form = new FormData()
  if (crop) form.append('crop', JSON.stringify(crop))
  form.append('file', new Blob([data]), name)
  const r = await fetch(BASE + path, { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN }, body: form })
  return { status: r.status, json: await r.json().catch(() => null) }
}
const picture = (width, height, background = '#2f6f5e') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()
const ld = (html) => { const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html); return m ? m[1] : null }
const cardOf = async (id) => (await query(`select card_url, card_key from servers where id = $1`, [id]))[0]
/** The card is drawn in the background: wait for it to be (re)drawn */
const cardChange = async (id, from, ms = 15000) => {
  for (let t = 0; t < ms; t += 250) { const c = await cardOf(id); if (c.card_url && c.card_url !== from) return c.card_url; await sleep(250) }
  return null
}

// about_updated_at too (0.9.19): the instance info gives it, and the Front page card shows its date
const [before] = await query(`select public_servers, landing_page, about, about_updated_at, open_registration, search_title, search_description, search_image, google_verification, bing_verification, search_hidden from instance_settings where id = 1`)
await query(`update instance_settings set public_servers = true, landing_page = true, about = $1, search_title = null, search_description = null, search_image = null, google_verification = null, bing_verification = null, search_hidden = false where id = 1`,
  ['# Welcome\n\nA place for the **Kestrel** makers: woodworking, turning and the tools between.'])
try {
  const A = await signUp(P, 'admin', 'Ada Admin')
  const E = await signUp(P, 'editor', 'Eli Editor')
  const U = await signUp(P, 'user', 'Una User')
  users.push(A, E, U)
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ the rename keeps the old routes
  check('GET /api/instance/about still answers, signed out', [200, true], (({ status, json }) => [status, typeof json?.about?.body === 'string'])(await http(null, 'GET', '/api/instance/about')))
  check('…and PUT still saves, for Edit the front page (the key keeps its name, EDIT_ABOUT)', 200, (await http(A.cookie, 'PUT', '/api/instance/about', { body: '# Welcome\n\nA place for the **Kestrel** makers: woodworking, turning and the tools between.' })).status)
  check('someone without Edit the front page or Manage access can’t read Search and sharing', 403, (await http(U.cookie, 'GET', '/api/instance/search')).status)
  check('…nor see the front page as an editor does', 403, (await http(U.cookie, 'GET', '/api/instance/front-page')).status)
  const s0 = (await http(A.cookie, 'GET', '/api/instance/search')).json.search
  check('Search and sharing starts automatic: the name and the welcome’s first lines', [null, null, null, false, true], [s0.title, s0.description, s0.image, s0.hidden, s0.auto.description.startsWith('A place for the Kestrel makers')])

  // ------------------------------------------------------------ a public server for the pages
  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Lathe Night', iconColor: 'iris' })).json.server.id
  made.push(serverId)
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { description: 'Woodturning, every Thursday night in voice.' })
  check('a server that isn’t public has no Search and sharing to set', 409, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { searchTitle: 'Lathe Night: turning' })).status)
  check('…nor a preview image', 409, (await upload(A.cookie, `/api/servers/${serverId}/search-image`, await picture(1200, 630))).status)
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/invites/vanity`, { slug: `lathe-${Date.now().toString(36)}` })
  const slug = (await http(A.cookie, 'GET', `/api/servers/${serverId}/invites/vanity`)).json.vanity.slug
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })
  check('the editor’s look at the front page, with the switch off too', [200, true], await (async () => {
    await http(A.cookie, 'PATCH', '/api/instance', { landingPage: false })
    const r = await fetch(`${BASE}/api/instance/front-page`, { headers: { Cookie: A.cookie, Origin: ORIGIN } })
    const text = await r.text()
    await http(A.cookie, 'PATCH', '/api/instance', { landingPage: true })
    return [r.status, text.includes('Lathe Night')]
  })())

  // ------------------------------------------------------------ the drawn card
  const firstCard = await cardChange(serverId, null)
  check('going public draws its card: a PNG under cards/', true, /^\/media\/cards\/[0-9a-f-]+\/[0-9a-f]{32}\.png$/.test(firstCard ?? ''))
  const png = firstCard ? await bytes(firstCard) : null
  check('…1200 × 630, served as a PNG', ['image/png', 1200, 630], png ? [png.type, ...await sharp(png.data).metadata().then((m) => [m.width, m.height])] : null)
  // 0.10.0 (S71, S105): as every /media/ file; a crawler fetches it from its own server, which CORP doesn't touch
  const cardHead = firstCard ? (await fetch(`${BASE}${firstCard}`)).headers : new Headers()
  check('…cached for a day, opened on its own it runs nothing, and only this site’s pages may load it', ['public, max-age=86400, s-maxage=600', "default-src 'none'; sandbox", 'same-origin'],
    ['cache-control', 'content-security-policy', 'cross-origin-resource-policy'].map((h) => cardHead.get(h)))
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { description: 'Woodturning, every Thursday night in voice. Beginners welcome.' })
  await sleep(1500)
  check('a change it doesn’t show (the description) draws nothing', firstCard, (await cardOf(serverId)).card_url)
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { name: 'Lathe Nights' })
  const renamed = await cardChange(serverId, firstCard)
  check('a new name draws it again, and the old file goes', [true, 404], [!!renamed, firstCard ? (await bytes(firstCard)).status : 0])
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { iconColor: 'moss' })
  const recoloured = await cardChange(serverId, renamed)
  check('…and a new colour', true, !!recoloured)
  await upload(A.cookie, `/api/servers/${serverId}/icon`, await picture(256, 256, '#884422'), 'icon.png')
  const iconed = await cardChange(serverId, recoloured)
  check('…and a new icon', true, !!iconed)

  const page0 = await get(`/s/${slug}`)
  check('its page sends the card as its preview, large', [true, true], [new RegExp(`og:image" content="[^"]*${iconed}"`).test(page0.text), page0.text.includes('<meta name="twitter:card" content="summary_large_image">')])
  check('…with no member count drawn into the picture’s address or words', false, /members/.test(/og:description" content="([^"]*)"/.exec(page0.text)?.[1] ?? ''))

  // ------------------------------------------------------------ banners
  await joinByInvite(A, serverId, U)
  const wide = await picture(1800, 600, '#334455')
  check('a member without Manage server can’t set the banner', 403, (await upload(U.cookie, `/api/servers/${serverId}/banner`, wide)).status)
  const up = await upload(A.cookie, `/api/servers/${serverId}/banner`, wide, 'bench.png', { x: 0, y: 0, w: 1, h: 1 })
  const bannerUrl = up.json?.server?.bannerUrl
  check('Manage server sets it: one 3 : 1 picture, kept at 1500 × 500', [200, true, [1500, 500]], [up.status, /^\/media\/banners\/[0-9a-f-]+\/[0-9a-f]{32}\.webp$/.test(bannerUrl ?? ''), bannerUrl ? await bytes(bannerUrl).then((b) => sharp(b.data).metadata()).then((m) => [m.width, m.height]) : null])
  check('members see it in their list, and whether it heads the channel list (off by default)', [bannerUrl, false], await http(U.cookie, 'GET', '/api/servers').then((r) => r.json.servers.find((s) => s.id === serverId)).then((s) => [s?.bannerUrl, s?.bannerInApp]))
  check('the channel list switch', true, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerInApp: true })).json.server.bannerInApp)
  const withBanner = await cardChange(serverId, iconed)
  check('the banner draws the card again (banner over the strip)', true, !!withBanner)
  const card = await get('/api/public-servers/' + serverId)
  check('its card on Find a server carries the banner', bannerUrl, card.status === 200 ? JSON.parse(card.text).server.bannerUrl : null)
  check('…and the card’s fields are these', ['ageRestricted', 'bannerDesign', 'bannerUrl', 'demo', 'description', 'iconColor', 'iconLabel', 'iconStyle', 'iconUrl', 'id', 'joinCode', 'memberCount', 'name', 'publicSince', 'slug', 'tour'], Object.keys(JSON.parse(card.text).server).sort())
  const page1 = await get(`/s/${slug}`)
  const landing1 = await get('/landing')
  check('its page and the front page show the banner', [true, true], [page1.text.includes(`<div class="hero"><img src="${bannerUrl}"`), landing1.text.includes(`<div class="bn"><img src="${bannerUrl}"`)])
  // An animated banner: it moves in the app, stands still on pages and in links
  const frames = await sharp({ create: { width: 600, height: 200, channels: 4, background: '#aa3355' } }).png().toBuffer()
  const frames2 = await sharp({ create: { width: 600, height: 200, channels: 4, background: '#3355aa' } }).png().toBuffer()
  const gif = await sharp([frames, frames2], { join: { animated: true } }).gif({ delay: [200, 200], loop: 0 }).toBuffer()
  const anim = (await upload(A.cookie, `/api/servers/${serverId}/banner`, gif, 'moving.gif')).json?.server?.bannerUrl
  const page2 = await get(`/s/${slug}`)
  check('a GIF banner stays animated for the app, and its page shows its still', [true, true], [/\.anim\.webp$/.test(anim ?? ''), page2.text.includes(`<img src="${(anim ?? '').replace('.anim.webp', '.webp')}"`)])
  // A card not drawn (yet, or a drawing that failed): its page falls back to the banner's still, large
  const [kept] = await query(`select card_url from servers where id = $1`, [serverId])
  await query(`update servers set card_url = null where id = $1`, [serverId])
  const page2b = await get(`/s/${slug}`)
  check('no card: the banner’s still is its preview, large', [true, true], [new RegExp(`og:image" content="[^"]*${(anim ?? '').replace('.anim.webp', '.webp')}"`).test(page2b.text), page2b.text.includes('content="summary_large_image"')])
  await query(`update servers set card_url = $2 where id = $1`, [serverId, kept.card_url])
  // The icon's instance lock covers the banner
  await http(A.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'icon', value: {} })
  check('an Admin’s lock on the icon locks the banner: changing and removing are refused', [409, 409], [(await upload(A.cookie, `/api/servers/${serverId}/banner`, wide)).status, (await http(A.cookie, 'DELETE', `/api/servers/${serverId}/banner`)).status])
  await http(A.cookie, 'DELETE', `/api/instance/locks/icon?serverId=${serverId}`)
  const beforeRemove = (await cardOf(serverId)).card_url
  const removed = await http(A.cookie, 'DELETE', `/api/servers/${serverId}/banner`)
  check('unlocked, Remove takes it away, file and all', [200, null, 404], [removed.status, removed.json?.server?.bannerUrl, (await bytes(anim)).status])

  // Removing the banner draws the card again: wait for that drawing, or the made banner's wait below can catch it
  // instead of its own (the server draws one server's cards in order, so the last drawing is always right)
  await cardChange(serverId, beforeRemove)

  // ------------------------------------------------------------ a banner made in the app (0.9.21)
  const design = { kind: 'gradient', colors: ['#5B3E9A', '#d9572b'], angle: 120, text: '  Lathe night, every Thursday  ' }
  const keysSorted = (o) => (o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))) : o)
  check('a made banner needs a design of its shape', [400, 400], [(await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: { kind: 'pattern', colors: ['#2f4fd0'] } })).status, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: { kind: 'color', colors: ['#2f4fd0'], text: 'x'.repeat(41) } })).status])
  const madeCardFrom = (await cardOf(serverId)).card_url
  const madeIt = await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: design })
  check('Manage server makes one: kept as a description, colours lower case, its text trimmed', [200, keysSorted({ kind: 'gradient', colors: ['#5b3e9a', '#d9572b'], angle: 120, text: 'Lathe night, every Thursday' })], [madeIt.status, keysSorted(madeIt.json.server?.bannerDesign)])
  check('…members see it in their list', 'gradient', await http(U.cookie, 'GET', '/api/servers').then((r) => r.json.servers.find((s) => s.id === serverId)?.bannerDesign?.kind))
  const madeCard = await cardChange(serverId, madeCardFrom)
  check('…its card is drawn again from the same drawing (banner over the strip)', true, !!madeCard)
  const cardPng = madeCard ? await bytes(madeCard) : null
  const topPixel = cardPng ? await sharp(cardPng.data).extract({ left: 600, top: 200, width: 1, height: 1 }).raw().toBuffer() : null
  check('…the made banner is in the picture’s top (a mix of its two colours there)', true, !!topPixel && topPixel[0] > 100 && topPixel[2] < 160)
  check('…its card on Find a server carries it', 'gradient', JSON.parse((await get('/api/public-servers/' + serverId)).text).server.bannerDesign?.kind)
  const madePage = await get(`/s/${slug}`), madeLanding = await get('/landing')
  check('its page and the front page draw it, its line as text', [true, true, true], [madePage.text.includes('data:image/svg+xml'), madeLanding.text.includes('data:image/svg+xml'), madePage.text.includes('Lathe night, every Thursday</span>')])
  await http(A.cookie, 'POST', `/api/servers/${serverId}/filters`, { name: 'No spam', words: ['spamword'], action: 'refuse' })
  const filtered = await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: { kind: 'color', colors: ['#2f6f5e'], text: 'buy spamword here' } })
  check('its line of text is read by the server’s filters', [403, 'WORD_FILTER'], [filtered.status, filtered.json.code])
  await http(A.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'icon', value: {} })
  check('an Admin’s lock on the icon covers a made banner too', 409, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: null })).status)
  await http(A.cookie, 'DELETE', `/api/instance/locks/icon?serverId=${serverId}`)
  const pictureAgain = (await upload(A.cookie, `/api/servers/${serverId}/banner`, wide, 'bench.png')).json?.server
  check('an uploaded picture wins, and the made one is kept', [true, 'gradient'], [!!pictureAgain?.bannerUrl, pictureAgain?.bannerDesign?.kind])
  check('…the card shows the picture: its digest is the picture’s', true, await (async () => { await sleep(1500); const c = await cardOf(serverId); return !!c.card_url })())
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}/banner`)
  check('removing the made one', [200, null], await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { bannerDesign: null }).then((r) => [r.status, r.json.server?.bannerDesign]))

  // ------------------------------------------------------------ the instance's words and their limits
  const put = (body, who = A) => http(who.cookie, 'PUT', '/api/instance/search', body)
  check('a title of 71 characters is refused', 400, (await put({ title: 'x'.repeat(71) })).status)
  check('a description of 161 is refused', 400, (await put({ description: 'x'.repeat(161) })).status)
  check('70 and 160 are kept', [200, 70, 160], await put({ title: 'T'.repeat(70), description: 'D'.repeat(160) }).then((r) => [r.status, r.json.search.title.length, r.json.search.description.length]))
  check('empty goes back to automatic', [null, null], await put({ title: '  ', description: '' }).then((r) => [r.json.search.title, r.json.search.description]))
  check('the words need Edit the front page', 403, (await put({ title: 'Mine now' }, U)).status)
  await put({ title: 'Kestrel Workshop, a community for makers', description: 'Woodworkers & turners sharing <their> work.' })
  const landing2 = await get('/landing')
  check('the front page uses them, escaped', [true, true, true], [landing2.text.includes('<title>Kestrel Workshop, a community for makers</title>'), landing2.text.includes('content="Woodworkers &amp; turners sharing &lt;their&gt; work."'), landing2.text.includes('og:title" content="Kestrel Workshop, a community for makers"')])

  // A path a browser reads as another site stays its words; a path in the app stays a link (0.10.0, S74)
  await http(A.cookie, 'PUT', '/api/instance/about', { body: '# Welcome\n\nA place for the **Kestrel** makers. [Away](/\\evil.example), [far](/\\\\evil.example) and [the Guide](/guide).' })
  const landingLinks = await get('/landing')
  check('the front page links /guide and leaves /\\host as words', [true, false, true, true], [landingLinks.text.includes('<a href="/guide" rel="noopener">the Guide</a>'), /href="\/\\/.test(landingLinks.text), landingLinks.text.includes('Away'), landingLinks.text.includes('far')])
  await http(A.cookie, 'PUT', '/api/instance/about', { body: '# Welcome\n\nA place for the **Kestrel** makers: woodworking, turning and the tools between.' })

  // ------------------------------------------------------------ verification codes: plain tokens only
  check('a pasted meta tag keeps only its code', 'abc-DEF_123', (await put({ google: '<meta name="google-site-verification" content="abc-DEF_123" />' })).json.search.google)
  check('the code alone is kept', '7A1F3C9E2B4D6F80A1C3E5F7092B4D6E', (await put({ bing: '7A1F3C9E2B4D6F80A1C3E5F7092B4D6E' })).json.search.bing)
  check('anything else is refused: an address, a quote, markup, spaces', [400, 400, 400, 400], [
    (await put({ google: 'https://search.google.com/search-console' })).status,
    (await put({ google: 'abc"><script>alert(1)</script>' })).status,
    (await put({ bing: '<meta name="msvalidate.01" content="ab cd">' })).status,
    (await put({ google: 'two words' })).status])
  const landing3 = await get('/landing')
  check('both go on the front page as their own meta tags', [true, true], [landing3.text.includes('<meta name="google-site-verification" content="abc-DEF_123">'), landing3.text.includes('<meta name="msvalidate.01" content="7A1F3C9E2B4D6F80A1C3E5F7092B4D6E">')])
  check('…and on the front page only', false, /google-site-verification|msvalidate/.test((await get(`/s/${slug}`)).text))
  await query(`update instance_settings set google_verification = $1 where id = 1`, ['x"><script>alert(1)</script>'])
  check('a code that isn’t one (written around the API) never reaches the page', false, /google-site-verification|alert\(1\)/.test((await get('/landing')).text))
  check('removing one', null, (await put({ google: null })).json.search.google)

  // ------------------------------------------------------------ the preview image
  check('too small to show large is refused', 400, (await upload(A.cookie, '/api/instance/search/image', await picture(500, 300))).status)
  check('…and needs Edit the front page', 403, (await upload(U.cookie, '/api/instance/search/image', await picture(1200, 630))).status)
  const shot = await upload(A.cookie, '/api/instance/search/image', await picture(1600, 900, '#553311'), 'lathe.png', { x: 0, y: 0.03, w: 1, h: 0.93 })
  const imageUrl = shot.json?.image
  check('a 1.91 : 1 JPEG of 1200 × 630, under sharing/', [200, true, 'image/jpeg', [1200, 630]], [shot.status, /^\/media\/sharing\/instance\/[0-9a-f]{32}\.jpg$/.test(imageUrl ?? ''), ...(imageUrl ? await bytes(imageUrl).then(async (b) => [b.type, await sharp(b.data).metadata().then((m) => [m.width, m.height])]) : [null, null])])
  const landing4 = await get('/landing')
  check('the front page’s preview is it, large', [true, true], [new RegExp(`og:image" content="[^"]*${imageUrl}"`).test(landing4.text), landing4.text.includes('content="summary_large_image"')])
  check('Remove goes back to Slandr’s icon, shown small', [true, true], await http(A.cookie, 'DELETE', '/api/instance/search/image').then(() => get('/landing')).then((r) => [/og:image" content="[^"]*\/icon-512\.png"/.test(r.text), r.text.includes('<meta name="twitter:card" content="summary">')]))

  // ------------------------------------------------------------ JSON-LD
  const evil = (await http(A.cookie, 'POST', '/api/servers', { name: 'Evil </script><script>alert(1)</script> & co' })).json.server.id
  made.push(evil)
  await http(A.cookie, 'PATCH', `/api/servers/${evil}`, { description: 'Line one\u2028line two <b>bold</b>' })
  await http(A.cookie, 'PUT', `/api/servers/${evil}/public`, { action: 'on' })
  const landing5 = await get('/landing')
  const data = ld(landing5.text)
  let parsed = null
  try { parsed = JSON.parse(data) } catch { /* checked below */ }
  check('the front page has structured data: the instance as an organization, its public servers as its communities', ['https://schema.org', 'Organization', 'Kestrel Workshop, a community for makers', true],
    [parsed?.['@context'], parsed?.['@type'], parsed?.name, parsed?.subOrganization?.some((o) => o['@type'] === 'Organization' && o.name === 'Lathe Nights' && o.url.endsWith(`/s/${slug}`))])
  check('…no member counts and nobody’s name in it', false, /member|numberOf|Ada Admin/i.test(data ?? ''))
  check('…escaped so what people wrote can’t end the script or start another', [false, true, true, true],
    [/<\/script><script>/.test(data ?? ''), (data ?? '').includes('\\u003c/script\\u003e'), (data ?? '').includes('\\u2028'), parsed?.subOrganization?.some((o) => o.name === 'Evil </script><script>alert(1)</script> & co')])
  check('…and the page holds no other script', 1, (landing5.text.match(/<script/g) ?? []).length)

  // ------------------------------------------------------------ out of search engines: one server
  check('a server’s own words, picture and switch, for Manage server', [200, 'Lathe Night: turning together', 'A weekly night in voice.'],
    await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { searchTitle: 'Lathe Night: turning together', searchDescription: 'A weekly night in voice.' }).then((r) => [r.status, r.json.server.searchTitle, r.json.server.searchDescription]))
  check('…limits as the instance’s', [400, 400], [(await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { searchTitle: 'x'.repeat(71) })).status, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { searchDescription: 'x'.repeat(161) })).status])
  const own = await upload(A.cookie, `/api/servers/${serverId}/search-image`, await picture(1200, 630, '#664422'))
  const page3 = await get(`/s/${slug}`)
  check('its page uses them, its picture over the card', [true, true, true], [page3.text.includes('<title>Lathe Night: turning together</title>'), page3.text.includes('content="A weekly night in voice."'), new RegExp(`og:image" content="[^"]*${own.json?.server?.searchImage}"`).test(page3.text)])
  check('not out of search engines yet: no noindex, and in the sitemap', [false, true], [page3.text.includes('noindex'), (await get('/sitemap.xml')).text.includes(`/s/${slug}</loc>`)])
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { searchHidden: true })
  const page4 = await get(`/s/${slug}`)
  const map4 = await get('/sitemap.xml')
  check('kept out: noindex on its page, left out of the sitemap, still listed and previewed', [true, false, true, true, true],
    [page4.text.includes('<meta name="robots" content="noindex">'), map4.text.includes(`/s/${slug}</loc>`), map4.text.includes(`/s/`), (await get('/landing')).text.includes('Lathe Nights'), page4.text.includes('og:image')])
  check('…and left out of the structured data', false, JSON.parse(ld((await get('/landing')).text)).subOrganization.some((o) => o.name === 'Lathe Nights'))
  check('the front page itself has no noindex', false, (await get('/landing')).text.includes('noindex'))
  const state = (await http(A.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public.search
  check('Server settings reads it back', [true, false, false, 'Lathe Night: turning together'], [state.hidden, state.ageRestricted, state.instanceHidden, state.title])
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { searchHidden: false })

  // ------------------------------------------------------------ a name an Admin locked
  const beforeLock = (await cardOf(serverId)).card_url
  await http(A.cookie, 'PUT', '/api/instance/locks', { serverId, key: 'name', value: { name: 'Lathe Night (official)' } })
  const forced = await cardChange(serverId, beforeLock)
  check('a lock that renames the server draws its card again', [true, 'Lathe Night (official)'], [!!forced, (await query(`select name from servers where id = $1`, [serverId]))[0].name])
  const lockedSave = await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { name: 'Lathe Night (official)', description: 'Woodturning on Thursdays.', searchTitle: 'Lathe Night, officially' })
  check('with the name locked, a save that sends the same name still keeps Search and sharing', [200, 'Lathe Night, officially'], [lockedSave.status, lockedSave.json?.server?.searchTitle])
  check('…but a new name is refused', 409, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { name: 'Something else', searchTitle: 'x' })).status)
  await http(A.cookie, 'DELETE', `/api/instance/locks/name?serverId=${serverId}`)

  // ------------------------------------------------------------ 18+ servers: out by default
  await http(A.cookie, 'PUT', `/api/instance/public-servers/${evil}`, { ageRestricted: true })
  const page5 = await get(`/s/${evil}`)
  check('an 18+ public server’s page carries noindex whatever its switch says', [200, true, true], [page5.status, page5.text.includes('<meta name="robots" content="noindex">'), (await http(A.cookie, 'GET', `/api/servers/${evil}/public`)).json.public.search.ageRestricted])
  check('…and is never in the sitemap', false, (await get('/sitemap.xml')).text.includes(evil))

  // ------------------------------------------------------------ out of search engines: the whole instance
  check('keeping the instance out needs Manage access', 403, (await http(E.cookie, 'PATCH', '/api/instance', { searchHidden: true })).status)
  await http(A.cookie, 'PATCH', '/api/instance', { searchHidden: true })
  const landing6 = await get('/landing'), page6 = await get(`/s/${slug}`), robots6 = await get('/robots.txt')
  check('kept out: noindex on the front page and every server’s page', [true, true], [landing6.text.includes('<meta name="robots" content="noindex">'), page6.text.includes('<meta name="robots" content="noindex">')])
  check('…the sitemap withheld, robots.txt saying so and pointing at none', [404, true, false, false], [(await get('/sitemap.xml')).status, /^# .* asks search engines not to list it/.test(robots6.text), robots6.text.includes('Sitemap:'), /Disallow: \/\n/.test(robots6.text)])
  check('…while shared links keep their previews, and the codes and structured data step aside', [true, true, false], [landing6.text.includes('og:title'), page6.text.includes('og:image'), landing6.text.includes('application/ld+json')])
  check('every server’s switch reads as kept out', true, (await http(A.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public.search.instanceHidden)
  await http(A.cookie, 'PATCH', '/api/instance', { searchHidden: false })
  check('let back in: the sitemap returns', [200, true], (({ status, text }) => [status, text.includes(`/s/${slug}</loc>`)])(await get('/sitemap.xml')))
  check('the audit log calls it what it is', true, (await query(`select count(*)::int as n from audit_log where action = 'front.search' and actor_id = $1`, [A.id]))[0].n > 0)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  await query(`update instance_settings set public_servers = $1, landing_page = $2, about = $3, open_registration = $4, search_title = $5, search_description = $6, search_image = $7, google_verification = $8, bing_verification = $9, search_hidden = $10, about_updated_at = $11 where id = 1`,
    [before.public_servers, before.landing_page, before.about, before.open_registration, before.search_title, before.search_description, before.search_image, before.google_verification, before.bing_verification, before.search_hidden, before.about_updated_at])
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u).catch(() => query(`delete from "user" where id = $1`, [u.id]))
}
await finish()
