// Link previews (3.21): which links are previewed, and what's taken from them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchPreviewLink as m, playerFor } from '../dist/index.js'

test('YouTube', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10', 'https://youtu.be/dQw4w9WgXcQ?si=x', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'http://youtube.com/embed/dQw4w9WgXcQ']) {
    assert.deepEqual(m(u), { provider: 'youtube', canonical: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', ids: { id: 'dQw4w9WgXcQ' } }, u)
  }
  assert.equal(m('https://www.youtube.com/watch?v=short'), null)
  assert.equal(m('https://www.youtube.com/channel/abc'), null)
  assert.equal(playerFor(m('https://youtu.be/dQw4w9WgXcQ')), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0')
})

test('Vimeo, Spotify, SoundCloud', () => {
  assert.deepEqual(m('https://vimeo.com/channels/staffpicks/76979871'), { provider: 'vimeo', canonical: 'https://vimeo.com/76979871', ids: { id: '76979871' } })
  assert.deepEqual(m('https://open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M?si=1'), { provider: 'spotify', canonical: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', ids: { type: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' } })
  assert.equal(m('https://open.spotify.com/user/someone'), null)
  assert.deepEqual(m('https://soundcloud.com/artist/a-track?in=x'), { provider: 'soundcloud', canonical: 'https://soundcloud.com/artist/a-track', ids: { path: 'artist/a-track' } })
  assert.equal(m('https://soundcloud.com/artist'), null)
})

test('GitHub and Wikipedia', () => {
  assert.deepEqual(m('https://github.com/owner/repo.git'), { provider: 'github', canonical: 'https://github.com/owner/repo', ids: { owner: 'owner', repo: 'repo' } })
  assert.deepEqual(m('https://github.com/o/r/pull/42/files'), { provider: 'github', canonical: 'https://github.com/o/r/pull/42', ids: { owner: 'o', repo: 'r', kind: 'pull', number: '42' } })
  assert.equal(m('https://github.com/o/r/blob/main/x.ts'), null)
  assert.deepEqual(m('https://en.wikipedia.org/wiki/Balloon_framing#History'), { provider: 'wikipedia', canonical: 'https://en.wikipedia.org/wiki/Balloon_framing', ids: { lang: 'en', title: 'Balloon_framing' } })
  assert.equal(m('https://en.wikipedia.org/wiki/Special:Random'), null)
  assert.equal(playerFor(m('https://en.wikipedia.org/wiki/Foo')), null)
})

test('only those sites, as themselves', () => {
  for (const u of [
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://evil.example/https://youtu.be/dQw4w9WgXcQ',
    'https://user:pass@youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com:8443/watch?v=dQw4w9WgXcQ',
    'javascript:alert(1)', 'https://en.wikipedia.org.evil.example/wiki/X', 'https://127.0.0.1/watch?v=dQw4w9WgXcQ', 'not a url',
  ]) assert.equal(m(u), null, u)
})

// ------------------------------------------------------------------ the two lists (0.9.15)
import { readFileSync } from 'node:fs'
import { PREVIEW_SITES, PLAYER_ORIGINS, playerSizeFor, previewListOf } from '../dist/index.js'

/** Each address matches as `want` (null: not at all). */
const shapes = (want, ...urls) => { for (const u of urls) assert.deepEqual(m(u), want, u) }
const none = (...urls) => { for (const u of urls) assert.equal(m(u), null, u) }

test('Discord invites', () => {
  const want = { provider: 'discord', canonical: 'https://discord.gg/Ab-12cd', ids: { code: 'Ab-12cd' } }
  shapes(want, 'https://discord.gg/Ab-12cd', 'https://discord.com/invite/Ab-12cd', 'https://discordapp.com/invite/Ab-12cd?x=1', 'http://www.discord.com/invite/Ab-12cd')
  none('https://discord.com/channels/1/2', 'https://discord.gg/a', 'https://discord.gg/ab/cd', 'https://discord.com/invite/', 'https://discord.gg.evil.example/abc', 'https://discord.com/invite/a%20b')
})

