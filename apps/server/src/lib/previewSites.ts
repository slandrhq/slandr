import { PREVIEW_SITES, dailymotionShowsPicture, discordShowsIcon, htmlToText, steamShowsPicture, stripHidden, twitchShowsPicture, type LinkPreview, type PreviewFact, type PreviewMatch, type PreviewProvider } from '@slandr/shared'
import { FetchError, fetchJson, type Reach } from './previewFetch.js'
import { helix, type TwitchApp } from './twitch.js'

/*
 * What each site's own API is asked for a link's preview (3.21; the two
 * lists, 0.9.15): one fixed address per site, with only the ids or the
 * canonical address matchPreviewLink() made. A site that hides a picture
 * (an invite to a server marked not safe for work, an age-gated game, a
 * video flagged explicit, a Twitch stream for mature audiences) leaves it
 * out here, so nothing is ever kept; an answer that doesn't say leaves it
 * out too (packages/shared's previewText.ts: when unsure, hide).
 */

/** What a site said, as it's cached. */
export type Fetched = Omit<LinkPreview, 'url' | 'thumbnailUrl' | 'thumbnailWidth' | 'thumbnailHeight' | 'player' | 'playerSize' | 'site' | 'provider' | 'list'> & {
  thumbnail: string | null
  // An Internet Archive item's kind (movies, audio…): whether it has a player
  mediaType?: string | null
  // How long this answer is good for, when it isn't a week (a Twitch channel goes live and offline)
  keepFor?: number
}

// Where to ask, the preview's one deadline, and Twitch's app
export interface SiteContext extends Reach { twitch: TwitchApp | null }

// The only hosts each site's images may come from (asked again after every redirect).
export const IMAGE_HOSTS: Partial<Record<PreviewProvider, RegExp>> = {
  youtube: /^i\d?\.ytimg\.com$/,
  vimeo: /^i\.vimeocdn\.com$/,
  spotify: /^(i\.scdn\.co|mosaic\.scdn\.co|image-cdn-[a-z]{2}\.spotifycdn\.com)$/,
  soundcloud: /^i\d?\.sndcdn\.com$/,
  wikipedia: /^upload\.wikimedia\.org$/,
  discord: /^cdn\.discordapp\.com$/,
  steam: /^((shared|cdn)\.(akamai|cloudflare|fastly)\.steamstatic\.com|steamcdn-a\.akamaihd\.net)$/,
  twitch: /^(static-cdn\.jtvnw\.net|clips-media-assets2\.twitch\.tv)$/,
  tiktok: /^p\d{1,3}-[a-z0-9-]+\.tiktokcdn(-us|-eu)?\.com$/,
  applemusic: /^is\d-ssl\.mzstatic\.com$/,
  applepodcasts: /^is\d-ssl\.mzstatic\.com$/,
  mixcloud: /^thumbnailer\.mixcloud\.com$/,
  dailymotion: /^s\d{1,2}(-ssl)?\.dmcdn\.net$/,
  loom: /^cdn\.loom\.com$/,
  figma: /^s3-alpha(-sig)?\.figma\.com$/,
  pinterest: /^i\.pinimg\.com$/,
  archive: /^(archive\.org|ia\d{1,6}\.(us\.)?archive\.org)$/,
  reddit: /^(preview|i|external-preview|b\.thumbs)\.redd\.it$/,
  x: /^pbs\.twimg\.com$/,
  bluesky: /^cdn\.bsky\.app$/,
  tumblr: /^(\d{1,3}\.)?media\.tumblr\.com$/,
  flickr: /^(live|farm\d{1,2})\.staticflickr\.com$/,
  imgur: /^i\.imgur\.com$/,
  streamable: /^cdn(-[a-z0-9-]{1,30})?\.streamable\.com$/,
  giphy: /^(media\d?|i)\.giphy\.com$/,
}

