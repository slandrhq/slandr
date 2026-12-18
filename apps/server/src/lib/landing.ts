import { escape } from 'node:querystring'
import { VERIFICATION_CODE, bannerBackground, isAppPath, bannerScrim, parseDocument, serverColor, tourLength, type DocBlock, type Inline, type InstanceSearch, type PublicServerCard, type Translate } from '@slandr/shared'
import { htmlFor, instanceLanguageNow, tFor, wordsLanguage } from './i18n.js'
import { eq } from 'drizzle-orm'
import { servers, signInProviders, type InstanceSettings, type getDb } from '../db/index.js'
import { config } from '../config.js'
import { getInstanceSettings, instanceName } from './instance.js'
import { adultPageDescription, hasPublicServers, listPublicServers, publicServerCard, serverPageDescription, serverPageTitle } from './publicServers.js'
import { VERSION } from './version.js'

type Db = ReturnType<typeof getDb>

/**
 * The instance's front page and a public server's page as plain HTML
 * (0.9.10), for a signed-out visitor and for search engines: the app is a
 * single page a crawler sees nothing of. nginx sends a visitor with no
 * session cookie here for / and /s/<slug>; everyone else gets the app.
 * Nothing runs in these pages: no script, inline styles only, the fonts
 * and pictures the web container serves. (The front page's one script
 * element is JSON-LD, data a search engine reads, 0.9.18; a browser runs
 * nothing in it.)
 *
 * Search and sharing (0.9.18, Instance admin → Front page and a public
 * server's settings): the title, description and preview image an Admin or
 * Principal chose, else the ones made from the name and the welcome or the
 * server's description as before; Google's and Bing's codes on the front
 * page only; and "out of search engines": noindex on the page (the whole
 * instance, one server, or any 18+ server), left out of the sitemap, while
 * shared links keep their previews.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const origin = () => config.CLIENT_URL.replace(/\/$/, '')
// A web or mail address, or a path in the app here only through isAppPath (`/\host` is another site: 0.10.0, S74)
const safeHref = (href: string) => /^(https?:\/\/|mailto:)/i.test(href) || isAppPath(href)

/** Inline Markdown as HTML: text, emphasis, links to safe addresses; mentions and emoji as their names. */
function inlines(nodes: Inline[]): string {
  return nodes.map((n): string => {
    switch (n.t) {
      case 'text': return esc(n.text)
      case 'code': return `<code>${esc(n.text)}</code>`
      case 'bold': return `<strong>${inlines(n.children)}</strong>`
      case 'italic': return `<em>${inlines(n.children)}</em>`
      case 'strike': return `<s>${inlines(n.children)}</s>`
      case 'spoiler': return inlines(n.children)
      case 'link': return safeHref(n.href) && !n.image ? `<a href="${esc(n.href)}" rel="noopener">${esc(n.text)}</a>` : esc(n.text || n.href)
      case 'mention': return esc(n.kind ? `@${n.kind}` : '@someone')
      case 'emoji': return esc(`:${n.name}:`)
    }
  }).join('')
}
/** Document Markdown (About <instance>) as HTML. */
export function documentHtml(content: string, { headingLevel = 2 } = {}): string {
  const block = (b: DocBlock): string => {
    switch (b.t) {
      case 'heading': { const l = Math.min(6, headingLevel + b.level - 1); return `<h${l}>${inlines(b.children)}</h${l}>` }
      case 'paragraph': return `<p>${inlines(b.children)}</p>`
      case 'code': return `<pre><code>${esc(b.text)}</code></pre>`
      case 'quote': return `<blockquote>${b.children.map(block).join('')}</blockquote>`
      case 'list': return `<${b.ordered ? `ol start="${b.start}"` : 'ul'}>${b.items.map((it) => `<li>${inlines(it.children)}</li>`).join('')}</${b.ordered ? 'ol' : 'ul'}>`
      case 'rule': return '<hr>'
      case 'table': return `<table><thead><tr>${b.head.map((c) => `<th>${inlines(c)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${inlines(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    }
  }
  return parseDocument(content).map(block).join('\n')
}
/** The first sentence or two of a document, as a page's description. */
export function describe(content: string, max = 160): string {
  const text = parseDocument(content).flatMap((b) => (b.t === 'paragraph' ? [b.children] : [])).map((c) => c.map((n) => ('text' in n ? n.text : 'children' in n ? n.children.map((x) => ('text' in x ? x.text : '')).join('') : '')).join('')).find(Boolean) ?? ''
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : clean
}

/** The front page's words and picture for search results and shared links, with what an empty field becomes. */
export async function instanceSearch(db: Db, s: InstanceSettings): Promise<InstanceSearch> {
  const showing = s.publicServers && s.landingPage && await hasPublicServers(db)
  const count = s.publicServers ? (await listPublicServers(db)).length : 0
  return {
    title: s.searchTitle, description: s.searchDescription, image: s.searchImage,
    google: s.googleVerification, bing: s.bingVerification, hidden: s.searchHidden,
    auto: { title: instanceName(), description: autoDescription(tFor(instanceLanguageNow()), s.about, count) },
    showing: showing && count > 0, publicServers: count,
  }
}
const autoDescription = (t: Translate, about: string, count: number) => describe(about) || t('{{count}} public servers to join on {{instance}}.', { count, instance: instanceName(), defaultValue_one: '{{count}} public server to join on {{instance}}.' })
/** An address on this instance, absolute (what a shared link's image must be) */
const absolute = (url: string) => (/^https?:\/\//.test(url) ? url : origin() + url)
/** A banner's first frame (an animated one's still sits beside it): pages and links stand still */
const stillOf = (url: string) => url.replace(/\.anim\.webp$/, '.webp')
/**
 * JSON-LD, inside a script element: the JSON can't end the element or open a comment, whatever an Admin or Principal
 * wrote (<, > and & as \u escapes, and the two line separators JavaScript once choked on).
 */
export const jsonLd = (data: unknown) => JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

const CSS = `
@font-face{font-family:'Newsreader';src:url(/fonts/newsreader-latin.woff2) format('woff2');font-weight:400 700;font-display:swap}
@font-face{font-family:'Public Sans';src:url(/fonts/public-sans-latin.woff2) format('woff2');font-weight:400 700;font-display:swap}
:root{--paper:#f6f3ec;--sidebar:#f0ece2;--surface:#fffdf8;--ink:#23211d;--ink-soft:#4a463d;--muted:#605a4e;--line:#e0d9ca;--edge:#d8d1c2;--accent:#7b1b4e;--accent-dark:#5d153b;--accent-soft:#efe4ea;--accent-ink:#541235;--on-accent:#fff}
@media(prefers-color-scheme:dark){:root{--paper:#1f1f1f;--sidebar:#181818;--surface:#2d2d2d;--ink:#dcdcdc;--ink-soft:#bebebe;--muted:#969696;--line:#303030;--edge:#424242;--accent:#e3a8cb;--accent-dark:#e9b9d5;--accent-soft:#3b343f;--accent-ink:#ebc2db;--on-accent:#1f1f1f}}
*{box-sizing:border-box}html{color-scheme:light dark}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 'Public Sans',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent-ink)}h1,h2,h3{font-family:'Newsreader',Georgia,serif;font-weight:600;letter-spacing:-.01em;margin:0}
.top{display:flex;align-items:center;gap:14px;height:72px;padding:0 16px;border-bottom:1px solid var(--line)}.top .name{min-width:0;font-family:'Newsreader',Georgia,serif;font-size:24px;font-weight:600;color:var(--ink);text-decoration:none;display:flex;align-items:center;gap:10px}.top .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.top img{flex-shrink:0;width:36px;height:36px;border-radius:9px}.top .b{flex-shrink:0;white-space:nowrap}
.grow{flex:1}.b{display:inline-flex;align-items:center;justify-content:center;height:40px;padding:0 18px;border-radius:20px;border:1px solid var(--edge);background:transparent;color:var(--ink);font:600 14px 'Public Sans',system-ui,sans-serif;text-decoration:none}.b.p{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
main{max-width:1100px;margin:0 auto;padding:32px 16px 40px}.lead{max-width:780px;font-size:34px;line-height:1.15}.about{max-width:720px;color:var(--ink-soft);font-size:17px}.about p{margin:12px 0 0}.about h2,.about h3{margin-top:20px;font-size:22px}.about a{color:var(--accent-ink)}
.row{display:flex;align-items:center;gap:12px;margin-top:36px}.row h2{font-size:19px}.row .sm{font-size:13px;color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px;margin-top:16px;padding:0;list-style:none}.card{display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line);border-radius:16px;background:var(--surface)}.card .bn{position:relative;aspect-ratio:3/1;background:var(--accent-soft);overflow:hidden}.card .bn img{display:block;width:100%;height:100%;object-fit:cover}.card .bd{display:flex;flex-direction:column;flex:1;padding:0 18px 18px}
.ic{width:48px;height:48px;margin-top:-24px;border-radius:15px;border:3px solid var(--surface);color:var(--on-accent);font-family:'Newsreader',Georgia,serif;font-size:24px;font-weight:600;display:flex;align-items:center;justify-content:center;overflow:hidden;background:var(--accent)}.ic img{width:100%;height:100%;object-fit:cover}
.card h3{font-size:17px;min-width:0;overflow-wrap:anywhere}.card .nr{display:flex;align-items:center;gap:8px;margin-top:8px;min-width:0}
.tm{position:absolute;right:8px;bottom:8px;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;background:rgba(20,18,16,.8);color:#fff;font:600 12px/1 'Public Sans',system-ui,sans-serif;text-decoration:none}.tm svg{flex-shrink:0}.tm::before{content:'';position:absolute;inset:-9px 0}
.page .tour{margin-top:28px}.tour .tr{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 12px}.tour h2{font-size:19px}.tour .tr span{font-size:13px;color:var(--muted)}.tour .tv{position:relative;margin-top:10px;overflow:hidden;border:1px solid var(--line);border-radius:12px;background:#000}.tour video{display:block;width:100%;height:auto;max-height:70vh;background:#000}.tour .len{position:absolute;top:10px;right:10px;display:inline-flex;align-items:center;height:24px;padding:0 9px;border-radius:12px;background:rgba(20,18,16,.8);color:#fff;font:600 12px/1 'Public Sans',system-ui,sans-serif;pointer-events:none}.tour .pn{margin:10px 0 0;font-size:13px;color:var(--muted)}
.dm{display:inline-flex;flex-shrink:0;align-items:center;height:20px;padding:0 7px;border:1px solid var(--accent);border-radius:5px;background:var(--accent-soft);color:var(--accent-ink);font:700 10.5px/1 'Public Sans',system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase}.card p{flex:1;margin:4px 0 0;font-size:14px;color:var(--ink-soft)}.card .ft{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:14px;font-size:13px;color:var(--muted)}
footer{display:flex;flex-wrap:wrap;gap:8px 24px;padding:18px 16px;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}footer a{color:var(--muted);font-weight:500}
.page{max-width:720px;margin:24px auto 0;border-radius:20px;border:1px solid var(--line);background:var(--surface);overflow:hidden}.page .hero{aspect-ratio:3/1;background:linear-gradient(135deg,var(--accent-soft),var(--accent));overflow:hidden}.page .hero img{display:block;width:100%;height:100%;object-fit:cover}.page .in{padding:0 36px 32px}.page .head{display:flex;align-items:flex-end;gap:18px}.page .ic{width:88px;height:88px;margin-top:-44px;border-radius:26px;border-width:4px;font-size:44px}.page h1{font-size:32px;min-width:0;overflow-wrap:anywhere}.page .tl{display:flex;align-items:center;gap:10px;min-width:0}.page .sub{font-size:13px;color:var(--muted)}.page .desc{margin-top:16px;font-size:16px;color:var(--ink-soft)}.page .join{margin-top:24px}.page .join .b{width:100%;height:48px;border-radius:12px;font-size:15px}.page .note{margin:12px 0 0;text-align:center;font-size:13px;color:var(--muted)}
.page.nm .in{padding-top:32px}.page.nm .ic{margin-top:0}
@media(min-width:720px){.top,footer{padding-left:48px;padding-right:48px}main{padding:48px 48px 40px}.lead{font-size:44px}}
@media(max-width:719px){.lead{font-size:28px}.page .in{padding:0 20px 24px}.page .ic{width:76px;height:76px;margin-top:-38px;font-size:38px}.page h1{font-size:26px}}
@media(max-width:519px){.top{gap:8px;height:64px}.top .name{font-size:20px;gap:8px}.top img{width:32px;height:32px;border-radius:8px}.top .b{height:36px;padding:0 12px;font-size:13px}}
`
interface Head {
  title: string
  description: string
  image: string
  path: string
  /** The image is wide (an uploaded preview, a server's card): shared links show it large */
  large?: boolean
  /** Out of search engines: noindex */
  hidden?: boolean
  /** The front page only: search engines' verification codes, and its structured data */
  verify?: { google: string | null; bing: string | null }
  ld?: unknown
}
const code = (c: string | null) => (c && VERIFICATION_CODE.test(c) ? c : null)
// The page's language (0.9.20): the language its words are in (the instance's, once the server has its words)
const head = (h: Head) => `<!doctype html>
<html lang="${esc(wordsLanguage(instanceLanguageNow()))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(h.title)}</title>
<meta name="description" content="${esc(h.description)}">
${h.hidden ? '<meta name="robots" content="noindex">\n' : ''}${code(h.verify?.google ?? null) ? `<meta name="google-site-verification" content="${esc(code(h.verify!.google)!)}">\n` : ''}${code(h.verify?.bing ?? null) ? `<meta name="msvalidate.01" content="${esc(code(h.verify!.bing)!)}">\n` : ''}<link rel="canonical" href="${esc(origin() + h.path)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(instanceName())}">
<meta property="og:title" content="${esc(h.title)}">
<meta property="og:description" content="${esc(h.description)}">
<meta property="og:image" content="${esc(h.image)}">
<meta property="og:url" content="${esc(origin() + h.path)}">
<meta name="twitter:card" content="${h.large ? 'summary_large_image' : 'summary'}">
<meta name="generator" content="Slandr ${esc(VERSION)}">
${h.ld ? `<script type="application/ld+json">${jsonLd(h.ld)}</script>\n` : ''}<style>${CSS}</style>
</head>
<body>`
/** htmlFor's words inside an attribute: its values are escaped already; a translation's own quote mark mustn't end it */
const inAttribute = (words: string) => words.replace(/"/g, '&quot;')
const tile = (s: { iconUrl: string | null; iconStyle: string | null; iconColor: string | null; iconLabel: string | null; name: string }, cls = 'ic') => {
  const image = s.iconUrl && s.iconStyle !== 'made'
  const label = s.iconLabel || s.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()
  const color = serverColor(s.iconColor)
  return image ? `<span class="${cls}" aria-hidden="true"><img src="${esc(s.iconUrl!)}" alt=""></span>` : `<span class="${cls}" aria-hidden="true"${color ? ` style="background:${color};color:#fff"` : ''}>${esc(label)}</span>`
}
/** A demo server's tag (0.9.19), beside its name: the conversations there are written to show the features */
const demoTag = (t: Translate, c: PublicServerCard) => (c.demo ? `<span class="dm" title="${inAttribute(t('A demo server: its conversations are written to show what it does'))}">${t('Demo')}</span>` : '')
const members = (t: Translate, n: number | null) => (n === null ? '' : t('{{count, number}} members', { count: n, defaultValue_one: '{{count, number}} member' }))
// The welcome, rules and terms in full, with their news, are at /about (the front page's name since 0.9.18; the address keeps "about")
const foot = (t: Translate, about: boolean) => `<footer><span>${t('Runs on {{- slandr}}, free software', { slandr: '<a href="https://slandr.dev" rel="noopener">Slandr</a>' })}</span><span class="grow"></span>${about ? `<a href="/about">${t('Rules and terms')}</a>` : ''}<a href="/login">${t('Sign in')}</a></footer>`
/** A server's band: its banner (standing still), else its own colour, softened on cards and as a gradient on its page */
const band = (c: PublicServerCard, cls: 'bn' | 'hero', inside = '') => {
  if (c.bannerUrl) return `<div class="${cls}"><img src="${esc(stillOf(c.bannerUrl))}" alt="">${inside}</div>`
  // One made in the app (0.9.21): the same drawing as the app's, its line of text as text, centred, in a colour that reads on it
  if (c.bannerDesign) {
    const scrim = bannerScrim(c.bannerDesign)
    const words = scrim.band ? `<span style="background:${scrim.band};padding:.12em .5em;border-radius:.3em">${esc(c.bannerDesign.text ?? '')}</span>` : esc(c.bannerDesign.text ?? '')
    const line = c.bannerDesign.text ? `<span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 12%;text-align:center;font-family:Newsreader,Georgia,serif;font-weight:600;font-size:clamp(14px,4cqw,28px);line-height:1.1;color:${scrim.ink};overflow:hidden;white-space:nowrap;text-overflow:ellipsis">${words}</span>` : ''
    return `<div class="${cls}" style="background-image:${inAttribute(bannerBackground(c.bannerDesign))};background-size:100% 100%;position:relative;container-type:inline-size">${line}${inside}</div>`
  }
  const color = serverColor(c.iconColor)
  if (!color) return `<div class="${cls}">${inside}</div>`
  return cls === 'bn'
    ? `<div class="bn" style="background:${color}59">${inside}</div>`
    : `<div class="hero" style="background:linear-gradient(135deg,${color}40,${color})">${inside}</div>`
}
const PLAY = '<svg width="9" height="10" viewBox="0 0 9 10" aria-hidden="true"><path d="M0 0l9 5-9 5z" fill="currentColor"/></svg>'
/** A card's "Tour · 1:48" mark (0.9.19), in its banner's corner: it opens the server's page, where the video is */
const tourMark = (t: Translate, c: PublicServerCard) => (c.tour ? `<a class="tm" href="/s/${esc(c.slug ?? c.id)}" aria-label="${inAttribute(t('A tour of {{server}}, {{length}}', { server: c.name, length: tourLength(c.tour.durationMs) }))}">${PLAY}${t('Tour · {{length}}', { length: tourLength(c.tour.durationMs) })}</a>` : '')
/**
 * A server's tour video on its page (0.9.19), under Join: "See inside first", and nothing loads until it's pressed
 * (preload="none", its poster meanwhile; no autoplay, no script). Its size given, so the page doesn't move when it plays.
 */
const tourSection = (t: Translate, c: PublicServerCard) => {
  const tour = c.tour
  if (!tour) return ''
  const length = tourLength(tour.durationMs)
  const type = tour.url.endsWith('.webm') ? 'video/webm' : 'video/mp4'
  const size = tour.width && tour.height ? ` width="${tour.width}" height="${tour.height}"` : ''
  return `<section class="tour" aria-labelledby="tour-h"><div class="tr"><h2 id="tour-h">${t('See inside first')}</h2><span>${t('A tour of its channels · {{length}}', { length })}</span></div>
<div class="tv"><video controls preload="none" playsinline poster="${esc(tour.posterUrl)}"${size} aria-label="${inAttribute(t('A tour of {{server}}, {{length}}', { server: c.name, length }))}"><source src="${esc(tour.url)}" type="${type}"></video><span class="len" aria-hidden="true">${length}</span></div>
<p class="pn">${t('Plays only when you press play.')}</p></section>`
}
// Create an account goes through /api/public/press/register (0.9.19), which counts the press for a module and sends the
// browser on to /register; `from` is the page ('front', or the server's word or id). Not for search engines to follow.
const top = (t: Translate, open: boolean, signInTo: string, from: string) => `<header class="top"><a class="name" href="/"><img src="/icon-192.png" alt=""><span class="nm">${esc(instanceName())}</span></a><span class="grow"></span><a class="b" href="/login${signInTo ? `?next=${escape(signInTo)}` : ''}">${t('Sign in')}</a>${open ? `<a class="b p" href="/api/public/press/register?from=${escape(from)}" rel="nofollow">${t('Create an account')}</a>` : ''}</header>`

/** The front page: null when there is nothing to show (no public server, or the page is off), and the app takes the address as before. */
export async function landingHtml(db: Db, { preview = false } = {}): Promise<string | null> {
  const s = await getInstanceSettings(db)
  // An editor's look (Instance admin → Front page's Open the front page) shows it with the switch off too
  if (!s.publicServers || (!s.landingPage && !preview) || !(await hasPublicServers(db))) return null
  const list = await listPublicServers(db)
  if (!list.length) return null
  // In the instance's language (0.9.20): htmlFor escapes the values it fills in
  const t = htmlFor(instanceLanguageNow())
  const title = s.searchTitle || instanceName()
  const description = s.searchDescription || autoDescription(tFor(instanceLanguageNow()), s.about, list.length)
  const image = s.searchImage ? absolute(s.searchImage) : `${origin()}/icon-512.png`
  const cards = list.map((c) => `<li class="card">${band(c, 'bn', tourMark(t, c))}<div class="bd">${tile(c)}<div class="nr"><h3>${esc(c.name)}</h3>${demoTag(t, c)}</div><p>${esc(c.description || '')}</p><div class="ft"><span>${members(t, c.memberCount)}</span><a class="b" href="/s/${esc(c.slug ?? c.id)}">${t('Look inside')}</a></div></div></li>`).join('')
  // Structured data (0.9.18): the instance as an organization, its public servers as its communities; nobody's
  // name and no member counts. Servers kept out of search engines aren't named in it.
  const hiddenServers = new Set((await db.select({ id: servers.id }).from(servers).where(eq(servers.searchHidden, true))).map((r) => r.id))
  const ld = s.searchHidden ? null : {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${origin()}/#instance`,
    name: title,
    url: `${origin()}/`,
    logo: image,
    description,
    subOrganization: list.filter((c) => !hiddenServers.has(c.id)).map((c) => ({
      '@type': 'Organization',
      name: c.name,
      url: `${origin()}/s/${c.slug ?? c.id}`,
      ...(c.description && { description: c.description }),
    })),
  }
  return `${head({ title, description, image, path: '/', large: !!s.searchImage, hidden: s.searchHidden, verify: { google: s.googleVerification, bing: s.bingVerification }, ld })}
${top(t, s.openRegistration, '', 'front')}
<main>
<h1 class="lead">${esc(instanceName())}</h1>
<div class="about">${s.about.trim() ? documentHtml(s.about) : `<p>${t('A place to talk, run by whoever runs {{instance}}.', { instance: instanceName() })}</p>`}</div>
<div class="row"><h2 class="grow">${t('Servers you can join')}</h2><span class="sm">${t('{{count}} public servers', { count: list.length, defaultValue_one: '{{count}} public server' })}</span></div>
<ul class="cards">${cards}</ul>
</main>
${foot(t, !!s.about.trim())}
</body>
</html>
`
}

/** A public server's page, by its own word or its id: null when it isn't public. */
export async function publicServerHtml(db: Db, idOrSlug: string): Promise<string | null> {
  const s = await getInstanceSettings(db)
  const c = await publicServerCard(db, idOrSlug, null)
  if (!c) return null
  // In the instance's language (0.9.20): htmlFor escapes the values it fills in
  const t = htmlFor(instanceLanguageNow())
  if (c.ageRestricted) return adultServerHtml(t, s, c)
  const [discord] = await db.select({ id: signInProviders.id }).from(signInProviders).where(eq(signInProviders.kind, 'discord')).limit(1)
  const path = `/s/${c.slug ?? c.id}`
  const [own] = await db.select({ title: servers.searchTitle, description: servers.searchDescription, image: servers.searchImage, hidden: servers.searchHidden, card: servers.cardUrl })
    .from(servers).where(eq(servers.id, c.id)).limit(1)
  const description = own?.description || serverPageDescription(c.name, c.description, tFor(instanceLanguageNow()))
  // Its own picture, else the card it draws itself (its banner over a strip with its icon and name, or those on its
  // colour), else its banner's still while the card is missing (not drawn yet, or the drawing failed), else its icon,
  // else Slandr's
  const wide = own?.image || own?.card || (c.bannerUrl ? stillOf(c.bannerUrl) : null)
  const image = wide ? absolute(wide) : c.iconUrl && c.iconStyle !== 'made' ? absolute(stillOf(c.iconUrl)) : `${origin()}/icon-512.png`
  return `${head({ title: own?.title || serverPageTitle(c.name, tFor(instanceLanguageNow())), description, image, path, large: !!wide, hidden: s.searchHidden || !!own?.hidden || c.ageRestricted })}
${top(t, s.openRegistration, path, c.slug ?? c.id)}
<main>
<article class="page">
${band(c, 'hero')}
<div class="in">
<div class="head">${tile(c)}<div class="grow"><div class="tl"><h1>${esc(c.name)}</h1>${demoTag(t, c)}</div><div class="sub">${c.memberCount !== null ? t('Public server on {{instance}} · {{members}}', { instance: instanceName(), members: members(tFor(instanceLanguageNow()), c.memberCount) }) : t('Public server on {{instance}}', { instance: instanceName() })}</div></div></div>
${c.description ? `<p class="desc">${esc(c.description)}</p>` : ''}
<div class="join">${c.joinCode ? `<a class="b p" href="/api/public/press/join/${esc(c.slug ?? c.id)}" rel="nofollow">${t('Join {{server}}', { server: c.name })}</a><p class="note">${discord
    ? t('New here? Your account is made as you join; with Discord, your roles from there come with you. Already have one? {{- signIn}}.', { signIn: `<a href="/login?next=${escape(path)}">${t('Sign in')}</a>` })
    : t('New here? Your account is made as you join. Already have one? {{- signIn}}.', { signIn: `<a href="/login?next=${escape(path)}">${t('Sign in')}</a>` })}</p>` : `<p class="note">${t('{{- signIn}} to join.', { signIn: `<a href="/login?next=${escape(path)}">${t('Sign in')}</a>` })}</p>`}</div>
${tourSection(t, c)}
</div>
</article>
</main>
${foot(t, !!s.about.trim())}
</body>
</html>
`
}

/**
 * An 18+ server's page signed out (0.10.0, S73): its name, that it's for people 18 and older, and Sign in, which comes
 * back here. Nothing it says or shows of itself (its card is name-only signed out: lib/publicServers.ts): no band, a
 * tile made from the name, the instance's icon in shared links, no Join (its invite's code never leaves the server), and
 * out of search engines as before. Create an account stays in the top bar.
 */
function adultServerHtml(t: Translate, s: InstanceSettings, c: PublicServerCard): string {
  const path = `/s/${c.slug ?? c.id}`
  return `${head({ title: serverPageTitle(c.name, tFor(instanceLanguageNow())), description: adultPageDescription(tFor(instanceLanguageNow())), image: `${origin()}/icon-512.png`, path, hidden: true })}
${top(t, s.openRegistration, path, c.slug ?? c.id)}
<main>
<article class="page nm">
<div class="in">
<div class="head">${tile(c)}<div class="grow"><div class="tl"><h1>${esc(c.name)}</h1>${demoTag(t, c)}</div><div class="sub">${t('For people 18 and older.')}</div></div></div>
<div class="join"><a class="b p" href="/login?next=${escape(path)}">${t('Sign in')}</a><p class="note">${t('Sign in to see more and to join.')}</p></div>
</div>
</article>
</main>
${foot(t, !!s.about.trim())}
</body>
</html>
`
}

/**
 * Every page a crawler may read: the front page and each public server's, while the front page is on. None while the
 * instance is kept out of search engines; a server kept out (or 18+, never listed signed out) is left out.
 */
export async function sitemapXml(db: Db): Promise<string | null> {
  const s = await getInstanceSettings(db)
  if (!s.publicServers || !s.landingPage || s.searchHidden) return null
  const hidden = new Set((await db.select({ id: servers.id }).from(servers).where(eq(servers.searchHidden, true))).map((r) => r.id))
  const all = await listPublicServers(db)
  if (!all.length) return null
  const list = all.filter((c) => !hidden.has(c.id))
  const url = (path: string, at?: string) => `<url><loc>${esc(origin() + path)}</loc>${at ? `<lastmod>${esc(at.slice(0, 10))}</lastmod>` : ''}</url>`
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${url('/')}${list.map((c) => url(`/s/${c.slug ?? c.id}`, c.publicSince)).join('')}</urlset>\n`
}
/**
 * robots.txt: the public pages may be read; the app and the API are nobody's to crawl. Kept out of search engines
 * (0.9.18), it says so and offers no sitemap, but still lets the public pages be read: a search engine has to read a
 * page to see its noindex (a page it may not read can still be listed by its address alone), and some apps' link
 * previews obey robots.txt, and shared links keep their previews.
 */
export async function robotsTxt(db: Db): Promise<string> {
  const s = await getInstanceSettings(db)
  const map = await sitemapXml(db)
  const rules = 'User-agent: *\nDisallow: /api/\nDisallow: /channels/\nDisallow: /dms/\nDisallow: /settings\nDisallow: /admin\n' // i18n-english: robots.txt, for crawlers
  const showing = s.publicServers && s.landingPage && (await hasPublicServers(db))
  if (showing && s.searchHidden) return `# ${instanceName()} asks search engines not to list it: its public pages carry noindex.\n${rules}`
  return `${rules}${map ? `Sitemap: ${origin()}/sitemap.xml\n` : 'Disallow: /\n'}`
}
