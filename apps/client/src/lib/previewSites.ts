import i18n from 'i18next'
import type { LinkPreview, PreviewFact, PreviewProvider } from '@slandr/shared'

/**
 * Each link-preview site's color and the letters on its small square (3.21; the two lists, 0.9.15): the card's
 * edge, and the chips in Instance admin → Messages. Letters, not the sites' own logos.
 */
export const PREVIEW_MARKS: Record<PreviewProvider, { color: string; glyph: string }> = {
  youtube: { color: '#c4302b', glyph: '▶' }, vimeo: { color: '#177ba5', glyph: 'V' }, spotify: { color: '#18804a', glyph: '♪' },
  soundcloud: { color: '#c24e12', glyph: 'S' }, github: { color: '#24292f', glyph: 'GH' }, wikipedia: { color: '#54595d', glyph: 'W' },
  discord: { color: '#5865f2', glyph: 'D' }, steam: { color: '#1b2838', glyph: 'St' }, twitch: { color: '#9146ff', glyph: 'Tw' },
  tiktok: { color: '#161823', glyph: 'T' }, gitlab: { color: '#c73a1e', glyph: 'GL' }, codeberg: { color: '#1b70b0', glyph: 'CB' },
  applemusic: { color: '#e0213a', glyph: '♫' }, applepodcasts: { color: '#8a2ec4', glyph: 'P' }, mixcloud: { color: '#5000ff', glyph: 'M' },
  dailymotion: { color: '#0d0d0d', glyph: 'd' }, loom: { color: '#625df5', glyph: 'L' }, figma: { color: '#8a3ffc', glyph: 'F' },
  pinterest: { color: '#d50021', glyph: 'Pi' }, archive: { color: '#333333', glyph: 'IA' }, openstreetmap: { color: '#3f7a32', glyph: 'OS' },
  reddit: { color: '#d93a00', glyph: 'R' }, x: { color: '#000000', glyph: 'X' }, bluesky: { color: '#0a6fe0', glyph: 'B' },
  tumblr: { color: '#001935', glyph: 't' }, flickr: { color: '#0063dc', glyph: 'Fl' }, imgur: { color: '#0e7d4a', glyph: 'I' },
  streamable: { color: '#0b6fc2', glyph: 'Sm' }, giphy: { color: '#6e3cff', glyph: 'G' },
}

/**
 * A preview's line and made-up title in the app's language (0.9.20): the server keeps one preview for everyone with its
 * words in English (`detail`, `title`) and the same as codes beside them (`facts`, `titleFact`); a preview kept before
 * has no codes and shows its English.
 */
export function factWords(f: PreviewFact): string {
  const t = i18n.t.bind(i18n)
  switch (f.code) {
    case 'comments': return t('{{count, number}} comments', { count: f.count, defaultValue_one: '{{count, number}} comment' })
    case 'forks': return t('{{shown}} forks', { shown: f.shown ?? String(f.count), count: f.count, defaultValue_one: '{{shown}} fork' })
    case 'members': return t('{{count, number}} members', { count: f.count, defaultValue_one: '{{count, number}} member', context: 'preview' })
    case 'online': return t('{{count, number}} online', { count: f.count })
    case 'views': return t('{{count, number}} views', { count: f.count, defaultValue_one: '{{count, number}} view' })
    case 'zoom': return t('Zoom {{level}}', { level: f.count })
    case 'watching': return t('{{shown}} watching', { shown: f.shown, count: f.count })
    case 'free': return t('Free to play')
    case 'coming-soon': return t('Coming soon')
    case 'clip': return t('Clip')
    case 'past-broadcast': return t('Past broadcast')
    case 'offline': return t('Offline', { context: 'channel' })
    case 'film': return t('Film')
    case 'audio': return t('Audio', { context: 'kind' })
    case 'live-music': return t('Live music')
    case 'book': return t('Book')
    case 'images': return t('Images', { context: 'kind' })
    case 'software': return t('Software')
    case 'collection': return t('Collection')
    case 'web': return t('Web')
    case 'data': return t('Data', { context: 'kind' })
    case 'map': return t('A map')
    case 'map-pin': return t('A pin on the map')
    case 'pin-by': return t('A pin by {{name}}', { name: f.name })
    case 'pull-request': return t('Pull request {{number}}', { number: f.number })
    case 'issue': return t('Issue {{number}}', { number: f.number })
    case 'merge-request': return t('Merge request {{number}}', { number: f.number })
    case 'text': return f.text
  }
}
/** The line under a preview: its facts in the app's language, or its English as kept */
export const previewLine = (p: Pick<LinkPreview, 'facts' | 'detail'>) => (p.facts?.length ? p.facts.map(factWords).join(' · ') : p.detail)