const str = (v: unknown, max = 300) => {
  if (typeof v !== 'string') return null
  const s = stripHidden(v).trim()
  return s ? s.slice(0, max) : null
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d{1,12}(\.\d+)?$/.test(v) ? Number(v) : null)
const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))
const thousands = (n: number) => n.toLocaleString('en-US')
const plural = (n: number, one: string, many = `${one}s`) => `${thousands(n)} ${n === 1 ? one : many}`
/**
 * A preview's line from its parts (0.9.20): `detail` in English as it always was (kept once for everyone), and the
 * same parts as codes for the app to say in its reader's language (`facts`, only when there are any)
 */
const factLine = (...parts: ([PreviewFact, string] | null)[]) => {
  const kept = parts.filter((p): p is [PreviewFact, string] => !!p)
  return kept.length ? { detail: kept.map(([, english]) => english).join(' · '), facts: kept.map(([fact]) => fact) } : { detail: null }
}
const text = (t: string | null): [PreviewFact, string] | null => (t ? [{ code: 'text', text: t }, t] : null)
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const enc = encodeURIComponent

const siteName = (provider: PreviewProvider) => PREVIEW_SITES.find((s) => s.provider === provider)!.name
const none = { description: null, author: null, text: null, thumbnail: null, duration: null, state: null, detail: null } satisfies Partial<Fetched>

/** A site's oEmbed answer for the canonical address: the title, who made it, a picture and how long it runs. */
async function oembed(endpoint: string, host: RegExp, match: PreviewMatch, ctx: SiteContext) {
  const j = await fetchJson(`${endpoint}${enc(match.canonical)}`, host, ctx)
  // A photo's own picture (Flickr, Giphy) is larger than its thumbnail
  const thumbnail = (j.type === 'photo' ? str(j.url, 1000) : null) ?? str(j.thumbnail_url, 1000) ?? str(j.image, 1000)
  return { j, title: str(j.title), author: str(j.author_name, 120), thumbnail, duration: num(j.duration) }
}

/** The trusted sites' oEmbed: a title or nothing. */
const trustedOembed = async (endpoint: string, host: RegExp, match: PreviewMatch, ctx: SiteContext): Promise<Fetched> => {
  const { j, title, author, thumbnail, duration } = await oembed(endpoint, host, match, ctx)
  if (!title) throw new FetchError('no title')
  return { ...none, title, author, thumbnail, duration, description: match.provider === 'loom' ? str(j.description, 400) : null }
}

/** The looser list (0.9.15): the title (or whose post it is), who, and the post's words from its `html`, as plain text. */
const looserOembed = async (endpoint: string, host: RegExp, match: PreviewMatch, ctx: SiteContext): Promise<Fetched> => {
  const { j, title: own, author, thumbnail, duration } = await oembed(endpoint, host, match, ctx)
  const title = (match.provider === 'giphy' ? own?.replace(/\s+-\s+Find & Share on GIPHY$/i, '') : own) ?? (author ? `${author} on ${siteName(match.provider)}` : null)
  if (!title) throw new FetchError('no title')
  let text = typeof j.html === 'string' ? htmlToText(j.html) : null
  // Reddit's and others' html repeats the title first
  if (text && own && text.startsWith(own)) text = text.slice(own.length).replace(/^\s+/, '') || null
  // A title made from whose post it is says the name once
  return { ...none, title, author: own ? author : null, text, thumbnail, duration }
}

const GIT_STATE = (s: unknown, merged: boolean) => (merged ? 'merged' as const : s === 'closed' || s === 'locked' ? 'closed' as const : 'open' as const)
const ARCHIVE_KINDS: Record<string, string> = { movies: 'Film', audio: 'Audio', etree: 'Live music', texts: 'Book', image: 'Images', software: 'Software', collection: 'Collection', web: 'Web', data: 'Data' } // i18n-english: the English half, kept once for everyone; ARCHIVE_CODES beside it
const ARCHIVE_CODES: Record<string, PreviewFact> = { movies: { code: 'film' }, audio: { code: 'audio' }, etree: { code: 'live-music' }, texts: { code: 'book' }, image: { code: 'images' }, software: { code: 'software' }, collection: { code: 'collection' }, web: { code: 'web' }, data: { code: 'data' } }
// Twitch's 1h2m3s
const twitchSeconds = (v: unknown) => {
  const m = typeof v === 'string' ? v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/) : null
  return m && v ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : null
}
const twitchPicture = (v: unknown) => str(v, 1000)?.replace(/%?\{width\}/, '640').replace(/%?\{height\}/, '360') ?? null