test('Steam', () => {
  shapes({ provider: 'steam', canonical: 'https://store.steampowered.com/app/620', ids: { id: '620' } }, 'https://store.steampowered.com/app/620/Portal_2/', 'https://store.steampowered.com/app/620')
  none('https://store.steampowered.com/bundle/620', 'https://store.steampowered.com/app/abc', 'https://steampowered.com/app/620', 'https://store.steampowered.com.evil.example/app/620', 'https://store.steampowered.com/app/12345678901')
})

test('Twitch: channels, past broadcasts and clips', () => {
  shapes({ provider: 'twitch', canonical: 'https://www.twitch.tv/kestrel_live', ids: { channel: 'kestrel_live' } }, 'https://www.twitch.tv/Kestrel_Live', 'https://twitch.tv/kestrel_live?ref=x', 'https://m.twitch.tv/kestrel_live')
  shapes({ provider: 'twitch', canonical: 'https://www.twitch.tv/videos/2245', ids: { video: '2245' } }, 'https://www.twitch.tv/videos/2245', 'https://m.twitch.tv/videos/2245?t=1h')
  shapes({ provider: 'twitch', canonical: 'https://clips.twitch.tv/BraveFunnyOtter-x1_Y', ids: { clip: 'BraveFunnyOtter-x1_Y' } }, 'https://clips.twitch.tv/BraveFunnyOtter-x1_Y', 'https://www.twitch.tv/kestrel/clip/BraveFunnyOtter-x1_Y')
  none('https://www.twitch.tv/directory', 'https://www.twitch.tv/settings', 'https://www.twitch.tv/ab', 'https://www.twitch.tv/kestrel/videos', 'https://www.twitch.tv/videos/abc', 'https://clips.twitch.tv/', 'https://clips.twitch.tv/a/b', 'https://twitch.tv.evil.example/kestrel', 'https://www.twitch.tv/has-dash')
  const clip = m('https://clips.twitch.tv/BraveFunnyOtter')
  assert.equal(playerFor(clip), null, 'no player without the instance’s host')
  assert.equal(playerFor(clip, { parent: 'chat.example.com' }), 'https://clips.twitch.tv/embed?clip=BraveFunnyOtter&parent=chat.example.com&autoplay=true')
  assert.equal(playerFor(m('https://www.twitch.tv/kestrel'), { parent: 'chat.example.com' }), 'https://player.twitch.tv/?channel=kestrel&parent=chat.example.com&autoplay=true')
  assert.equal(playerFor(m('https://www.twitch.tv/videos/77'), { parent: 'chat.example.com' }), 'https://player.twitch.tv/?video=77&parent=chat.example.com&autoplay=true')
})

test('TikTok', () => {
  const want = { provider: 'tiktok', canonical: 'https://www.tiktok.com/@scout.2015/video/6718335390845095173', ids: { user: 'scout.2015', id: '6718335390845095173' } }
  shapes(want, 'https://www.tiktok.com/@scout.2015/video/6718335390845095173?lang=en', 'https://tiktok.com/@scout.2015/video/6718335390845095173')
  none('https://www.tiktok.com/@scout2015', 'https://www.tiktok.com/scout2015/video/6718335390845095173', 'https://vm.tiktok.com/ZMabc/', 'https://www.tiktok.com/@scout2015/video/123', 'https://www.tiktok.com/@scout2015/photo/6718335390845095173')
  assert.equal(playerFor(m(want.canonical)), 'https://www.tiktok.com/player/v1/6718335390845095173?autoplay=1&rel=0')
  assert.equal(playerSizeFor(m(want.canonical)), 'tall')
})

