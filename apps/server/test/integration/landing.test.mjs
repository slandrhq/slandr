// 0.9.10: the instance's front page and a public server's page as plain
// HTML (the API's /landing and /s/<slug>, which nginx serves a signed-out
// visitor at / and /s/), the sitemap, and the hidden invite a public
// server's page sends a stranger through.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, BASE, ORIGIN, PASSWORD, checkAnswer } from './helpers.mjs'

const P = 'it-landing'
await cleanupLeftovers(P)
const users = [], made = []
const get = async (path, headers = {}) => { const r = await fetch(`${BASE}${path}`, { headers: { origin: ORIGIN, ...headers } }); return { status: r.status, type: r.headers.get('content-type') ?? '', text: await r.text() } }
// A press on a page's button (0.9.19): where it sends the browser
const press = async (path) => { const r = await fetch(`${BASE}${path}`, { redirect: 'manual' }); return [r.status, r.headers.get('location')] }
const [before] = await query(`select public_servers, landing_page, about, open_registration from instance_settings where id = 1`)
await query(`update instance_settings set public_servers = true, landing_page = true, about = $1, open_registration = false where id = 1`, ['# Welcome to the neighbourhood\n\nA place for the **Kestrel** neighbourhood: its makers, gardeners and readers.\n\n- Be kind\n- Clean up'])
try {
  const A = await signUp(P, 'a', 'Ada Admin')
  users.push(A)
  await setRank(A.id, 'admin')
  check('no public server: no front page, and the app takes the address', 404, (await get('/landing')).status)
  check('…nor a sitemap; robots says so', [404, true], [(await get('/sitemap.xml')).status, /Disallow: \/\n/.test((await get('/robots.txt')).text)])

  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Garden Club' })).json.server.id
  made.push(serverId)
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}`, { description: 'Plots, seeds & the Saturday work parties.' })
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/invites/vanity`, { slug: `garden-${Date.now().toString(36)}` })
  const slug = (await http(A.cookie, 'GET', `/api/servers/${serverId}/invites/vanity`)).json.vanity.slug
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })

  const landing = await get('/landing')
  check('the front page: HTML with the instance’s name, its About as HTML, and the server’s card', [200, true, true, true, true, true],
    [landing.status, /text\/html/.test(landing.type), landing.text.includes('<h2>Welcome to the neighbourhood</h2>'), landing.text.includes('<strong>Kestrel</strong>'), landing.text.includes('Garden Club'), landing.text.includes(`href="/s/${slug}"`)])
  check('…with a description and a preview image for link previews, and nothing that runs (its one script element is JSON-LD, 0.9.18)', [true, true, false, true],
    [/<meta name="description" content="A place for the Kestrel neighbourhood/.test(landing.text), /og:image" content="http[^"]+\/icon-512\.png"/.test(landing.text), /<script(?! type="application\/ld\+json")/.test(landing.text), landing.text.includes('&amp;') || !landing.text.includes('&')])
  check('…escapes what people wrote', true, landing.text.includes('Plots, seeds &amp; the Saturday work parties.'))
  check('…offers Sign in and, with registration closed, no Create an account', [true, false], [landing.text.includes('href="/login"'), landing.text.includes('/register')])
  const page = await get(`/s/${slug}`)
  const [invite] = await query(`select code from invites where server_id = $1 and public_join = true`, [serverId])
  check('the server’s page by its own word: name, members, description, and Join (through the press link, 0.9.19)', [200, true, true, true, true],
    [page.status, page.text.includes(`<title>Garden Club on `), /1 member/.test(page.text), page.text.includes('Plots, seeds &amp;'), page.text.includes(`href="/api/public/press/join/${slug}" rel="nofollow">Join Garden Club</a>`)])
  // The page pressed on rides in the address (0.9.19, account.created's `from`): the server's id
  check('…which sends the browser on through its hidden invite, the server’s id in the address', [303, `/i/${invite?.code}?from=${serverId}`], await press(`/api/public/press/join/${slug}`))
  check('…by its id too, and a word nobody has goes back to the page’s address', [[303, `/i/${invite?.code}?from=${serverId}`], [303, '/s/nope-nope']],
    [await press(`/api/public/press/join/${serverId}`), await press('/api/public/press/join/nope-nope')])
  // With registration open: Create an account in the top bar goes through its press link, from either page
  await query(`update instance_settings set open_registration = true where id = 1`)
  check('registration open: Create an account through the press link, saying which page', [true, true],
    [(await get('/landing')).text.includes('href="/api/public/press/register?from=front" rel="nofollow">Create an account</a>'), (await get(`/s/${slug}`)).text.includes(`href="/api/public/press/register?from=${slug}" rel="nofollow">Create an account</a>`)])
  check('…which sends the browser on to /register, the page in the address (the server by its id)', [[303, '/register?from=front'], [303, `/register?from=${serverId}`], [303, '/register']],
    [await press('/api/public/press/register?from=front'), await press(`/api/public/press/register?from=${slug}`), await press('/api/public/press/register?from=nothing-here')])
  check('Look inside stays a plain link', true, (await get('/landing')).text.includes(`<a class="b" href="/s/${slug}">Look inside</a>`))
  await query(`update instance_settings set open_registration = false where id = 1`)
  check('…and by its id', 200, (await get(`/s/${serverId}`)).status)
  check('a word nobody has', 404, (await get('/s/nope-nope')).status)
  check('the sitemap lists both pages', [200, true, true], (({ status, text }) => [status, text.includes(`/s/${slug}</loc>`), /<loc>http[^<]+\/<\/loc>/.test(text)])(await get('/sitemap.xml')))
  check('robots points at it', true, /Sitemap: http/.test((await get('/robots.txt')).text))

  // ------------------------------------------------------------ the hidden invite: a stranger's way in while it's public
  check('the hidden invite isn’t among the server’s invites', false, (await http(A.cookie, 'GET', `/api/servers/${serverId}/invites`)).json.invites.some((i) => i.code === invite.code))
  const preview = await http(null, 'GET', `/api/invites/${invite.code}`)
  check('…but it previews as a server invite', ['server', 'Garden Club'], [preview.json?.kind, preview.json?.server?.name])
  const email = `${P}-stranger-${Date.now()}@test.local`
  const signedUp = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Sam Stranger', inviteCode: invite.code, acceptAbout: true }, await checkAnswer('sign-up'))
  check('a stranger signs up through it on an invite-only instance and lands in the server', 200, signedUp.status)
  const [stranger] = await query(`select id from "user" where email = $1`, [email])
  if (stranger) users.push({ id: stranger.id, email })
  check('…as a member', 1, (await query(`select count(*)::int as n from server_members where server_id = $1 and user_id = $2`, [serverId, stranger?.id ?? '-']))[0].n)

  // ------------------------------------------------------------ off again
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'off' })
  check('not public: the page, the front page and the invite are gone', [404, 404, 404, 0], [(await get(`/s/${slug}`)).status, (await get('/landing')).status, (await http(null, 'GET', `/api/invites/${invite.code}`)).status, (await query(`select count(*)::int as n from invites where server_id = $1 and public_join = true`, [serverId]))[0].n])
  check('…and an old Join press goes back to the page’s address (the app’s now)', [303, `/s/${slug}`], await press(`/api/public/press/join/${slug}`))
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })
  check('public again: a fresh invite, and the page is back', [200, 1], [(await get(`/s/${slug}`)).status, (await query(`select count(*)::int as n from invites where server_id = $1 and public_join = true`, [serverId]))[0].n])
  // Only age-restricted public servers (0.9.19): the front page leaves them out and answers 404, and the instance's info
  // says the same, so the app's "Go to the front page" goes to /about rather than to a page that isn't there
  const visitor = async () => [(await get('/landing')).status === 200, (await http(null, 'GET', '/api/instance')).json.instance.visitorPage]
  check('a front page for visitors, and the instance says so', [true, true], await visitor())
  await http(A.cookie, 'PUT', `/api/instance/public-servers/${serverId}`, { ageRestricted: true })
  check('its only server age-restricted: no front page for visitors, and the instance says the same', [false, false], await visitor())
  await http(A.cookie, 'PUT', `/api/instance/public-servers/${serverId}`, { ageRestricted: false })
  await http(A.cookie, 'PATCH', '/api/instance', { landingPage: false })
  check('the front page turned off: the app takes the address, no sitemap; the server’s page stays', [404, 404, 200], [(await get('/landing')).status, (await get('/sitemap.xml')).status, (await get(`/s/${slug}`)).status])
  check('the instance says so', [false, false], await http(null, 'GET', '/api/instance').then((r) => [r.json.instance.landingPage, r.json.instance.visitorPage]))
} finally {
  await query(`update instance_settings set public_servers = $1, landing_page = $2, about = $3, open_registration = $4 where id = 1`, [before.public_servers, before.landing_page, before.about, before.open_registration])
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u).catch(() => query(`delete from "user" where id = $1`, [u.id]))
}
await finish()
