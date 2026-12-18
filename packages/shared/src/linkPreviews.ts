/*
 * Link previews (3.21), for two short lists of known sites only (0.9.15). A
 * link is matched here, strictly: only its site's own addresses, and only
 * the ids a preview needs (checked by pattern). The server then asks that
 * site's own API for the preview at a fixed address; players are built from
 * the ids, never taken from what a site sends back.
 */

import { tk } from './i18n/index.js'
import { linksIn } from './markdown.js'

export type PreviewProvider =
  // The trusted list: the picture shown
  | 'youtube' | 'vimeo' | 'spotify' | 'soundcloud' | 'github' | 'wikipedia'
  | 'discord' | 'steam' | 'twitch' | 'tiktok' | 'gitlab' | 'codeberg' | 'applemusic' | 'applepodcasts' | 'mixcloud'
  | 'dailymotion' | 'loom' | 'figma' | 'pinterest' | 'archive' | 'openstreetmap'
  // The looser list (0.9.15): off until an Admin turns it on; pictures and players wait for a click
  | 'reddit' | 'x' | 'bluesky' | 'tumblr' | 'flickr' | 'imgur' | 'streamable' | 'giphy'

/** Which list a site is on (0.9.15): `looser` is off until an Admin turns it on, and holds pictures back. */
export type PreviewList = 'trusted' | 'looser'

export interface PreviewMatch {
  provider: PreviewProvider
  // One address per thing (the cache key), e.g. https://www.youtube.com/watch?v=ID
  canonical: string
  // What the provider's API needs
  ids: Record<string, string>
}

/** The sites, as shown in Instance admin and settings, in each list's order: their own names, but Discord's invites (a phrase for the catalog: `t(site.name)` where drawn). */
export const PREVIEW_SITES: { provider: PreviewProvider; name: string; list: PreviewList }[] = [
  { provider: 'youtube', name: 'YouTube', list: 'trusted' }, { provider: 'vimeo', name: 'Vimeo', list: 'trusted' },
  { provider: 'spotify', name: 'Spotify', list: 'trusted' }, { provider: 'soundcloud', name: 'SoundCloud', list: 'trusted' },
  { provider: 'github', name: 'GitHub', list: 'trusted' }, { provider: 'wikipedia', name: 'Wikipedia', list: 'trusted' },
  { provider: 'discord', name: tk('Discord invites'), list: 'trusted' }, { provider: 'steam', name: 'Steam', list: 'trusted' },
  { provider: 'twitch', name: 'Twitch', list: 'trusted' }, { provider: 'tiktok', name: 'TikTok', list: 'trusted' },
  { provider: 'gitlab', name: 'GitLab', list: 'trusted' }, { provider: 'codeberg', name: 'Codeberg', list: 'trusted' },
  { provider: 'applemusic', name: 'Apple Music', list: 'trusted' }, { provider: 'applepodcasts', name: 'Apple Podcasts', list: 'trusted' }, // i18n-english: the sites' own names
  { provider: 'mixcloud', name: 'Mixcloud', list: 'trusted' }, { provider: 'dailymotion', name: 'Dailymotion', list: 'trusted' },
  { provider: 'loom', name: 'Loom', list: 'trusted' }, { provider: 'figma', name: 'Figma', list: 'trusted' },
  { provider: 'pinterest', name: 'Pinterest', list: 'trusted' }, { provider: 'archive', name: 'Internet Archive', list: 'trusted' }, // i18n-english: the sites' own names
  { provider: 'openstreetmap', name: 'OpenStreetMap', list: 'trusted' },
  { provider: 'reddit', name: 'Reddit', list: 'looser' }, { provider: 'x', name: 'X', list: 'looser' },
  { provider: 'bluesky', name: 'Bluesky', list: 'looser' }, { provider: 'tumblr', name: 'Tumblr', list: 'looser' },
  { provider: 'flickr', name: 'Flickr', list: 'looser' }, { provider: 'imgur', name: 'Imgur', list: 'looser' },
  { provider: 'streamable', name: 'Streamable', list: 'looser' }, { provider: 'giphy', name: 'Giphy', list: 'looser' },
]

/** The list a site is on. */
export const previewListOf = (provider: PreviewProvider): PreviewList => PREVIEW_SITES.find((s) => s.provider === provider)?.list ?? 'trusted'

/** Previews one message shows at most. */
export const MAX_PREVIEWS_PER_MESSAGE = 3