test('GitLab and Codeberg', () => {
  shapes({ provider: 'gitlab', canonical: 'https://gitlab.com/gitlab-org/gitlab-runner', ids: { project: 'gitlab-org/gitlab-runner' } }, 'https://gitlab.com/gitlab-org/gitlab-runner', 'https://gitlab.com/gitlab-org/gitlab-runner.git')
  shapes({ provider: 'gitlab', canonical: 'https://gitlab.com/a/sub/proj/-/merge_requests/12', ids: { project: 'a/sub/proj', kind: 'merge_requests', number: '12' } }, 'https://gitlab.com/a/sub/proj/-/merge_requests/12/diffs')
  shapes({ provider: 'gitlab', canonical: 'https://gitlab.com/a/proj/-/issues/3', ids: { project: 'a/proj', kind: 'issues', number: '3' } }, 'https://gitlab.com/a/proj/-/issues/3')
  none('https://gitlab.com/gitlab-org', 'https://gitlab.com/explore/projects', 'https://gitlab.com/a/proj/-/blob/main/x.ts', 'https://gitlab.com/users/sign_in', 'https://gitlab.example.com/a/b', 'https://gitlab.com/a/proj/-/issues/x')
  shapes({ provider: 'codeberg', canonical: 'https://codeberg.org/forgejo/forgejo', ids: { owner: 'forgejo', repo: 'forgejo' } }, 'https://codeberg.org/forgejo/forgejo', 'https://codeberg.org/forgejo/forgejo.git')
  shapes({ provider: 'codeberg', canonical: 'https://codeberg.org/forgejo/forgejo/pulls/9', ids: { owner: 'forgejo', repo: 'forgejo', kind: 'pulls', number: '9' } }, 'https://codeberg.org/forgejo/forgejo/pulls/9/files')
  none('https://codeberg.org/forgejo', 'https://codeberg.org/explore/repos', 'https://codeberg.org/user/login', 'https://codeberg.org/a/b/src/branch/main')
})

test('Apple Music and Apple Podcasts', () => {
  shapes({ provider: 'applemusic', canonical: 'https://music.apple.com/us/album/1441164426', ids: { path: 'us/album/1441164426', one: '' } }, 'https://music.apple.com/us/album/abbey-road-remastered/1441164426', 'https://music.apple.com/us/album/1441164426')
  const song = m('https://music.apple.com/gb/album/come-together/1441164426?i=1441164430&ls=1')
  assert.equal(song.canonical, 'https://music.apple.com/gb/album/1441164426?i=1441164430')
  assert.equal(playerFor(song), 'https://embed.music.apple.com/gb/album/1441164426?i=1441164430')
  // The name is whatever the poster typed: every one is the same album, one cached row, one player path
  const keys = new Set(['abbey-road', 'anything-at-all', '%2e%2e%2f%2e%2e', 'x'].map((slug) => m(`https://music.apple.com/us/album/${slug}/1441164426`)?.canonical))
  assert.deepEqual([...keys], ['https://music.apple.com/us/album/1441164426'])
  assert.equal(playerFor(m('https://music.apple.com/us/album/%2e%2e%2f%2e%2e/1441164426')), 'https://embed.music.apple.com/us/album/1441164426')
  assert.equal(playerSizeFor(song), 175)
  assert.equal(m('https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb').provider, 'applemusic')
  none('https://music.apple.com/us/browse', 'https://music.apple.com/usa/album/x/1', 'https://music.apple.com/us/album/x/abc', 'https://music.apple.com/us/playlist/x/123', 'https://music.apple.com/us/album/a/b/1')
  const show = m('https://podcasts.apple.com/us/podcast/the-daily/id1200361736')
  assert.deepEqual(show, { provider: 'applepodcasts', canonical: 'https://podcasts.apple.com/us/podcast/id1200361736', ids: { path: 'us/podcast/id1200361736', one: '' } })
  assert.equal(m('https://podcasts.apple.com/us/podcast/someone-elses-words/id1200361736').canonical, show.canonical)
  assert.equal(playerFor(show), 'https://embed.podcasts.apple.com/us/podcast/id1200361736')
  assert.equal(playerSizeFor(show), 450)
  assert.equal(m('https://podcasts.apple.com/us/podcast/the-daily/id1200361736?i=1000600000000').ids.one, '1')
  none('https://podcasts.apple.com/us/podcast/the-daily/1200361736', 'https://podcasts.apple.com/us/charts')
})

