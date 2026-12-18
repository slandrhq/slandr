// Link previews in two lists (0.9.15), without the internet: one stand-in on
// this machine answers for every site (PREVIEW_TEST_ENDPOINTS, off in
// production), so nothing here calls a real site. It proves each site is
// asked only at its fixed address with the ids the matcher made; redirects
// and pictures kept to the site's own hosts; pictures hidden for NSFW
// invites, age-gated games, explicit videos and mature or adult-labelled
// Twitch streams, and for any answer missing the flag it should carry; one
// deadline for a whole preview; picture addresses that change with the
// picture; the looser list off until an Admin turns it on, its pictures not
// served while it's off, its post text reduced to plain text however hostile
// the html; a site that refuses servers becoming a plain link, quietly; and
// Twitch's app (refused without, used with, never returned to anyone, its
// secret in a form body, one token request for many, a refusal remembered).
// The instance's own settings and the stand-in's address are put back.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, setRank, joinByInvite, REPO, BASE, ORIGIN, envVar } from './helpers.mjs'

const P = 'it-lp'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const TEST_KEY = 'slandr:test:previews-url'
const savedTest = await redis.get(TEST_KEY)
const [saved] = await query(`select link_previews, loose_previews, twitch_client_id, twitch_client_secret from instance_settings where id = 1`)

// A picture any image library reads (1 × 1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
// Another picture, for a live channel's frame that changed
const PNG2 = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#c03020' } }).png().toBuffer()
const TWITCH_ID = 'standinclientid0123456789abcd', TWITCH_SECRET = 'standinsecret9876543210zyxwvu'
let tokensGiven = 0, helixRefusals = 0, twitchRevoked = false, liveFrame = PNG
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
// Twitch's channels as the stand-in has them: live or not, marked mature or not, and the channel's labels
const TWITCH_CHANNELS = {
  kestrel_live: { id: '4401', live: { is_mature: false }, labels: [] },
  mature_live: { id: '4402', live: { is_mature: true }, labels: [] },
  labelled_off: { id: '4403', labels: ['ProfanityVulgarity', 'SexualThemes'] },
  unsure_live: { id: '4404', live: {}, labels: [] },
  nolabels_off: { id: '4405' },
  plain_off: { id: '4406', labels: ['DebatedSocialIssuesAndPolitics'] },
  flight_a: { id: '4407', labels: [] }, flight_b: { id: '4408', labels: [] }, flight_c: { id: '4409', labels: [] },
}
const twitchById = (id) => Object.entries(TWITCH_CHANNELS).find(([, c]) => c.id === id)