/**
 * The links of a message that get previews, as their canonical addresses: its first MAX_PREVIEWS_PER_MESSAGE links to
 * the two lists' sites (the looser list's only while it's on), each once. The app asks for these, and the server
 * (0.10.0, S26) fetches a preview only for a link that is one of them in a message the asker reads.
 */
export function previewLinksOf(content: string, looser: boolean): string[] {
  if (!content.includes('http')) return []
  const seen = new Set<string>()
  for (const href of linksIn(content)) {
    const match = matchPreviewLink(href)
    if (match && (looser || previewListOf(match.provider) === 'trusted')) seen.add(match.canonical)
    if (seen.size === MAX_PREVIEWS_PER_MESSAGE) break
  }
  return [...seen]
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/
// A slug as it stands in a path: letters, digits and what a percent-encoded name leaves
const SLUG = /^[A-Za-z0-9%._~-]{1,200}$/
const SPOTIFY_TYPES = new Set(['track', 'album', 'playlist', 'episode', 'show', 'artist'])
const DIGITS = (min: number, max: number) => new RegExp(`^\\d{${min},${max}}$`)

// First path segments that are a site's own pages, not an account or a channel
const TWITCH_PAGES = new Set(['directory', 'videos', 'settings', 'p', 'search', 'downloads', 'jobs', 'turbo', 'prime', 'subscriptions', 'inventory', 'wallet', 'friends', 'messages', 'login', 'signup', 'store', 'drops', 'payments', 'popout', 'embed', 'team', 'moderator', 'u', 'broadcast'])
const GITLAB_PAGES = new Set(['explore', 'users', 'dashboard', 'help', '-', 'groups', 'search', 'admin', 'projects', 'api', 'assets', 'uploads', 'oauth', 'profile', 'snippets'])
const CODEBERG_PAGES = new Set(['explore', 'user', 'org', 'api', 'admin', 'repo', 'notifications', 'assets', 'avatars', 'attachments', '-', 'login', 'issues', 'pulls', 'milestones'])
const MIXCLOUD_PAGES = new Set(['discover', 'upload', 'dashboard', 'settings', 'search', 'select', 'categories', 'live', 'pro', 'about', 'developers', 'tag', 'genres', 'favorites', 'notifications', 'messages'])
const MIXCLOUD_TABS = new Set(['uploads', 'favorites', 'listens', 'followers', 'following', 'playlists', 'stream', 'posts', 'reposts', 'hosts', 'live'])
const TUMBLR_PAGES = new Set(['dashboard', 'explore', 'tagged', 'search', 'settings', 'blog', 'likes', 'following', 'inbox', 'new', 'login', 'register', 'policy', 'privacy', 'help', 'about', 'docs', 'oembed'])
const IMGUR_PAGES = new Set(['upload', 'user', 'search', 'random', 'signin', 'register', 'privacy', 'rules', 'about', 'emerald', 'memegen', 'vidgif', 'apps', 'blog', 'help'])
const STREAMABLE_PAGES = new Set(['login', 'signup', 'upload', 'settings', 'pricing', 'about', 'terms', 'privacy', 'blog', 'videos', 'documentation', 'clipper', 'tools'])
const APPLE_MUSIC_TYPES = new Set(['album', 'playlist', 'song', 'music-video', 'artist'])
const FIGMA_KINDS = new Set(['file', 'design', 'proto', 'board', 'slides'])
const PINTEREST_HOST = /^(?:(?:www|[a-z]{2})\.)?pinterest\.(?:com|ca|co\.uk|com\.au|de|fr|es|it|jp|com\.mx|nz|ie|at|ch|pt|se|dk|nl|cl|ph|co\.kr|com\.br|in)$/

/** A coordinate as the canonical address writes it: five decimals at most, no trailing zeros. */
const coord = (n: number) => String(Number(n.toFixed(5)))

/** Whether a link is one we preview, and what for. */
export function matchPreviewLink(href: string): PreviewMatch | null {
  let url: URL
  try { url = new URL(href) } catch { return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || (url.port && url.port !== '443' && url.port !== '80')) return null
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split('/').filter(Boolean)

  // YouTube: watch?v=, youtu.be/ID, /shorts/ID, /embed/ID
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtube-nocookie.com'].includes(host)) {
    const id = host === 'youtu.be' ? parts[0]
      : parts[0] === 'watch' ? url.searchParams.get('v')
      : ['shorts', 'embed', 'live'].includes(parts[0]) ? parts[1] : null
    if (!id || !YT_ID.test(id)) return null
    return { provider: 'youtube', canonical: `https://www.youtube.com/watch?v=${id}`, ids: { id } }
  }
  // Vimeo: vimeo.com/123456789 (and /channels/x/123)
  if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
    const id = [...parts].reverse().find((p) => /^\d{1,12}$/.test(p))
    if (!id) return null
    return { provider: 'vimeo', canonical: `https://vimeo.com/${id}`, ids: { id } }
  }
  // Spotify: open.spotify.com/(intl-xx/)?<type>/<id>
  if (host === 'open.spotify.com') {
    const p = parts[0]?.startsWith('intl-') ? parts.slice(1) : parts
    const [type, id] = p
    if (!type || !SPOTIFY_TYPES.has(type) || !id || !/^[A-Za-z0-9]{22}$/.test(id)) return null
    return { provider: 'spotify', canonical: `https://open.spotify.com/${type}/${id}`, ids: { type, id } }
  }
  // SoundCloud: soundcloud.com/<user>/<track> or /<user>/sets/<set>
  if (host === 'soundcloud.com' || host === 'www.soundcloud.com' || host === 'm.soundcloud.com') {
    const path = parts[1] === 'sets' ? parts.slice(0, 3) : parts.slice(0, 2)
    if (path.length < 2 || !path.every((s) => SEGMENT.test(s))) return null
    return { provider: 'soundcloud', canonical: `https://soundcloud.com/${path.join('/')}`, ids: { path: path.join('/') } }
  }
  // GitHub: a repository, an issue or a pull request
  if (host === 'github.com' || host === 'www.github.com') {
    const [owner, repo, kind, number] = parts
    if (!owner || !repo || !SEGMENT.test(owner) || !SEGMENT.test(repo)) return null
    const name = repo.replace(/\.git$/, '')
    if ((kind === 'issues' || kind === 'pull') && number && /^\d{1,9}$/.test(number)) {
      return { provider: 'github', canonical: `https://github.com/${owner}/${name}/${kind}/${number}`, ids: { owner, repo: name, kind, number } }
    }
    if (parts.length > 2) return null
    return { provider: 'github', canonical: `https://github.com/${owner}/${name}`, ids: { owner, repo: name } }
  }
  // Wikipedia: <lang>.wikipedia.org/wiki/<Title>
  const wiki = host.match(/^([a-z]{2,3}(?:-[a-z]{2,8})?)(?:\.m)?\.wikipedia\.org$/)
  if (wiki && parts[0] === 'wiki' && parts[1]) {
    let title: string
    try { title = decodeURIComponent(parts.slice(1).join('/')) } catch { return null }
    if (!title || title.length > 250 || /[#<>[\]{}|]/.test(title) || /^(Special|File|Talk|User|Wikipedia|Template|Help|Category|Portal|Draft):/i.test(title)) return null
    const lang = wiki[1]
    return { provider: 'wikipedia', canonical: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`, ids: { lang, title: title.replace(/ /g, '_') } }
  }
  // Discord invites: discord.gg/<code>, discord.com/invite/<code>
  if (host === 'discord.gg' || ['discord.com', 'www.discord.com', 'discordapp.com', 'www.discordapp.com'].includes(host)) {
    const code = host === 'discord.gg' ? (parts.length === 1 ? parts[0] : null) : (parts[0] === 'invite' && parts.length === 2 ? parts[1] : null)
    if (!code || !/^[A-Za-z0-9-]{2,32}$/.test(code)) return null
    return { provider: 'discord', canonical: `https://discord.gg/${code}`, ids: { code } }
  }
  // Steam: store.steampowered.com/app/<id>(/<name>)
  if (host === 'store.steampowered.com') {
    if (parts[0] !== 'app' || !parts[1] || !DIGITS(1, 10).test(parts[1])) return null
    return { provider: 'steam', canonical: `https://store.steampowered.com/app/${parts[1]}`, ids: { id: parts[1] } }
  }
  // Twitch: a channel, a past broadcast (/videos/<id>) or a clip (clips.twitch.tv/<slug>, /<channel>/clip/<slug>)
  if (['twitch.tv', 'www.twitch.tv', 'm.twitch.tv', 'clips.twitch.tv'].includes(host)) {
    const clip = host === 'clips.twitch.tv' ? (parts.length === 1 ? parts[0] : null) : parts[1] === 'clip' && parts.length === 3 ? parts[2] : null
    if (clip !== null) {
      if (!clip || !/^[A-Za-z0-9_-]{4,100}$/.test(clip)) return null
      return { provider: 'twitch', canonical: `https://clips.twitch.tv/${clip}`, ids: { clip } }
    }
    if (host === 'clips.twitch.tv') return null
    if (parts[0] === 'videos' && parts.length === 2 && DIGITS(1, 15).test(parts[1])) {
      return { provider: 'twitch', canonical: `https://www.twitch.tv/videos/${parts[1]}`, ids: { video: parts[1] } }
    }
    const login = parts[0]?.toLowerCase()
    if (parts.length !== 1 || !login || !/^[a-z0-9_]{3,25}$/.test(login) || TWITCH_PAGES.has(login)) return null
    return { provider: 'twitch', canonical: `https://www.twitch.tv/${login}`, ids: { channel: login } }
  }
  // TikTok: www.tiktok.com/@<user>/video/<id>
  if (host === 'www.tiktok.com' || host === 'tiktok.com' || host === 'm.tiktok.com') {
    const [at, kind, id] = parts
    if (parts.length !== 3 || !at?.startsWith('@') || !/^@[A-Za-z0-9_.]{2,24}$/.test(at) || kind !== 'video' || !DIGITS(15, 25).test(id)) return null
    return { provider: 'tiktok', canonical: `https://www.tiktok.com/${at}/video/${id}`, ids: { user: at.slice(1), id } }
  }
  // GitLab: a project (its group and subgroups too), an issue or a merge request
  if (host === 'gitlab.com' || host === 'www.gitlab.com') {
    const dash = parts.indexOf('-')
    const path = (dash >= 0 ? parts.slice(0, dash) : parts).map((s, i, all) => (i === all.length - 1 ? s.replace(/\.git$/, '') : s))
    if (path.length < 2 || path.length > 6 || !path.every((s) => SEGMENT.test(s)) || GITLAB_PAGES.has(path[0].toLowerCase())) return null
    const project = path.join('/')
    if (dash >= 0) {
      const [kind, number] = parts.slice(dash + 1)
      if ((kind !== 'issues' && kind !== 'merge_requests') || !number || !DIGITS(1, 9).test(number)) return null
      return { provider: 'gitlab', canonical: `https://gitlab.com/${project}/-/${kind}/${number}`, ids: { project, kind, number } }
    }
    return { provider: 'gitlab', canonical: `https://gitlab.com/${project}`, ids: { project } }
  }
  // Codeberg: a repository, an issue or a pull request
  if (host === 'codeberg.org' || host === 'www.codeberg.org') {
    const [owner, repo, kind, number] = parts
    if (!owner || !repo || !SEGMENT.test(owner) || !SEGMENT.test(repo) || CODEBERG_PAGES.has(owner.toLowerCase())) return null
    const name = repo.replace(/\.git$/, '')
    if ((kind === 'issues' || kind === 'pulls') && number && DIGITS(1, 9).test(number)) {
      return { provider: 'codeberg', canonical: `https://codeberg.org/${owner}/${name}/${kind}/${number}`, ids: { owner, repo: name, kind, number } }
    }
    if (parts.length > 2) return null
    return { provider: 'codeberg', canonical: `https://codeberg.org/${owner}/${name}`, ids: { owner, repo: name } }
  }
  // Apple Music: music.apple.com/<country>/<album|playlist|song|music-video|artist>/(<name>/)<id>(?i=<song>). The name
  // is anything the poster typed (Apple reads the id alone), so it's left out: one row and one player path per id.
  if (host === 'music.apple.com') {
    const [cc, type, ...rest] = parts
    if (!cc || !/^[a-z]{2}$/.test(cc) || !type || !APPLE_MUSIC_TYPES.has(type) || rest.length < 1 || rest.length > 2) return null
    const id = rest[rest.length - 1]
    const slug = rest.length === 2 ? rest[0] : null
    if ((slug && !SLUG.test(slug)) || !(type === 'playlist' ? /^pl\.[A-Za-z0-9.-]{10,60}$/ : DIGITS(1, 15)).test(id)) return null
    const song = url.searchParams.get('i')
    const i = song && DIGITS(1, 15).test(song) && type === 'album' ? song : null
    const path = `${cc}/${type}/${id}${i ? `?i=${i}` : ''}`
    return { provider: 'applemusic', canonical: `https://music.apple.com/${path}`, ids: { path, one: type === 'song' || i ? '1' : '' } }
  }
  // Apple Podcasts: podcasts.apple.com/<country>/podcast/(<name>/)id<digits>(?i=<episode>), the name left out the same way
  if (host === 'podcasts.apple.com') {
    const [cc, type, ...rest] = parts
    if (!cc || !/^[a-z]{2}$/.test(cc) || type !== 'podcast' || rest.length < 1 || rest.length > 2) return null
    const id = rest[rest.length - 1]
    const slug = rest.length === 2 ? rest[0] : null
    if ((slug && !SLUG.test(slug)) || !/^id\d{1,15}$/.test(id)) return null
    const episode = url.searchParams.get('i')
    const i = episode && DIGITS(1, 15).test(episode) ? episode : null
    const path = `${cc}/podcast/${id}${i ? `?i=${i}` : ''}`
    return { provider: 'applepodcasts', canonical: `https://podcasts.apple.com/${path}`, ids: { path, one: i ? '1' : '' } }
  }
  // Mixcloud: www.mixcloud.com/<user>/<show>/
  if (host === 'www.mixcloud.com' || host === 'mixcloud.com' || host === 'm.mixcloud.com') {
    const [user, show] = parts
    if (parts.length !== 2 || !SEGMENT.test(user) || !SEGMENT.test(show) || MIXCLOUD_PAGES.has(user.toLowerCase()) || MIXCLOUD_TABS.has(show.toLowerCase())) return null
    return { provider: 'mixcloud', canonical: `https://www.mixcloud.com/${user}/${show}/`, ids: { user, show } }
  }
  // Dailymotion: www.dailymotion.com/video/<id>, dai.ly/<id>
  if (host === 'www.dailymotion.com' || host === 'dailymotion.com' || host === 'dai.ly') {
    const id = host === 'dai.ly' ? (parts.length === 1 ? parts[0] : null) : parts[0] === 'video' && parts.length === 2 ? parts[1] : null
    if (!id || !/^x[0-9a-z]{4,12}$/.test(id)) return null
    return { provider: 'dailymotion', canonical: `https://www.dailymotion.com/video/${id}`, ids: { id } }
  }
  // Loom: www.loom.com/share/<id> (or /embed/<id>)
  if (host === 'www.loom.com' || host === 'loom.com') {
    if ((parts[0] !== 'share' && parts[0] !== 'embed') || parts.length !== 2 || !/^[0-9a-f]{32}$/.test(parts[1])) return null
    return { provider: 'loom', canonical: `https://www.loom.com/share/${parts[1]}`, ids: { id: parts[1] } }
  }
  // Figma: www.figma.com/<file|design|proto|board|slides>/<key>(/<name>)(?node-id=)
  if (host === 'www.figma.com' || host === 'figma.com') {
    const [kind, key] = parts
    if (!kind || !FIGMA_KINDS.has(kind) || !key || !/^[A-Za-z0-9]{15,40}$/.test(key) || parts.length > 3) return null
    const node = url.searchParams.get('node-id')
    const n = node && /^\d{1,10}[-:]\d{1,10}$/.test(node) ? node.replace(':', '-') : null
    return { provider: 'figma', canonical: `https://www.figma.com/${kind}/${key}${n ? `?node-id=${n}` : ''}`, ids: { kind, key, ...(n && { node: n }) } }
  }
  // Pinterest: www.pinterest.com/pin/<id>/ (and its countries' addresses)
  if (PINTEREST_HOST.test(host)) {
    if (parts[0] !== 'pin' || parts.length !== 2 || !DIGITS(5, 20).test(parts[1])) return null
    return { provider: 'pinterest', canonical: `https://www.pinterest.com/pin/${parts[1]}/`, ids: { id: parts[1] } }
  }
  // Internet Archive: archive.org/details/<identifier>
  if (host === 'archive.org' || host === 'www.archive.org') {
    if (parts[0] !== 'details' || !parts[1] || !/^[A-Za-z0-9._-]{1,100}$/.test(parts[1]) || /^\.+$/.test(parts[1])) return null
    return { provider: 'archive', canonical: `https://archive.org/details/${parts[1]}`, ids: { id: parts[1] } }
  }
  // OpenStreetMap: #map=<zoom>/<lat>/<lon>, with ?mlat=&mlon= for a pin
  if (host === 'www.openstreetmap.org' || host === 'openstreetmap.org' || host === 'osm.org' || host === 'www.osm.org') {
    if (parts.length) return null
    const view = url.hash.match(/(?:^#|&)map=(\d{1,2})\/(-?\d{1,2}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)(?:&|$)/)
    const mlat = url.searchParams.get('mlat'), mlon = url.searchParams.get('mlon')
    const pin = mlat !== null && mlon !== null && /^-?\d{1,2}(\.\d+)?$/.test(mlat) && /^-?\d{1,3}(\.\d+)?$/.test(mlon) ? [Number(mlat), Number(mlon)] : null
    if (!view && !pin) return null
    const zoom = view ? Number(view[1]) : 15
    const lat = view ? Number(view[2]) : pin![0], lon = view ? Number(view[3]) : pin![1]
    const ok = (la: number, lo: number) => Math.abs(la) <= 85 && Math.abs(lo) <= 180
    if (zoom > 19 || !ok(lat, lon) || (pin && !ok(pin[0], pin[1]))) return null
    const ids = { zoom: String(zoom), lat: coord(lat), lon: coord(lon), ...(pin && { mlat: coord(pin[0]), mlon: coord(pin[1]) }) }
    return { provider: 'openstreetmap', canonical: `https://www.openstreetmap.org/${pin ? `?mlat=${ids.mlat}&mlon=${ids.mlon}` : ''}#map=${ids.zoom}/${ids.lat}/${ids.lon}`, ids }
  }
  // Reddit: www.reddit.com/r/<sub>/comments/<id>(/<title>)
  if (['www.reddit.com', 'reddit.com', 'old.reddit.com', 'new.reddit.com', 'm.reddit.com', 'np.reddit.com'].includes(host)) {
    const [r, sub, comments, id] = parts
    if (r !== 'r' || !sub || !/^[A-Za-z0-9_]{2,21}$/.test(sub) || comments !== 'comments' || !id || !/^[a-z0-9]{4,10}$/.test(id) || parts.length > 5) return null
    if (parts[4] && !SLUG.test(parts[4])) return null
    return { provider: 'reddit', canonical: `https://www.reddit.com/r/${sub}/comments/${id}/`, ids: { sub, id } }
  }
  // X: x.com/<user>/status/<id> (twitter.com too)
  if (['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(host)) {
    const [user, status, id] = parts
    if (!user || !/^[A-Za-z0-9_]{1,15}$/.test(user) || status !== 'status' || !id || !DIGITS(5, 25).test(id)) return null
    if (parts.length > 3 && !(parts.length === 5 && (parts[3] === 'photo' || parts[3] === 'video') && /^\d$/.test(parts[4]))) return null
    return { provider: 'x', canonical: `https://x.com/${user}/status/${id}`, ids: { user, id } }
  }
  // Bluesky: bsky.app/profile/<handle or did>/post/<key>
  if (host === 'bsky.app') {
    const [profile, actor, post, key] = parts
    if (profile !== 'profile' || post !== 'post' || parts.length !== 4 || !key || !/^[A-Za-z0-9._~-]{1,64}$/.test(key)) return null
    if (!actor || !(/^(?=.{3,253}$)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(actor) || /^did:(plc|web):[A-Za-z0-9._%-]{1,200}$/.test(actor))) return null
    return { provider: 'bluesky', canonical: `https://bsky.app/profile/${actor}/post/${key}`, ids: { actor, key } }
  }
  // Tumblr: www.tumblr.com/<blog>/<id>(/<slug>), <blog>.tumblr.com/post/<id>(/<slug>)
  const tumblr = host.match(/^([a-z0-9-]{1,32})\.tumblr\.com$/)
  if (host === 'www.tumblr.com' || host === 'tumblr.com' || (tumblr && tumblr[1] !== 'www')) {
    const [blog, id] = tumblr && tumblr[1] !== 'www' ? (parts[0] === 'post' ? [tumblr[1], parts[1]] : [null, null]) : parts
    if (!blog || !/^[A-Za-z0-9-]{1,32}$/.test(blog) || TUMBLR_PAGES.has(blog.toLowerCase()) || !id || !DIGITS(5, 20).test(id)) return null
    return { provider: 'tumblr', canonical: `https://www.tumblr.com/${blog.toLowerCase()}/${id}`, ids: { blog: blog.toLowerCase(), id } }
  }
  // Flickr: www.flickr.com/photos/<user>/<id>
  if (host === 'www.flickr.com' || host === 'flickr.com') {
    const [photos, user, id] = parts
    if (photos !== 'photos' || !user || !/^[A-Za-z0-9@_-]{1,60}$/.test(user) || !id || !DIGITS(4, 20).test(id)) return null
    return { provider: 'flickr', canonical: `https://www.flickr.com/photos/${user}/${id}/`, ids: { user, id } }
  }
  // Imgur: imgur.com/<id>, /a/<id>, /gallery/(<title>-)<id>
  if (host === 'imgur.com' || host === 'www.imgur.com' || host === 'm.imgur.com') {
    const kind = parts.length === 2 && (parts[0] === 'a' || parts[0] === 'gallery') ? `${parts[0]}/` : parts.length === 1 ? '' : null
    const last = parts[parts.length - 1] ?? ''
    const id = kind === 'gallery/' || kind === 'a/' ? last.split('-').pop()! : last
    if (kind === null || !/^[A-Za-z0-9]{5,10}$/.test(id) || (kind === '' && IMGUR_PAGES.has(id.toLowerCase()))) return null
    return { provider: 'imgur', canonical: `https://imgur.com/${kind}${id}`, ids: { kind, id } }
  }
  // Streamable: streamable.com/<id> (or /e/<id>, /o/<id>)
  if (host === 'streamable.com' || host === 'www.streamable.com') {
    const id = parts.length === 1 ? parts[0] : parts.length === 2 && (parts[0] === 'e' || parts[0] === 'o') ? parts[1] : null
    if (!id || !/^[a-z0-9]{3,10}$/.test(id) || (parts.length === 1 && STREAMABLE_PAGES.has(id))) return null
    return { provider: 'streamable', canonical: `https://streamable.com/${id}`, ids: { id } }
  }
  // Giphy: giphy.com/gifs/(<title>-)<id>
  if (host === 'giphy.com' || host === 'www.giphy.com') {
    if (parts[0] !== 'gifs' || parts.length !== 2) return null
    const id = parts[1].split('-').pop()!
    if (!/^[A-Za-z0-9]{6,24}$/.test(id)) return null
    return { provider: 'giphy', canonical: `https://giphy.com/gifs/${id}`, ids: { id } }
  }
  return null
}

/** What a player needs to know beyond the link: the instance's own host (Twitch), and an Archive item's kind. */
export interface PlayerContext { parent?: string; mediaType?: string | null }

/** The map OpenStreetMap draws around a view: a box about two tiles wide at its zoom. */
function osmBox(ids: Record<string, string>) {
  const lat = Number(ids.lat), lon = Number(ids.lon)
  const w = Math.min(180, 360 / 2 ** Number(ids.zoom)), h = w * 0.6
  return [lon - w, lat - h / 2, lon + w, lat + h / 2].map((n) => n.toFixed(5)).join(',')
}

/** The player to load when you press play (only then), built from the ids. */
export function playerFor(match: PreviewMatch, ctx: PlayerContext = {}): string | null {
  const { ids } = match
  const enc = encodeURIComponent
  switch (match.provider) {
    case 'youtube': return `https://www.youtube-nocookie.com/embed/${ids.id}?autoplay=1&rel=0`
    case 'vimeo': return `https://player.vimeo.com/video/${ids.id}?autoplay=1&dnt=1`
    case 'spotify': return `https://open.spotify.com/embed/${ids.type}/${ids.id}`
    case 'soundcloud': return `https://w.soundcloud.com/player/?url=${enc(`https://soundcloud.com/${ids.path}`)}&auto_play=true&visual=false`
    case 'twitch': {
      // Twitch plays only inside the page it names (`parent`): this instance's own
      if (!ctx.parent) return null
      const parent = enc(ctx.parent)
      if (ids.clip) return `https://clips.twitch.tv/embed?clip=${enc(ids.clip)}&parent=${parent}&autoplay=true`
      if (ids.video) return `https://player.twitch.tv/?video=${ids.video}&parent=${parent}&autoplay=true`
      return `https://player.twitch.tv/?channel=${ids.channel}&parent=${parent}&autoplay=true`
    }
    case 'tiktok': return `https://www.tiktok.com/player/v1/${ids.id}?autoplay=1&rel=0`
    case 'applemusic': return `https://embed.music.apple.com/${ids.path}`
    case 'applepodcasts': return `https://embed.podcasts.apple.com/${ids.path}`
    case 'mixcloud': return `https://www.mixcloud.com/widget/iframe/?hide_cover=1&autoplay=1&feed=${enc(match.canonical)}`
    case 'dailymotion': return `https://www.dailymotion.com/embed/video/${ids.id}?autoplay=1`
    case 'loom': return `https://www.loom.com/embed/${ids.id}?autoplay=1`
    case 'figma': return `https://embed.figma.com/${ids.kind === 'file' ? 'design' : ids.kind}/${ids.key}?embed-host=slandr${ids.node ? `&node-id=${ids.node}` : ''}`
    case 'pinterest': return `https://assets.pinterest.com/ext/embed.html?id=${ids.id}`
    case 'archive':
      // Films and sound only: a book or a collection has no player
      if (ctx.mediaType === 'movies') return `https://archive.org/embed/${ids.id}`
      if (ctx.mediaType === 'audio' || ctx.mediaType === 'etree') return `https://archive.org/embed/${ids.id}?playlist=1&list_height=120`
      return null
    case 'openstreetmap':
      return `https://www.openstreetmap.org/export/embed.html?bbox=${osmBox(ids)}&layer=mapnik${ids.mlat ? `&marker=${ids.mlat},${ids.mlon}` : ''}`
    case 'streamable': return `https://streamable.com/e/${ids.id}?autoplay=1`
    default: return null
  }
}

/**
 * How a player sits in the card: `video` is 16:9 with the picture to press, `tall` is 9:16 (TikTok), a number is
 * a bar or a frame that high, in pixels.
 */
export function playerSizeFor(match: PreviewMatch, ctx: PlayerContext = {}): 'video' | 'tall' | number | null {
  switch (match.provider) {
    case 'youtube': case 'vimeo': case 'twitch': case 'dailymotion': case 'loom': case 'streamable': return 'video'
    case 'tiktok': return 'tall'
    case 'spotify': return 152
    case 'soundcloud': return 166
    case 'mixcloud': return 120
    case 'applemusic': case 'applepodcasts': return match.ids.one ? 175 : 450
    case 'figma': return 450
    case 'pinterest': return 480
    case 'openstreetmap': return 320
    case 'archive': return ctx.mediaType === 'movies' ? 'video' : ctx.mediaType === 'audio' || ctx.mediaType === 'etree' ? 180 : null
    default: return null
  }
}

/** Where players come from: the frame-src the app's security policy allows. */
export const PLAYER_ORIGINS = [
  'https://www.youtube-nocookie.com', 'https://player.vimeo.com', 'https://open.spotify.com', 'https://w.soundcloud.com',
  'https://player.twitch.tv', 'https://clips.twitch.tv', 'https://www.tiktok.com', 'https://embed.music.apple.com', 'https://embed.podcasts.apple.com',
  'https://www.mixcloud.com', 'https://www.dailymotion.com', 'https://www.loom.com', 'https://embed.figma.com', 'https://assets.pinterest.com',
  'https://archive.org', 'https://www.openstreetmap.org', 'https://streamable.com',
]

/** A preview, as the client sees it. */
export interface LinkPreview {
  provider: PreviewProvider
  // The looser list's pictures and players wait for a click, except in a channel marked 18 and over (0.9.15)
  list: PreviewList
  url: string
  site: string
  title: string
  description: string | null
  author: string | null
  // A post's own words, as plain text (the looser list, 0.9.15): never HTML
  text: string | null
  // Served by Slandr (never loaded from the site)
  thumbnailUrl: string | null
  thumbnailWidth: number | null
  thumbnailHeight: number | null
  // Video and audio: loaded only when you press play
  player: string | null
  playerSize: 'video' | 'tall' | number | null
  duration: number | null
  // GitHub, GitLab and Codeberg issues and pull requests; a Twitch channel that's live
  state: 'open' | 'closed' | 'merged' | 'live' | null
  detail: string | null
  /**
   * `detail`'s parts and a made-up title, as codes the app says in its reader's language (0.9.20): a preview is kept
   * once for everyone, so its own words are English (`detail`, `title`), and these say the same in any language.
   * Only when there are some.
   */
  facts?: PreviewFact[]
  titleFact?: PreviewFact
}
/** One part of a preview's line (0.9.20): what Slandr says (a code, with its number or name), or the site's own text */
export type PreviewFact =
  | { code: 'comments' | 'forks' | 'members' | 'online' | 'views' | 'zoom'; count: number; shown?: string }
  | { code: 'free' | 'coming-soon' | 'clip' | 'past-broadcast' | 'offline' | 'film' | 'audio' | 'live-music' | 'book' | 'images' | 'software' | 'collection' | 'web' | 'data' | 'map' | 'map-pin' }
  | { code: 'watching'; count: number; shown: string }
  | { code: 'pin-by'; name: string }
  | { code: 'pull-request' | 'issue' | 'merge-request'; number: string }
  | { code: 'text'; text: string }