test('Mixcloud, Dailymotion, Loom, Figma, Pinterest', () => {
  shapes({ provider: 'mixcloud', canonical: 'https://www.mixcloud.com/spartacus/party-time/', ids: { user: 'spartacus', show: 'party-time' } }, 'https://www.mixcloud.com/spartacus/party-time/', 'https://m.mixcloud.com/spartacus/party-time')
  none('https://www.mixcloud.com/spartacus/', 'https://www.mixcloud.com/spartacus/uploads/', 'https://www.mixcloud.com/discover/house/')
  shapes({ provider: 'dailymotion', canonical: 'https://www.dailymotion.com/video/x8abc12', ids: { id: 'x8abc12' } }, 'https://www.dailymotion.com/video/x8abc12', 'https://dai.ly/x8abc12')
  none('https://www.dailymotion.com/video/abc', 'https://www.dailymotion.com/user/x8abc12', 'https://dai.ly/')
  shapes({ provider: 'loom', canonical: 'https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184', ids: { id: '0281766fa2d04bb788eaf19e65135184' } }, 'https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184?sid=1', 'https://www.loom.com/embed/0281766fa2d04bb788eaf19e65135184')
  none('https://www.loom.com/share/short', 'https://www.loom.com/looms/videos')
  shapes({ provider: 'figma', canonical: 'https://www.figma.com/design/Hm5E2R1aV4kTaL7vZpWmJp?node-id=1-2', ids: { kind: 'design', key: 'Hm5E2R1aV4kTaL7vZpWmJp', node: '1-2' } }, 'https://www.figma.com/design/Hm5E2R1aV4kTaL7vZpWmJp/Untitled?node-id=1:2&t=x')
  assert.equal(playerFor(m('https://www.figma.com/file/Hm5E2R1aV4kTaL7vZpWmJp/x')), 'https://embed.figma.com/design/Hm5E2R1aV4kTaL7vZpWmJp?embed-host=slandr')
  none('https://www.figma.com/community/file/1035203688168086460', 'https://www.figma.com/design/short', 'https://www.figma.com/files/recent')
  shapes({ provider: 'pinterest', canonical: 'https://www.pinterest.com/pin/99360735500167749/', ids: { id: '99360735500167749' } }, 'https://www.pinterest.com/pin/99360735500167749/', 'https://pinterest.co.uk/pin/99360735500167749', 'https://de.pinterest.com/pin/99360735500167749/')
  none('https://www.pinterest.com/kentbrew/', 'https://pin.it/abc', 'https://pinterest.evil.example/pin/99360735500167749')
})

test('Internet Archive and OpenStreetMap', () => {
  shapes({ provider: 'archive', canonical: 'https://archive.org/details/Popeye_forPresident', ids: { id: 'Popeye_forPresident' } }, 'https://archive.org/details/Popeye_forPresident', 'https://www.archive.org/details/Popeye_forPresident/x.mp4')
  none('https://archive.org/search?query=x', 'https://archive.org/details/', 'https://archive.org/details/..', 'https://web.archive.org/web/2020/https://example.com')
  const archive = m('https://archive.org/details/Popeye_forPresident')
  assert.equal(playerFor(archive, { mediaType: 'movies' }), 'https://archive.org/embed/Popeye_forPresident')
  assert.equal(playerFor(archive, { mediaType: 'texts' }), null)
  assert.equal(playerSizeFor(archive, { mediaType: 'movies' }), 'video')
  const map = m('https://www.openstreetmap.org/#map=15/43.615012/-116.2023')
  assert.deepEqual(map, { provider: 'openstreetmap', canonical: 'https://www.openstreetmap.org/#map=15/43.61501/-116.2023', ids: { zoom: '15', lat: '43.61501', lon: '-116.2023' } })
  assert.match(playerFor(map), /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=-116\.\d+,43\.\d+,-116\.\d+,43\.\d+&layer=mapnik$/)
  const pin = m('https://www.openstreetmap.org/?mlat=43.6&mlon=-116.2#map=12/43.6/-116.2')
  assert.equal(pin.canonical, 'https://www.openstreetmap.org/?mlat=43.6&mlon=-116.2#map=12/43.6/-116.2')
  assert.match(playerFor(pin), /&marker=43\.6,-116\.2$/)
  none('https://www.openstreetmap.org/', 'https://www.openstreetmap.org/#map=25/1/1', 'https://www.openstreetmap.org/#map=5/95/1', 'https://www.openstreetmap.org/way/123', 'https://www.openstreetmap.org/#map=5/1/1;alert(1)')
})