/** Ask the site about one link. */
export async function fetchFromSite(match: PreviewMatch, ctx: SiteContext): Promise<Fetched> {
  const { ids } = match
  const s = ctx
  switch (match.provider) {
    case 'youtube': return trustedOembed('https://www.youtube.com/oembed?format=json&url=', /^www\.youtube\.com$/, match, ctx)
    case 'vimeo': return trustedOembed('https://vimeo.com/api/oembed.json?url=', /^vimeo\.com$/, match, ctx)
    case 'spotify': return trustedOembed('https://open.spotify.com/oembed?url=', /^open\.spotify\.com$/, match, ctx)
    case 'soundcloud': return trustedOembed('https://soundcloud.com/oembed?format=json&url=', /^soundcloud\.com$/, match, ctx)
    case 'tiktok': return trustedOembed('https://www.tiktok.com/oembed?url=', /^www\.tiktok\.com$/, match, ctx)
    case 'applemusic': return trustedOembed('https://music.apple.com/api/oembed?url=', /^music\.apple\.com$/, match, ctx)
    case 'applepodcasts': return trustedOembed('https://podcasts.apple.com/api/oembed?url=', /^podcasts\.apple\.com$/, match, ctx)
    case 'mixcloud': return trustedOembed('https://app.mixcloud.com/oembed/?format=json&url=', /^app\.mixcloud\.com$/, match, ctx)
    case 'loom': return trustedOembed('https://www.loom.com/v1/oembed?url=', /^www\.loom\.com$/, match, ctx)
    case 'figma': return trustedOembed('https://www.figma.com/api/oembed?url=', /^www\.figma\.com$/, match, ctx)
    case 'pinterest': {
      const { title, author, thumbnail } = await oembed('https://www.pinterest.com/oembed.json?url=', /^www\.pinterest\.com$/, match, ctx)
      if (!title && !author) throw new FetchError('no title')
      return { ...none, title: title ?? `A pin by ${author}`, author, thumbnail, ...(!title && author && { titleFact: { code: 'pin-by', name: author } as PreviewFact }) }
    }
    case 'reddit': return looserOembed('https://www.reddit.com/oembed?url=', /^www\.reddit\.com$/, match, ctx)
    case 'x': return looserOembed('https://publish.x.com/oembed?omit_script=1&dnt=true&url=', /^publish\.x\.com$/, match, ctx)
    case 'bluesky': return looserOembed('https://embed.bsky.app/oembed?format=json&url=', /^embed\.bsky\.app$/, match, ctx)
    case 'tumblr': return looserOembed('https://www.tumblr.com/oembed/1.0?url=', /^www\.tumblr\.com$/, match, ctx)
    case 'flickr': return looserOembed('https://www.flickr.com/services/oembed?format=json&url=', /^www\.flickr\.com$/, match, ctx)
    case 'imgur': return looserOembed('https://api.imgur.com/oembed.json?url=', /^api\.imgur\.com$/, match, ctx)
    case 'streamable': return looserOembed('https://api.streamable.com/oembed.json?url=', /^api\.streamable\.com$/, match, ctx)
    case 'giphy': return looserOembed('https://giphy.com/services/oembed?url=', /^giphy\.com$/, match, ctx)
    case 'github': {
      const api = /^api\.github\.com$/
      const repo = `https://api.github.com/repos/${enc(ids.owner)}/${enc(ids.repo)}`
      if (!ids.kind) {
        const j = await fetchJson(repo, api, s)
        const stars = num(j.stargazers_count)
        const language = str(j.language, 40)
        return { ...none, title: str(j.full_name) ?? `${ids.owner}/${ids.repo}`, description: str(j.description, 400), ...factLine(stars !== null ? text(`★ ${compact(stars)}`) : null, text(language)) }
      }
      const pull = ids.kind === 'pull'
      const j = await fetchJson(`${repo}/${pull ? 'pulls' : 'issues'}/${ids.number}`, api, s)
      const comments = num(j.comments) ?? 0
      const changes = pull && num(j.additions) !== null ? `+${num(j.additions)} −${num(j.deletions) ?? 0}` : null
      return {
        ...none, title: `${str(j.title) ?? (pull ? 'Pull request' : 'Issue')} #${ids.number}`, description: `${ids.owner}/${ids.repo}`,
        ...(!str(j.title) && { titleFact: { code: pull ? 'pull-request' : 'issue', number: `#${ids.number}` } as PreviewFact }),
        state: GIT_STATE(j.state, pull && j.merged === true), ...factLine(text(changes), [{ code: 'comments', count: comments }, plural(comments, 'comment')]),
      }
    }
    case 'gitlab': {
      const api = /^gitlab\.com$/
      const project = `https://gitlab.com/api/v4/projects/${enc(ids.project)}`
      if (!ids.kind) {
        const j = await fetchJson(project, api, s)
        const stars = num(j.star_count), forks = num(j.forks_count)
        return {
          ...none, title: str(j.path_with_namespace) ?? ids.project, description: str(j.description, 400),
          ...factLine(stars !== null ? text(`★ ${compact(stars)}`) : null, forks !== null ? [{ code: 'forks', count: forks, shown: compact(forks) }, `${compact(forks)} ${forks === 1 ? 'fork' : 'forks'}`] : null),
        }
      }
      const mr = ids.kind === 'merge_requests'
      const j = await fetchJson(`${project}/${ids.kind}/${ids.number}`, api, s)
      const comments = num(j.user_notes_count) ?? 0
      return {
        ...none, title: `${str(j.title) ?? (mr ? 'Merge request' : 'Issue')} ${mr ? '!' : '#'}${ids.number}`, description: ids.project,
        ...(!str(j.title) && { titleFact: { code: mr ? 'merge-request' : 'issue', number: `${mr ? '!' : '#'}${ids.number}` } as PreviewFact }),
        state: GIT_STATE(j.state, mr && j.state === 'merged'), ...factLine([{ code: 'comments', count: comments }, plural(comments, 'comment')]),
      }
    }
    case 'codeberg': {
      const api = /^codeberg\.org$/
      const repo = `https://codeberg.org/api/v1/repos/${enc(ids.owner)}/${enc(ids.repo)}`
      if (!ids.kind) {
        const j = await fetchJson(repo, api, s)
        const stars = num(j.stars_count)
        const language = str(j.language, 40)
        return { ...none, title: str(j.full_name) ?? `${ids.owner}/${ids.repo}`, description: str(j.description, 400), ...factLine(stars !== null ? text(`★ ${compact(stars)}`) : null, text(language)) }
      }
      const pull = ids.kind === 'pulls'
      const j = await fetchJson(`${repo}/${ids.kind}/${ids.number}`, api, s)
      const comments = num(j.comments) ?? 0
      const changes = pull && num(j.additions) !== null ? `+${num(j.additions)} −${num(j.deletions) ?? 0}` : null
      return {
        ...none, title: `${str(j.title) ?? (pull ? 'Pull request' : 'Issue')} #${ids.number}`, description: `${ids.owner}/${ids.repo}`,
        ...(!str(j.title) && { titleFact: { code: pull ? 'pull-request' : 'issue', number: `#${ids.number}` } as PreviewFact }),
        state: GIT_STATE(j.state, pull && j.merged === true), ...factLine(text(changes), [{ code: 'comments', count: comments }, plural(comments, 'comment')]),
      }
    }
    case 'wikipedia': {
      const j = await fetchJson(`https://${ids.lang}.wikipedia.org/api/rest_v1/page/summary/${enc(ids.title)}`, new RegExp(`^${ids.lang}\\.wikipedia\\.org$`), s)
      const title = str(j.title)
      if (!title) throw new FetchError('no title')
      return { ...none, title, description: str(j.extract, 400), thumbnail: str(obj(j.thumbnail).source, 1000) }
    }
    case 'discord': {
      const j = await fetchJson(`https://discord.com/api/v10/invites/${enc(ids.code)}?with_counts=true`, /^discord\.com$/, s)
      const g = obj(j.guild)
      const name = str(g.name, 100)
      if (!name) throw new FetchError('not a server invite')
      // Discord's own marks: only a server it says is ordinary (nsfw_level 0 or 2) shows its icon
      const adult = !discordShowsIcon(g)
      const icon = typeof g.id === 'string' && /^\d{5,25}$/.test(g.id) && typeof g.icon === 'string' && /^(a_)?[0-9a-f]{32}$/.test(g.icon)
        ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=256` : null
      const members = num(j.approximate_member_count), online = num(j.approximate_presence_count)
      return {
        ...none, title: name, description: str(g.description, 400), thumbnail: adult ? null : icon,
        ...factLine(members !== null ? [{ code: 'members', count: members }, plural(members, 'member')] : null, online !== null ? [{ code: 'online', count: online }, `${thousands(online)} online`] : null),
        // An invite runs out or is taken back: asked again after a day
        keepFor: 24 * 3600 * 1000,
      }
    }
    case 'steam': {
      const j = await fetchJson(`https://store.steampowered.com/api/appdetails?appids=${ids.id}&l=english`, /^store\.steampowered\.com$/, s)
      const entry = obj(j[ids.id])
      const d = obj(entry.data)
      const name = entry.success === true ? str(d.name, 200) : null
      if (!name) throw new FetchError('no such game')
      // Age-gated on Steam: a required age, the adult-only descriptors, or an answer that doesn't say
      const gated = !steamShowsPicture(d)
      const release = obj(d.release_date)
      const developers = Array.isArray(d.developers) ? d.developers : []
      return {
        ...none, title: name, author: str(developers[0], 120),
        description: typeof d.short_description === 'string' ? htmlToText(d.short_description, 400) : null,
        thumbnail: gated ? null : str(d.header_image, 1000),
        ...factLine(d.is_free === true ? [{ code: 'free' }, 'Free to play'] : text(str(obj(d.price_overview).final_formatted, 40)), release.coming_soon === true ? [{ code: 'coming-soon' }, 'Coming soon'] : text(str(release.date, 40))), // i18n-english: the English half, kept once for everyone; its codes (facts, titleFact) beside it
      }
    }
    case 'twitch': {
      if (!ctx.twitch) throw new FetchError('no Twitch app')
      const app = ctx.twitch
      // A channel's information, with its content classification labels: they decide whether its pictures show
      const channelOf = async (id: unknown) => (typeof id === 'string' && /^\d{1,20}$/.test(id) ? (await helix(app, s, `channels?broadcaster_id=${id}`))[0] ?? null : null)
      if (ids.clip) {
        const [c] = await helix(app, s, `clips?id=${enc(ids.clip)}`)
        const title = str(c?.title)
        if (!c || !title) throw new FetchError('no such clip')
        const views = num(c.view_count)
        const shows = twitchShowsPicture(await channelOf(c.broadcaster_id))
        return { ...none, title, author: str(c.broadcaster_name, 120), thumbnail: shows ? str(c.thumbnail_url, 1000) : null, duration: num(c.duration), ...factLine([{ code: 'clip' }, 'Clip'], views !== null ? [{ code: 'views', count: views }, plural(views, 'view')] : null) }
      }
      if (ids.video) {
        const [v] = await helix(app, s, `videos?id=${ids.video}`)
        const title = str(v?.title)
        if (!v || !title) throw new FetchError('no such video')
        const views = num(v.view_count)
        const shows = twitchShowsPicture(await channelOf(v.user_id))
        return { ...none, title, author: str(v.user_name, 120), thumbnail: shows ? twitchPicture(v.thumbnail_url) : null, duration: twitchSeconds(v.duration), ...factLine([{ code: 'past-broadcast' }, 'Past broadcast'], views !== null ? [{ code: 'views', count: views }, plural(views, 'view')] : null) } // i18n-english: the English half, kept once for everyone; its codes (facts, titleFact) beside it
      }
      const [u] = await helix(app, s, `users?login=${enc(ids.channel)}`)
      const name = str(u?.display_name, 120) ?? str(u?.login, 120)
      if (!u || !name || typeof u.id !== 'string' || !/^\d{1,20}$/.test(u.id)) throw new FetchError('no such channel')
      // Live or not changes by the hour: asked again after ten minutes
      const keepFor = 10 * 60 * 1000
      const [live] = await helix(app, s, `streams?user_id=${u.id}`)
      const ch = await channelOf(u.id)
      if (live && live.type === 'live') {
        const viewers = num(live.viewer_count)
        // A live frame only from a stream that says it isn't for mature audiences, on a channel with no adult label
        return {
          ...none, title: str(live.title) ?? name, author: name, state: 'live', thumbnail: twitchShowsPicture(ch, live) ? twitchPicture(live.thumbnail_url) : null, keepFor,
          ...factLine(viewers !== null ? [{ code: 'watching', count: viewers, shown: compact(viewers) }, `${compact(viewers)} watching`] : null, text(str(live.game_name, 80))),
        }
      }
      return {
        ...none, title: str(ch?.title) ?? name, author: name, description: str(u.description, 300), keepFor,
        thumbnail: twitchShowsPicture(ch) ? str(u.offline_image_url, 1000) ?? str(u.profile_image_url, 1000) : null, ...factLine([{ code: 'offline' }, 'Offline'], text(str(ch?.game_name, 80))),
      }
    }
    case 'dailymotion': {
      const j = await fetchJson(`https://api.dailymotion.com/video/${ids.id}?fields=id,title,owner.screenname,thumbnail_480_url,duration,explicit`, /^api\.dailymotion\.com$/, s)
      const title = str(j.title)
      if (!title) throw new FetchError('no title')
      return { ...none, title, author: str(j['owner.screenname'], 120), thumbnail: dailymotionShowsPicture(j) ? str(j.thumbnail_480_url, 1000) : null, duration: num(j.duration) }
    }
    case 'archive': {
      const j = await fetchJson(`https://archive.org/metadata/${enc(ids.id)}/metadata`, /^archive\.org$/, s)
      const r = obj(j.result)
      const first = (v: unknown) => (Array.isArray(v) ? v[0] : v)
      const title = str(first(r.title))
      if (!title) throw new FetchError('no such item')
      const mediaType = str(r.mediatype, 20)
      const description = first(r.description)
      return {
        ...none, title, author: str(first(r.creator), 120), mediaType,
        description: typeof description === 'string' ? htmlToText(description, 400) : null,
        // Its picture, at the Archive's own fixed address for the item
        thumbnail: `https://archive.org/services/img/${enc(ids.id)}`,
        ...factLine(mediaType && ARCHIVE_KINDS[mediaType] ? [ARCHIVE_CODES[mediaType], ARCHIVE_KINDS[mediaType]] : null, text(str(r.year, 10) ?? str(r.date, 20))),
      }
    }
    case 'openstreetmap': {
      // Nothing to ask: the map itself loads from OpenStreetMap when you open it
      const lat = Number(ids.mlat ?? ids.lat), lon = Number(ids.mlon ?? ids.lon)
      const where = `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? 'E' : 'W'}`
      return { ...none, title: ids.mlat ? 'A pin on the map' : 'A map', titleFact: { code: ids.mlat ? 'map-pin' : 'map' }, description: where, ...factLine([{ code: 'zoom', count: Number(ids.zoom) }, `Zoom ${ids.zoom}`]) } // i18n-english: the English half, kept once for everyone; its codes (facts, titleFact) beside it
    }
  }
}