// ------------------------------------------------------------ the stand-in: /<host>/<path>, as the server asks it
const asked = []
const json = (res, body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const ROUTES = {
  // Steam: Portal-ish, an age-gated game, a missing one
  'store.steampowered.com': (u, res) => {
    const id = u.searchParams.get('appids')
    if (id === '620') return json(res, { 620: { success: true, data: { name: 'Portal 2', required_age: 0, is_free: false, short_description: 'The &quot;Perpetual Testing Initiative&quot; <b>expanded</b>.', header_image: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/620/header.jpg?t=1', developers: ['Valve'], price_overview: { final_formatted: '$9.99' }, release_date: { coming_soon: false, date: 'Apr 18, 2011' }, content_descriptors: { ids: [] } } } })
    if (id === '1091500') return json(res, { 1091500: { success: true, data: { name: 'Neon Alley', required_age: '18', header_image: 'https://shared.akamai.steamstatic.com/adult/header.jpg', developers: ['Studio'], content_descriptors: { ids: [1, 3] } } } })
    // An answer without its descriptors: unsure, so no picture
    if (id === '400') return json(res, { 400: { success: true, data: { name: 'Quiet Puzzle', required_age: 0, header_image: 'https://shared.akamai.steamstatic.com/unsure/header.jpg', developers: ['Studio'] } } })
    return json(res, { [id]: { success: false } })
  },
  'shared.akamai.steamstatic.com': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG) },
  'discord.com': (u, res) => {
    if (u.pathname.endsWith('/kestrel-den')) return json(res, { guild: { id: '613425648685547541', name: 'Kestrel Den', icon: '1d18823294be0ccfbcdec090c8ffcc0d', description: 'Woodworking and tools.', nsfw_level: 0 }, approximate_member_count: 1204, approximate_presence_count: 210 })
    if (u.pathname.endsWith('/after-dark')) return json(res, { guild: { id: '613425648685547542', name: 'After Dark', icon: '2d18823294be0ccfbcdec090c8ffcc0d', nsfw_level: 3 }, approximate_member_count: 10 })
    if (u.pathname.endsWith('/no-level')) return json(res, { guild: { id: '613425648685547543', name: 'No Level', icon: '3d18823294be0ccfbcdec090c8ffcc0d' }, approximate_member_count: 12 })
    return json(res, { message: 'Unknown Invite' }, 404)
  },
  'cdn.discordapp.com': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG) },
  'www.tiktok.com': (u, res) => json(res, { title: 'Rip cut, clean edge', author_name: 'Bench Notes', thumbnail_url: 'https://p16-sign-va.tiktokcdn.com/obj/abc.jpeg', html: '<script src="https://www.tiktok.com/embed.js"></script>' }),
  'p16-sign-va.tiktokcdn.com': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG) },
  'gitlab.com': (u, res) => {
    if (u.pathname === '/api/v4/projects/kestrel-tools%2Fcutlist') return json(res, { path_with_namespace: 'kestrel-tools/cutlist', description: 'Cut lists from a drawing.', star_count: 1520, forks_count: 31, avatar_url: 'https://gitlab.com/uploads/x.png' })
    return json(res, { message: '404 Project Not Found' }, 404)
  },
  // Codeberg sends its API somewhere else: never followed
  'codeberg.org': (u, res) => { res.writeHead(302, { location: '/evil.example/steal' }); res.end() },
  'evil.example': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG) },
  // Dailymotion moves within its own host (followed), and flags one video explicit
  'api.dailymotion.com': (u, res) => {
    if (u.pathname === '/video/xmove1') { res.writeHead(301, { location: `/api.dailymotion.com/video/xclean1${u.search}` }); return res.end() }
    if (u.pathname === '/video/xclean1') return json(res, { title: 'Dovetails by hand', 'owner.screenname': 'Joinery', thumbnail_480_url: 'https://s1.dmcdn.net/v/clean/x480', duration: 754, explicit: false })
    if (u.pathname === '/video/xexpl1') return json(res, { title: 'Not for work', 'owner.screenname': 'Someone', thumbnail_480_url: 'https://s1.dmcdn.net/v/expl/x480', duration: 60, explicit: true })
    if (u.pathname === '/video/xaway1') { res.writeHead(302, { location: 'http://127.0.0.1:9/elsewhere' }); return res.end() }
    if (u.pathname === '/video/xunsure1') return json(res, { title: 'Says nothing', 'owner.screenname': 'Someone', thumbnail_480_url: 'https://s1.dmcdn.net/v/unsure/x480', duration: 60 })
    // Slow at every hop: each well inside five seconds, all three not
    const slow = u.pathname.match(/^\/video\/xslow([1-3])$/)
    if (slow) {
      return void wait(2000).then(() => {
        if (slow[1] === '3') return json(res, { title: 'Slow but here', thumbnail_480_url: 'https://s1.dmcdn.net/v/slow/x480', explicit: false })
        res.writeHead(301, { location: `/api.dailymotion.com/video/xslow${Number(slow[1]) + 1}${u.search}` }); res.end()
      })
    }
    return json(res, {}, 404)
  },
  's1.dmcdn.net': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG) },
  // Mixcloud names a picture on another host: not taken
  'app.mixcloud.com': (u, res) => json(res, { title: 'Shop radio', author_name: 'Kestrel', thumbnail_url: 'https://evil.example/cover.png' }),
  // Loom's picture host sends the picture elsewhere: not followed
  'www.loom.com': (u, res) => json(res, { title: 'Sharpening walkthrough', thumbnail_url: 'https://cdn.loom.com/sessions/thumbnails/a.jpg', duration: 21 }),
  'cdn.loom.com': (u, res) => { res.writeHead(302, { location: '/evil.example/b.png' }); res.end() },
  // Pinterest refuses servers (rate limits, Cloudflare): a plain link
  'www.pinterest.com': (u, res) => { res.writeHead(429, { 'content-type': 'text/html' }); res.end('<html>slow down</html>') },
  // The looser list
  'www.reddit.com': (u, res) => json(res, { title: 'Is this a good impact driver?', author_name: 'Dudozera1', html: '<blockquote class="reddit-embed-bq">\n<a href="https://www.reddit.com/r/tools/comments/1bfdx1y/">Is this a good impact driver?</a><br> by\n<a href="https://www.reddit.com/user/Dudozera1/">u/Dudozera1</a> in\n<a href="https://www.reddit.com/r/tools/">tools</a>\n</blockquote>\n<script async src="https://embed.reddit.com/widgets.js"></script>' }),
  'publish.x.com': (u, res) => json(res, {
    author_name: 'Bench\u202Etxet Notes', thumbnail_url: 'https://pbs.twimg.com/media/abc.jpg',
    html: '<blockquote class="twitter-tweet"><script>alert(1)</script><img src=x onerror="alert(2)"><p lang="en" dir="ltr">Glue-up day &lt;b&gt;three&lt;/b&gt; &amp; counting &#x1F528;\u202E</p>&mdash; Bench Notes (@benchnotes) <a href="https://x.com/benchnotes/status/1">October 1, 2026</a><iframe src="https://evil.example/x"></iframe><style>body{display:none}</style><!-- <script>alert(3)</script> --></blockquote><scr',
  }),
  'pbs.twimg.com': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG) },
  // Twitch: a token for the stand-in app only, and Helix for it
  // Twitch's token: by client credentials in a form body (a little slow, so previews asking at once overlap)
  'id.twitch.tv': async (u, res, req, body) => {
    await wait(300)
    const form = new URLSearchParams(body)
    if (req.method !== 'POST' || !/^application\/x-www-form-urlencoded/.test(req.headers['content-type'] ?? '') || form.get('grant_type') !== 'client_credentials') return json(res, { message: 'bad request' }, 400)
    if (form.get('client_id') !== TWITCH_ID || form.get('client_secret') !== TWITCH_SECRET || twitchRevoked) return json(res, { status: 403, message: 'invalid client secret' }, 403)
    tokensGiven++
    return json(res, { access_token: `standintoken${tokensGiven}abcdef`, expires_in: 5000000, token_type: 'bearer' })
  },
  'api.twitch.tv': (u, res, req) => {
    if (twitchRevoked || req.headers['client-id'] !== TWITCH_ID || !/^Bearer standintoken\d+abcdef$/.test(req.headers.authorization ?? '')) return json(res, { message: 'unauthorized' }, 401)
    // The first Helix call after the token is refused once: a new token is asked for
    if (u.pathname === '/helix/clips' && helixRefusals === 0) { helixRefusals++; return json(res, { message: 'invalid token' }, 401) }
    if (u.pathname === '/helix/users') {
      const login = u.searchParams.get('login'), c = TWITCH_CHANNELS[login]
      return json(res, { data: c ? [{ id: c.id, login, display_name: login === 'kestrel_live' ? 'Kestrel_Live' : login, description: 'Building things.', offline_image_url: `https://static-cdn.jtvnw.net/jtv_user_pictures/${login}-offline.png`, profile_image_url: 'https://static-cdn.jtvnw.net/jtv_user_pictures/p.png' }] : [] })
    }
    if (u.pathname === '/helix/streams') {
      const [login, c] = twitchById(u.searchParams.get('user_id')) ?? []
      return json(res, { data: c?.live ? [{ type: 'live', title: login === 'kestrel_live' ? 'Building a workbench, day 2' : `${login} live`, game_name: 'Makers & Crafting', viewer_count: 1240, thumbnail_url: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-{width}x{height}.jpg`, ...c.live }] : [] })
    }
    if (u.pathname === '/helix/channels') {
      const [login, c] = twitchById(u.searchParams.get('broadcaster_id')) ?? []
      return json(res, { data: c ? [{ broadcaster_id: c.id, broadcaster_login: login, title: `${login} channel`, game_name: 'Makers & Crafting', ...(c.labels && { content_classification_labels: c.labels }) }] : [] })
    }
    if (u.pathname === '/helix/clips') {
      const labelled = u.searchParams.get('id') === 'LabelledClip'
      return json(res, { data: [{ title: labelled ? 'Behind the label' : 'The glue-up', broadcaster_id: labelled ? '4403' : '4401', broadcaster_name: 'Kestrel_Live', thumbnail_url: `https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/${labelled ? 'l' : 'c'}.jpg`, view_count: 1, duration: 28.5 }] })
    }
    return json(res, { data: [] })
  },
  'static-cdn.jtvnw.net': (u, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(u.pathname.startsWith('/previews-ttv/live_user_kestrel_live') ? liveFrame : PNG) },
}
const standIn = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const [, host, ...rest] = u.pathname.split('/')
  const site = new URL(`http://${host}/${rest.join('/')}${u.search}`)
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks).toString('utf8')
  asked.push({ host, path: site.pathname, search: site.search, method: req.method, body, url: `${host}${site.pathname}${site.search}` })
  const route = ROUTES[host]
  if (!route) return json(res, { error: 'no such host' }, 404)
  route(site, res, req, body)
})
await new Promise((r) => standIn.listen(0, '127.0.0.1', r))
const askedOf = (host) => asked.filter((a) => a.host === host)

const LINKS = {
  steam: 'https://store.steampowered.com/app/620/Portal_2/', steamAdult: 'https://store.steampowered.com/app/1091500', steamGone: 'https://store.steampowered.com/app/7', steamUnsure: 'https://store.steampowered.com/app/400',
  invite: 'https://discord.gg/kestrel-den', nsfwInvite: 'https://discord.com/invite/after-dark', noLevelInvite: 'https://discord.gg/no-level',
  dmUnsure: 'https://www.dailymotion.com/video/xunsure1', dmSlow: 'https://dai.ly/xslow1', labelledClip: 'https://clips.twitch.tv/LabelledClip',
  tiktok: 'https://www.tiktok.com/@benchnotes/video/7300000000000000001', gitlab: 'https://gitlab.com/kestrel-tools/cutlist.git',
  codeberg: 'https://codeberg.org/kestrel/cutlist', dmMove: 'https://dai.ly/xmove1', dmExplicit: 'https://www.dailymotion.com/video/xexpl1', dmAway: 'https://dai.ly/xaway1',
  mixcloud: 'https://www.mixcloud.com/kestrel/shop-radio/', loom: 'https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184', pinterest: 'https://www.pinterest.com/pin/99360735500167749/',
  reddit: 'https://old.reddit.com/r/tools/comments/1bfdx1y/is_this_good/', x: 'https://twitter.com/benchnotes/status/1790000000000000001',
  twitch: 'https://www.twitch.tv/Kestrel_Live', clip: 'https://clips.twitch.tv/GlueUpClip', map: 'https://www.openstreetmap.org/?mlat=43.615&mlon=-116.2023#map=15/43.615/-116.2023',
}
const CANONICAL = [
  'https://store.steampowered.com/app/620', 'https://store.steampowered.com/app/1091500', 'https://store.steampowered.com/app/7', 'https://discord.gg/kestrel-den', 'https://discord.gg/after-dark',
  'https://www.tiktok.com/@benchnotes/video/7300000000000000001', 'https://gitlab.com/kestrel-tools/cutlist', 'https://codeberg.org/kestrel/cutlist',
  'https://www.dailymotion.com/video/xmove1', 'https://www.dailymotion.com/video/xexpl1', 'https://www.dailymotion.com/video/xaway1', 'https://www.mixcloud.com/kestrel/shop-radio/',
  'https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184', 'https://www.pinterest.com/pin/99360735500167749/', 'https://www.reddit.com/r/tools/comments/1bfdx1y/',
  'https://x.com/benchnotes/status/1790000000000000001', 'https://www.twitch.tv/kestrel_live', 'https://clips.twitch.tv/GlueUpClip',
  'https://www.openstreetmap.org/?mlat=43.615&mlon=-116.2023#map=15/43.615/-116.2023',
  'https://store.steampowered.com/app/400', 'https://discord.gg/no-level', 'https://www.dailymotion.com/video/xunsure1', 'https://www.dailymotion.com/video/xslow1', 'https://clips.twitch.tv/LabelledClip',
  ...Object.keys(TWITCH_CHANNELS).filter((c) => c !== 'kestrel_live').map((c) => `https://www.twitch.tv/${c}`),
]
const forget = () => query(`delete from link_previews where url = any($1)`, [CANONICAL])

const users = [], made = []
try {
  await forget()
  await redis.set(TEST_KEY, `http://127.0.0.1:${standIn.address().port}`)
  await query(`update instance_settings set link_previews = true, loose_previews = false, twitch_client_id = null, twitch_client_secret = null where id = 1`)
  const A = await signUp(P, 'admin', 'Preview Admin'), M = await signUp(P, 'member', 'Preview Member')
  users.push(A, M)
  await setRank(A.id, 'admin')
  // Asked as the app asks (0.10.0, S26): with the message that carries the link, one M posted in a server M is in
  const { server: { id: serverId }, defaultChannelId: channelId } = (await http(A.cookie, 'POST', '/api/servers', { name: 'Preview Sites' })).json
  made.push(serverId)
  await joinByInvite(A, serverId, M)
  const post = async (url) => (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3) returning id`, [channelId, M.id, url]))[0].id
  const ask = async (url) => http(M.cookie, 'GET', `/api/link-previews?url=${encodeURIComponent(url)}&messageId=${await post(url)}`)

  // ------------------------------------------------------------ the trusted list, at each site's fixed address
  const steam = await ask(LINKS.steam)
  check('Steam: a card from its store API', [200, 'Steam', 'trusted', 'Portal 2', 'Valve', '$9.99 · Apr 18, 2011'], [steam.status, steam.json?.preview?.site, steam.json?.preview?.list, steam.json?.preview?.title, steam.json?.preview?.author, steam.json?.preview?.detail])
  check('…asked at its fixed address with the id only', ['/api/appdetails?appids=620&l=english'], askedOf('store.steampowered.com').map((a) => `${a.path}${a.search}`))
  check('…its description as plain text', 'The "Perpetual Testing Initiative" expanded.', steam.json?.preview?.description)
  check('…its picture from its own image host, ours now, its address versioned by the picture', [true, ['/store_item_assets/steam/apps/620/header.jpg']], [/^\/api\/link-previews\/[0-9a-f]{40}\.webp\?v=[0-9a-f]{12}$/.test(steam.json?.preview?.thumbnailUrl ?? ''), askedOf('shared.akamai.steamstatic.com').map((a) => a.path)])
  const thumb = await fetch(`${BASE}${steam.json?.preview?.thumbnailUrl}`, { headers: { cookie: M.cookie, origin: ORIGIN } })
  check('…served by Slandr as WebP', [200, 'image/webp'], [thumb.status, thumb.headers.get('content-type')])
  const adult = await ask(LINKS.steamAdult)
  check('an age-gated game: the card, without its picture, never fetched', [200, 'Neon Alley', null, 1], [adult.status, adult.json?.preview?.title, adult.json?.preview?.thumbnailUrl, askedOf('shared.akamai.steamstatic.com').length])
  check('a game Steam doesn’t have: a plain link', 404, (await ask(LINKS.steamGone)).status)
  const steamUnsure = await ask(LINKS.steamUnsure)
  check('a game whose answer lacks its content descriptors: unsure, so no picture, never fetched', [200, 'Quiet Puzzle', null, 0], [steamUnsure.status, steamUnsure.json?.preview?.title, steamUnsure.json?.preview?.thumbnailUrl, askedOf('shared.akamai.steamstatic.com').filter((a) => a.path.startsWith('/unsure/')).length])

  const invite = await ask(LINKS.invite)
  check('a Discord invite: the server’s name, its members and its icon', [200, 'Kestrel Den', '1,204 members · 210 online', true], [invite.status, invite.json?.preview?.title, invite.json?.preview?.detail, !!invite.json?.preview?.thumbnailUrl])
  check('…asked of Discord’s API with the code only', ['/api/v10/invites/kestrel-den?with_counts=true'], askedOf('discord.com').map((a) => `${a.path}${a.search}`))
  const nsfw = await ask(LINKS.nsfwInvite)
  check('an invite to a server marked not safe for work: no picture, never fetched', [200, 'After Dark', null, ['/icons/613425648685547541/1d18823294be0ccfbcdec090c8ffcc0d.png']], [nsfw.status, nsfw.json?.preview?.title, nsfw.json?.preview?.thumbnailUrl, askedOf('cdn.discordapp.com').map((a) => a.path)])
  const noLevel = await ask(LINKS.noLevelInvite)
  check('an invite whose answer lacks nsfw_level: unsure, so no picture, never fetched', [200, 'No Level', null, 1], [noLevel.status, noLevel.json?.preview?.title, noLevel.json?.preview?.thumbnailUrl, askedOf('cdn.discordapp.com').length])

  const tiktok = await ask(LINKS.tiktok)
  check('TikTok: its oEmbed for the canonical address, its own player, tall', [200, 'Rip cut, clean edge', 'https://www.tiktok.com/player/v1/7300000000000000001?autoplay=1&rel=0', 'tall', true],
    [tiktok.status, tiktok.json?.preview?.title, tiktok.json?.preview?.player, tiktok.json?.preview?.playerSize, !!tiktok.json?.preview?.thumbnailUrl])
  check('…asked once, at www.tiktok.com/oembed', [`/oembed?url=${encodeURIComponent('https://www.tiktok.com/@benchnotes/video/7300000000000000001')}`], askedOf('www.tiktok.com').map((a) => `${a.path}${a.search}`))
  const gitlab = await ask(LINKS.gitlab)
  check('GitLab: a repository card like GitHub’s, from its API', [200, 'kestrel-tools/cutlist', 'Cut lists from a drawing.', '★ 1.5k · 31 forks', null], [gitlab.status, gitlab.json?.preview?.title, gitlab.json?.preview?.description, gitlab.json?.preview?.detail, gitlab.json?.preview?.thumbnailUrl])
  check('…asked for the project by its path', ['/api/v4/projects/kestrel-tools%2Fcutlist'], askedOf('gitlab.com').map((a) => a.path))

  // ------------------------------------------------------------ redirects and pictures kept to the site's hosts
  check('a redirect to another host: a plain link, and that host never asked', [404, 0], [(await ask(LINKS.codeberg)).status, askedOf('evil.example').length])
  const moved = await ask(LINKS.dmMove)
  check('a redirect within the site’s own host is followed', [200, 'Dovetails by hand', 'Joinery', true, 754], [moved.status, moved.json?.preview?.title, moved.json?.preview?.author, !!moved.json?.preview?.thumbnailUrl, moved.json?.preview?.duration])
  check('…from Dailymotion’s API with the id and fixed fields', ['/video/xmove1', '/video/xclean1'], askedOf('api.dailymotion.com').map((a) => a.path))
  const explicit = await ask(LINKS.dmExplicit)
  check('a video Dailymotion flags explicit: no picture, never fetched', [200, null, ['/v/clean/x480']], [explicit.status, explicit.json?.preview?.thumbnailUrl, askedOf('s1.dmcdn.net').map((a) => a.path)])
  check('a redirect to plain http on another port: a plain link', 404, (await ask(LINKS.dmAway)).status)
  const dmUnsure = await ask(LINKS.dmUnsure)
  check('a video whose answer lacks explicit: unsure, so no picture, never fetched', [200, 'Says nothing', null, 0], [dmUnsure.status, dmUnsure.json?.preview?.title, dmUnsure.json?.preview?.thumbnailUrl, askedOf('s1.dmcdn.net').filter((a) => a.path.startsWith('/v/unsure/')).length])
  const slowStart = Date.now()
  const slow = await ask(LINKS.dmSlow)
  const slowTook = Date.now() - slowStart
  check('one deadline for a whole preview: three hops of two seconds each give up at five, a plain link', [404, true, ['/video/xslow1', '/video/xslow2', '/video/xslow3']], [slow.status, slowTook >= 4500 && slowTook < 5900 || slowTook, askedOf('api.dailymotion.com').map((a) => a.path).filter((p) => p.startsWith('/video/xslow'))])
  const mix = await ask(LINKS.mixcloud)
  check('a picture named on another host: the card without it, that host never asked', [200, 'Shop radio', null, 0], [mix.status, mix.json?.preview?.title, mix.json?.preview?.thumbnailUrl, askedOf('evil.example').length])
  const loom = await ask(LINKS.loom)
  check('a picture that redirects off its image host: the card without it', [200, 'Sharpening walkthrough', null, 0, 1], [loom.status, loom.json?.preview?.title, loom.json?.preview?.thumbnailUrl, askedOf('evil.example').length, askedOf('cdn.loom.com').length])

  // ------------------------------------------------------------ a site that refuses servers
  check('a site that refuses servers: a plain link', 404, (await ask(LINKS.pinterest)).status)
  check('…and not asked again for an hour', [404, 1], [(await ask(LINKS.pinterest)).status, askedOf('www.pinterest.com').length])

  // ------------------------------------------------------------ OpenStreetMap: nothing asked, a map on click
  const before = asked.length
  const map = await ask(LINKS.map)
  check('OpenStreetMap: a pin, with the map only as a player, and nobody asked', [200, 'A pin on the map', '43.6150° N, 116.2023° W', 320, true, before],
    [map.status, map.json?.preview?.title, map.json?.preview?.description, map.json?.preview?.playerSize, /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=[-0-9.,]+&layer=mapnik&marker=43\.615,-116\.2023$/.test(map.json?.preview?.player ?? ''), asked.length])

  // ------------------------------------------------------------ the looser list: off until an Admin turns it on
  const [column] = await query(`select column_default from information_schema.columns where table_name = 'instance_settings' and column_name = 'loose_previews'`)
  check('the looser list is off on a new instance', 'false', column?.column_default)
  check('…and says so in the instance’s public info', false, (await http(null, 'GET', '/api/instance')).json?.instance?.loosePreviews)
  check('off: Reddit and X are plain links, and neither is asked', [404, 404, 0, 0], [(await ask(LINKS.reddit)).status, (await ask(LINKS.x)).status, askedOf('www.reddit.com').length, askedOf('publish.x.com').length])
  check('a member can’t turn it on', 403, (await http(M.cookie, 'PATCH', '/api/instance', { loosePreviews: true })).status)
  const turned = await http(A.cookie, 'PATCH', '/api/instance', { loosePreviews: true })
  check('an Admin turns it on', [200, true], [turned.status, turned.json?.instance?.loosePreviews])
  const reddit = await ask(LINKS.reddit)
  check('Reddit: the title and who posted it, on the looser list, without the title twice', [200, 'looser', 'Is this a good impact driver?', 'Dudozera1', 'by\nu/Dudozera1 in\ntools'],
    [reddit.status, reddit.json?.preview?.list, reddit.json?.preview?.title, reddit.json?.preview?.author, reddit.json?.preview?.text])
  check('…asked at its oEmbed for the canonical address', [`/oembed?url=${encodeURIComponent('https://www.reddit.com/r/tools/comments/1bfdx1y/')}`], askedOf('www.reddit.com').map((a) => `${a.path}${a.search}`))
  const x = await ask(LINKS.x)
  const text = x.json?.preview?.text ?? ''
  check('X: a hostile html reduced to plain text', 'Glue-up day <b>three</b> & counting 🔨\n— Bench Notes (@benchnotes) October 1, 2026', text)
  check('…no script, handler, frame, style or comment survives, nor a mark that turns text around', [false, false, false, false, false, false],
    [/script/i.test(text), /onerror/i.test(text), /iframe|evil\.example/i.test(text), /display:none/.test(text), /alert/.test(text), /[\u202a-\u202e\u2066-\u2069]/.test(`${text}${x.json?.preview?.title}`)])
  check('…the title from whose post it is (the name said once), and its picture still Slandr’s (held back by the app)', ['Benchtxet Notes on X', null, true, 'looser'], [x.json?.preview?.title, x.json?.preview?.author, !!x.json?.preview?.thumbnailUrl, x.json?.preview?.list])
  check('…asked at publish.x.com with the script left out', [`/oembed?omit_script=1&dnt=true&url=${encodeURIComponent('https://x.com/benchnotes/status/1790000000000000001')}`], askedOf('publish.x.com').map((a) => `${a.path}${a.search}`))
  const loosePicture = () => fetch(`${BASE}${x.json?.preview?.thumbnailUrl}`, { headers: { cookie: M.cookie, origin: ORIGIN } }).then((r) => r.status)
  check('…its picture named as the looser list’s, and served while the list is on', [true, 200], [/^\/api\/link-previews\/loose-[0-9a-f]{40}\.webp\?v=[0-9a-f]{12}$/.test(x.json?.preview?.thumbnailUrl ?? ''), await loosePicture()])
  await http(A.cookie, 'PATCH', '/api/instance', { loosePreviews: false })
  check('turned off again: a plain link, even cached', 404, (await ask(LINKS.reddit)).status)
  check('…and the picture fetched while it was on isn’t served', 404, await loosePicture())
  check('…while a trusted site’s picture still is', 200, (await fetch(`${BASE}${steam.json?.preview?.thumbnailUrl}`, { headers: { cookie: M.cookie, origin: ORIGIN } })).status)
  const [settingsAudit] = await query(`select details from audit_log where actor_id = $1 and action = 'instance.settings' order by created_at desc limit 1`, [A.id])
  check('…in the audit log', false, settingsAudit?.details?.loosePreviews)

  // ------------------------------------------------------------ Twitch: the Admin's app
  check('Twitch without an app: a plain link, Twitch never asked', [404, 0, 0], [(await ask(LINKS.twitch)).status, askedOf('id.twitch.tv').length, askedOf('api.twitch.tv').length])
  check('only Manage access sees or sets it', [403, 403], [(await http(M.cookie, 'GET', '/api/instance/twitch')).status, (await http(M.cookie, 'PUT', '/api/instance/twitch', { clientId: TWITCH_ID, clientSecret: TWITCH_SECRET })).status])
  check('…off to begin with', { twitch: false, refused: false }, (await http(A.cookie, 'GET', '/api/instance/twitch')).json)
  check('a pair that isn’t one: 400, Twitch not asked', [400, 400, 0], [(await http(A.cookie, 'PUT', '/api/instance/twitch', { clientId: 'short', clientSecret: TWITCH_SECRET })).status, (await http(A.cookie, 'PUT', '/api/instance/twitch', {})).status, askedOf('id.twitch.tv').length])
  const refused = await http(A.cookie, 'PUT', '/api/instance/twitch', { clientId: TWITCH_ID, clientSecret: 'wrongsecret0000000000000000000' })
  const [afterRefusal] = await query(`select twitch_client_id, twitch_client_secret from instance_settings where id = 1`)
  check('a pair Twitch refuses: 400, nothing kept', [400, 'Twitch refused those. Check both were copied whole, and that the secret is the newest one.', null, null], [refused.status, refused.json?.message, afterRefusal.twitch_client_id, afterRefusal.twitch_client_secret])
  const set = await http(A.cookie, 'PUT', '/api/instance/twitch', { clientId: ` ${TWITCH_ID} `, clientSecret: TWITCH_SECRET })
  const [kept] = await query(`select twitch_client_id, twitch_client_secret from instance_settings where id = 1`)
  check('a pair Twitch takes: kept, the secret sealed', [200, { twitch: true, refused: false }, TWITCH_ID, false, true], [set.status, set.json, kept.twitch_client_id, (kept.twitch_client_secret ?? '').includes(TWITCH_SECRET), (kept.twitch_client_secret ?? '').length > 40])
  const tokenAsks = askedOf('id.twitch.tv')
  check('the secret goes in a form body, never in the address', [true, false, true], [tokenAsks.length > 0, tokenAsks.some((a) => a.search.includes(TWITCH_SECRET) || a.search.includes('client_secret')), tokenAsks.every((a) => a.search === '' && a.method === 'POST')])
  check('…the body carrying the pair and the grant', true, new URLSearchParams(tokenAsks.at(-1)?.body ?? '').get('client_secret') === TWITCH_SECRET && new URLSearchParams(tokenAsks.at(-1)?.body ?? '').get('grant_type') === 'client_credentials')
  const looked = await http(A.cookie, 'GET', '/api/instance/twitch')
  const pub = await http(A.cookie, 'GET', '/api/instance')
  check('never returned: not to the Admin, not in the public info', [{ twitch: true, refused: false }, false, false], [looked.json, JSON.stringify(pub.json).includes(TWITCH_ID), JSON.stringify(pub.json).includes(TWITCH_SECRET)])
  const live = await ask(LINKS.twitch)
  const p = live.json?.preview
  check('Twitch, with the app: a live channel, its title and the people watching', [200, 'live', 'Building a workbench, day 2', 'Kestrel_Live', '1.2k watching · Makers & Crafting', 'video', true],
    [live.status, p?.state, p?.title, p?.author, p?.detail, p?.playerSize, !!p?.thumbnailUrl])
  check('…its player told this instance’s host is its parent', 'https://player.twitch.tv/?channel=kestrel_live&parent=localhost&autoplay=true', p?.player)
  check('…its token by client credentials, then Helix with the app’s id and the token', [['POST'], ['/helix/users', '/helix/streams', '/helix/channels']], [askedOf('id.twitch.tv').filter((a) => a.body.includes(TWITCH_ID)).slice(-1).map((a) => a.method), askedOf('api.twitch.tv').map((a) => a.path)])
  check('…the live picture asked at 640 × 360', ['/previews-ttv/live_user_kestrel_live-640x360.jpg'], askedOf('static-cdn.jtvnw.net').map((a) => a.path))
  const tokensBefore = tokensGiven
  const clip = await ask(LINKS.clip)
  check('a clip: Twitch’s refused token replaced once, then the clip, its picture shown (its channel has no adult label)', [200, 'The glue-up', 'Clip · 1 view', 'https://clips.twitch.tv/embed?clip=GlueUpClip&parent=localhost&autoplay=true', tokensBefore + 1, true],
    [clip.status, clip.json?.preview?.title, clip.json?.preview?.detail, clip.json?.preview?.player, tokensGiven, !!clip.json?.preview?.thumbnailUrl])

  // Twitch's adult flags, and when unsure, hide
  const tw = async (login) => (await ask(`https://www.twitch.tv/${login}`)).json?.preview
  const framesBefore = askedOf('static-cdn.jtvnw.net').length
  const mature = await tw('mature_live')
  check('a live stream marked for mature audiences: the card, no picture, never fetched', ['live', 'mature_live live', null], [mature?.state, mature?.title, mature?.thumbnailUrl])
  const labelled = await tw('labelled_off')
  check('a channel labelled with sexual themes: its offline banner hidden', ['labelled_off channel', null], [labelled?.title, labelled?.thumbnailUrl])
  const labelledClip = (await ask(LINKS.labelledClip)).json?.preview
  check('…and its clips', ['Behind the label', null], [labelledClip?.title, labelledClip?.thumbnailUrl])
  const unsureLive = await tw('unsure_live'), noLabels = await tw('nolabels_off')
  check('a live stream that doesn’t say whether it’s mature, a channel without its labels: unsure, so no picture', [['live', null], ['nolabels_off channel', null]], [[unsureLive?.state, unsureLive?.thumbnailUrl], [noLabels?.title, noLabels?.thumbnailUrl]])
  check('…none of those pictures fetched', framesBefore, askedOf('static-cdn.jtvnw.net').length)
  const plain = await tw('plain_off')
  check('a channel labelled only with politics: its banner shows', [true, ['/jtv_user_pictures/plain_off-offline.png']], [!!plain?.thumbnailUrl, askedOf('static-cdn.jtvnw.net').slice(framesBefore).map((a) => a.path)])

  // A live picture's address changes with the picture, and only then
  const v = (u) => new URL(u ?? '/', 'http://x').searchParams.get('v')
  const age = () => query(`update link_previews set fetched_at = now() - interval '11 minutes' where url = 'https://www.twitch.tv/kestrel_live'`)
  await age()
  const same = (await ask(LINKS.twitch)).json?.preview
  check('a live channel asked again with the same frame: the same picture address', p?.thumbnailUrl, same?.thumbnailUrl)
  liveFrame = PNG2
  await age()
  const next = (await ask(LINKS.twitch)).json?.preview
  check('…with a new frame: a new address (the old one stays cached as it was), the name the same', [true, true], [v(next?.thumbnailUrl) !== v(p?.thumbnailUrl), next?.thumbnailUrl?.split('?')[0] === p?.thumbnailUrl?.split('?')[0]])
  const fresh = await fetch(`${BASE}${next?.thumbnailUrl}`, { headers: { cookie: M.cookie, origin: ORIGIN } })
  check('…served whole, cached a week', [200, 'private, max-age=604800'], [fresh.status, fresh.headers.get('cache-control')])
  check('a Twitch card is kept by the browser no longer than the server keeps it', 'private, max-age=600', (await fetch(`${BASE}/api/link-previews?url=${encodeURIComponent(LINKS.twitch)}&messageId=${await post(LINKS.twitch)}`, { headers: { cookie: M.cookie, origin: ORIGIN } })).headers.get('cache-control'))

  // A pair Twitch stops taking (a new secret made at dev.twitch.tv): remembered, and said in Instance admin
  twitchRevoked = true
  const tokensAtRevoke = askedOf('id.twitch.tv').length
  check('Twitch stops taking the saved pair: a new link is a plain link', 404, (await ask('https://www.twitch.tv/flight_a')).status)
  check('…after one token request that Twitch refused', tokensAtRevoke + 1, askedOf('id.twitch.tv').length)
  check('…remembered: more links ask Twitch nothing', [404, 404, tokensAtRevoke + 1], [(await ask('https://www.twitch.tv/flight_b')).status, (await ask('https://www.twitch.tv/flight_c')).status, askedOf('id.twitch.tv').length])
  check('…and Instance admin is told', { twitch: true, refused: true }, (await http(A.cookie, 'GET', '/api/instance/twitch')).json)
  twitchRevoked = false
  const again = await http(A.cookie, 'PUT', '/api/instance/twitch', { clientId: TWITCH_ID, clientSecret: TWITCH_SECRET })
  check('saving the pair again asks Twitch again, and it works', [200, { twitch: true, refused: false }, { twitch: true, refused: false }], [again.status, again.json, (await http(A.cookie, 'GET', '/api/instance/twitch')).json])

  // Previews asking at once share one token request
  const tokensAtFlight = askedOf('id.twitch.tv').length
  const flights = await Promise.all(['flight_a', 'flight_b', 'flight_c'].map((c) => ask(`https://www.twitch.tv/${c}`)))
  check('three Twitch links asked at once: three cards, one token request', [[200, 200, 200], tokensAtFlight + 1], [flights.map((f) => f.status), askedOf('id.twitch.tv').length])
  const [twitchAudit] = await query(`select action, details from audit_log where actor_id = $1 and action like 'instance.twitch.%' order by created_at desc limit 1`, [A.id])
  check('setting it up is in the audit log, without the pair', ['instance.twitch.on', false], [twitchAudit?.action, JSON.stringify(twitchAudit?.details ?? {}).includes(TWITCH_SECRET) || JSON.stringify(twitchAudit?.details ?? {}).includes(TWITCH_ID)])
  check('turned off', [200, { twitch: false, refused: false }], [(await http(A.cookie, 'PUT', '/api/instance/twitch', { clientId: null })).status, (await http(A.cookie, 'GET', '/api/instance/twitch')).json])
  check('…Twitch links are plain links again, even cached', 404, (await ask(LINKS.twitch)).status)
  const [cleared] = await query(`select twitch_client_id, twitch_client_secret from instance_settings where id = 1`)
  check('…and the pair is gone', [null, null], [cleared.twitch_client_id, cleared.twitch_client_secret])

  // ------------------------------------------------------------ never anything the matcher didn't make
  const n = asked.length
  for (const u of ['https://example.com/a', 'https://store.steampowered.com.evil.example/app/620', 'https://discord.gg/a/b', 'http://127.0.0.1:3000/api/instance']) await ask(u)
  check('links to anything else: the stand-in never asked', n, asked.length)
  check('every request went to a site’s own fixed host', [], asked.filter((a) => !Object.keys(ROUTES).includes(a.host) || a.host === 'evil.example').map((a) => a.url))
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  await forget()
  await query(`update instance_settings set link_previews = $1, loose_previews = $2, twitch_client_id = $3, twitch_client_secret = $4 where id = 1`,
    [saved.link_previews, saved.loose_previews, saved.twitch_client_id, saved.twitch_client_secret])
  if (savedTest) await redis.set(TEST_KEY, savedTest); else await redis.del(TEST_KEY)
  redis.disconnect()
  standIn.close()
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u)
}
await finish()