test('the looser list: Reddit, X, Bluesky, Tumblr, Flickr, Imgur, Streamable, Giphy', () => {
  shapes({ provider: 'reddit', canonical: 'https://www.reddit.com/r/space/comments/1bfdx1y/', ids: { sub: 'space', id: '1bfdx1y' } }, 'https://www.reddit.com/r/space/comments/1bfdx1y/a_photo/', 'https://old.reddit.com/r/space/comments/1bfdx1y', 'https://reddit.com/r/space/comments/1bfdx1y/a_photo/?utm=1')
  none('https://www.reddit.com/r/space/', 'https://www.reddit.com/user/x/comments/abc1', 'https://www.reddit.com/r/space/comments/ab/', 'https://redd.it/1bfdx1y', 'https://www.reddit.com/r/space/comments/1bfdx1y/a/b/c')
  shapes({ provider: 'x', canonical: 'https://x.com/jack/status/20000', ids: { user: 'jack', id: '20000' } }, 'https://twitter.com/jack/status/20000', 'https://x.com/jack/status/20000?s=20', 'https://mobile.twitter.com/jack/status/20000/photo/1')
  none('https://x.com/jack', 'https://x.com/jack/likes', 'https://x.com/i/status/20', 'https://x.com/jack/status/20000/analytics', 'https://x.com.evil.example/jack/status/20000')
  shapes({ provider: 'bluesky', canonical: 'https://bsky.app/profile/bsky.app/post/3l6oveex3ii2l', ids: { actor: 'bsky.app', key: '3l6oveex3ii2l' } }, 'https://bsky.app/profile/bsky.app/post/3l6oveex3ii2l')
  assert.equal(m('https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3l6oveex3ii2l').provider, 'bluesky')
  none('https://bsky.app/profile/bsky.app', 'https://bsky.app/profile/nodots/post/3l6oveex3ii2l', 'https://bsky.app/profile/bsky.app/post/3l6/extra')
  shapes({ provider: 'tumblr', canonical: 'https://www.tumblr.com/staff/749012374584049664', ids: { blog: 'staff', id: '749012374584049664' } }, 'https://www.tumblr.com/staff/749012374584049664/a-slug', 'https://staff.tumblr.com/post/749012374584049664/a-slug')
  none('https://www.tumblr.com/dashboard', 'https://www.tumblr.com/explore/12345678', 'https://staff.tumblr.com/', 'https://www.tumblr.com/staff')
  shapes({ provider: 'flickr', canonical: 'https://www.flickr.com/photos/bees/2341623661/', ids: { user: 'bees', id: '2341623661' } }, 'https://www.flickr.com/photos/bees/2341623661/in/photostream', 'https://flickr.com/photos/bees/2341623661')
  none('https://www.flickr.com/photos/bees/', 'https://www.flickr.com/groups/x/12345')
  shapes({ provider: 'imgur', canonical: 'https://imgur.com/gallery/QwFbPQD', ids: { kind: 'gallery/', id: 'QwFbPQD' } }, 'https://imgur.com/gallery/cat-QwFbPQD', 'https://imgur.com/gallery/QwFbPQD')
  shapes({ provider: 'imgur', canonical: 'https://imgur.com/a/QwFbPQD', ids: { kind: 'a/', id: 'QwFbPQD' } }, 'https://imgur.com/a/QwFbPQD')
  shapes({ provider: 'imgur', canonical: 'https://imgur.com/QwFbPQD', ids: { kind: '', id: 'QwFbPQD' } }, 'https://imgur.com/QwFbPQD')
  none('https://imgur.com/upload', 'https://imgur.com/user/x', 'https://i.imgur.com/QwFbPQD.jpg', 'https://imgur.com/a/b/c')
  shapes({ provider: 'streamable', canonical: 'https://streamable.com/moo', ids: { id: 'moo' } }, 'https://streamable.com/moo', 'https://streamable.com/e/moo', 'https://streamable.com/o/moo')
  none('https://streamable.com/login', 'https://streamable.com/MOO', 'https://streamable.com/a/moo')
  shapes({ provider: 'giphy', canonical: 'https://giphy.com/gifs/JIX9t2j0ZTN9S', ids: { id: 'JIX9t2j0ZTN9S' } }, 'https://giphy.com/gifs/cat-funny-JIX9t2j0ZTN9S', 'https://giphy.com/gifs/JIX9t2j0ZTN9S')
  none('https://giphy.com/explore/cat', 'https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif', 'https://giphy.com/gifs/a-b')
  for (const p of ['reddit', 'x', 'bluesky', 'tumblr', 'flickr', 'imgur', 'streamable', 'giphy']) assert.equal(previewListOf(p), 'looser', p)
  for (const p of ['youtube', 'discord', 'steam', 'twitch', 'tiktok', 'openstreetmap']) assert.equal(previewListOf(p), 'trusted', p)
})

test('every player comes from an origin the security policy allows, in the app and the desktop app', () => {
  const samples = [
    'https://youtu.be/dQw4w9WgXcQ', 'https://vimeo.com/76979871', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', 'https://soundcloud.com/a/b',
    'https://www.twitch.tv/kestrel', 'https://clips.twitch.tv/BraveFunnyOtter', 'https://www.tiktok.com/@a_b/video/6718335390845095173',
    'https://music.apple.com/us/album/x/1', 'https://podcasts.apple.com/us/podcast/x/id1', 'https://www.mixcloud.com/a/b/', 'https://dai.ly/x8abc12',
    'https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184', 'https://www.figma.com/design/Hm5E2R1aV4kTaL7vZpWmJp', 'https://www.pinterest.com/pin/99360735500167749/',
    'https://archive.org/details/x', 'https://www.openstreetmap.org/#map=3/1/1', 'https://streamable.com/moo',
  ]
  const nginx = readFileSync(new URL('../../../docker/nginx/security-headers.conf.template', import.meta.url), 'utf8')
  const desktop = readFileSync(new URL('../../../apps/desktop/src/policy.js', import.meta.url), 'utf8')
  for (const u of samples) {
    const player = playerFor(m(u), { parent: 'chat.example.com', mediaType: 'movies' })
    assert.ok(player, u)
    assert.ok(PLAYER_ORIGINS.includes(new URL(player).origin), `${u}: ${player}`)
  }
  for (const origin of PLAYER_ORIGINS) {
    // (nginx's ends in ${SIGN_UP_CHECK_FRAME}, 0.10.0 k4d: 'self' while a sign-up check provider is allowed, else nothing)
    assert.match(nginx, new RegExp(`frame-src[^;]* ${origin.replace(/\./g, '\\.')}(?:[ ;]|\\$\\{SIGN_UP_CHECK_FRAME\\};)`), `nginx: ${origin}`)
    assert.match(desktop, new RegExp(`frame-src[^;]* ${origin.replace(/\./g, '\\.')}[ ;]`), `desktop: ${origin}`)
  }
  // The looser list's sites with no player of their own get none
  for (const u of ['https://x.com/jack/status/20000', 'https://www.reddit.com/r/space/comments/1bfdx1y/', 'https://giphy.com/gifs/JIX9t2j0ZTN9S']) assert.equal(playerFor(m(u)), null, u)
  assert.equal(PREVIEW_SITES.length, 29)
})
