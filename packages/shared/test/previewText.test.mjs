// What the server takes from a site's answer for a link preview (0.9.15): HTML as plain text in linear time, the
// hidden marks dropped, and every site's adult flags read by one rule: when unsure, hide.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { htmlToText, stripHidden, discordShowsIcon, steamShowsPicture, dailymotionShowsPicture, twitchShowsPicture, TWITCH_ADULT_LABELS } from '../dist/index.js'

test('HTML as plain text', () => {
  assert.equal(htmlToText('<p>Glue-up day &lt;b&gt;three&lt;/b&gt; &amp; counting</p><script>alert(1)</script>'), 'Glue-up day <b>three</b> & counting')
  assert.equal(htmlToText('one<br>two<!-- <b>hidden</b> --><style>x{}</style> three'), 'one\ntwo three')
  assert.equal(htmlToText('before<script>never closed <b>at all'), 'before')
  assert.equal(htmlToText('a <i>b</i> c <unfinished tag'), 'a b c')
  assert.equal(htmlToText('<b>x</b>'.repeat(10), 5), 'xxxx…')
  assert.equal(htmlToText('<p></p>'), null)
})

test('hostile HTML takes milliseconds, not the event loop', () => {
  const hostile = {
    'fifty thousand <': '<'.repeat(50_000),
    'open tags with no end': '<p '.repeat(17_000),
    'scripts never closed': '<script'.repeat(7_200),
    'comments never closed': '<!--'.repeat(12_500),
    'closing tags with no >': `</p${' '.repeat(10)}`.repeat(3_500),
    'entities': '&#x1F528'.repeat(6_000),
  }
  const took = {}
  for (const [name, html] of Object.entries(hostile)) {
    const t = performance.now()
    htmlToText(html)
    took[name] = performance.now() - t
  }
  // Quadratic, the first of these took 654 ms; linear they take a few. The bound leaves room for a slow machine.
  for (const [name, ms] of Object.entries(took)) assert.ok(ms < 50, `${name}: ${ms.toFixed(1)} ms`)
  console.log(`# htmlToText on 50 KB of hostile input: ${Object.entries(took).map(([n, ms]) => `${n} ${ms.toFixed(1)} ms`).join(', ')}`)
})

test('the hidden marks, all of them', () => {
  const marks = ['\u0000', '\u0007', '\u001b', '\u007f', '\u00ad', '\u061c', '\u200b', '\u200e', '\u200f', '\u2028', '\u2029', '\u202a', '\u202e', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064', '\u2066', '\u2069', '\ufeff']
  for (const mark of marks) assert.equal(stripHidden(`Bench${mark}Notes`), 'BenchNotes', `U+${mark.codePointAt(0).toString(16).padStart(4, '0')}`)
  // Line breaks and tabs are text; letters and emoji stay
  assert.equal(stripHidden('a\nb\tc'), 'a\nb\tc')
  assert.equal(stripHidden('Café 🔨'), 'Café 🔨')
  assert.equal(htmlToText('soft&#xAD;hyphen &#x2028;and&#x2060;joiner &#x61C;mark'), 'softhyphen andjoiner mark')
})

test('Discord: the icon only for a server Discord says is ordinary', () => {
  assert.equal(discordShowsIcon({ nsfw_level: 0 }), true)
  assert.equal(discordShowsIcon({ nsfw_level: 2, nsfw: false }), true)
  for (const level of [1, 3]) assert.equal(discordShowsIcon({ nsfw_level: level }), false, `level ${level}`)
  assert.equal(discordShowsIcon({ nsfw_level: 0, nsfw: true }), false)
  // Unsure: hidden
  for (const g of [{}, { nsfw: false }, { nsfw_level: '0' }, { nsfw_level: null }, { nsfw_level: 7 }]) assert.equal(discordShowsIcon(g), false, JSON.stringify(g))
})

test('Steam: the picture only with no age asked and the descriptors listed without 3 or 4', () => {
  const ok = { required_age: 0, content_descriptors: { ids: [], notes: null } }
  assert.equal(steamShowsPicture(ok), true)
  assert.equal(steamShowsPicture({ ...ok, required_age: '0', content_descriptors: { ids: [2, 5] } }), true)
  assert.equal(steamShowsPicture({ ...ok, required_age: '17' }), false)
  assert.equal(steamShowsPicture({ ...ok, required_age: 18 }), false)
  for (const id of [3, 4, '3']) assert.equal(steamShowsPicture({ ...ok, content_descriptors: { ids: [1, id] } }), false, `descriptor ${id}`)
  // Unsure: hidden
  for (const d of [{}, { content_descriptors: { ids: [] } }, { required_age: 'mature', content_descriptors: { ids: [] } }, { required_age: 0 }, { required_age: 0, content_descriptors: {} }, { required_age: 0, content_descriptors: { ids: 'none' } }]) {
    assert.equal(steamShowsPicture(d), false, JSON.stringify(d))
  }
})

test('Dailymotion: the picture only when explicit is false', () => {
  assert.equal(dailymotionShowsPicture({ explicit: false }), true)
  for (const v of [{ explicit: true }, {}, { explicit: 'false' }, { explicit: null }]) assert.equal(dailymotionShowsPicture(v), false, JSON.stringify(v))
})

test('Twitch: the picture only with the labels there and none adult, and a live stream not marked mature', () => {
  const plain = { content_classification_labels: ['ProfanityVulgarity', 'DebatedSocialIssuesAndPolitics'] }
  assert.equal(twitchShowsPicture({ content_classification_labels: [] }), true)
  assert.equal(twitchShowsPicture(plain), true)
  assert.equal(twitchShowsPicture(plain, { type: 'live', is_mature: false }), true)
  assert.equal(twitchShowsPicture(plain, { type: 'live', is_mature: true }), false)
  for (const label of TWITCH_ADULT_LABELS) assert.equal(twitchShowsPicture({ content_classification_labels: ['Gambling', label].slice(-1) }), false, label)
  assert.deepEqual([...TWITCH_ADULT_LABELS].sort(), ['DrugsIntoxication', 'Gambling', 'MatureGame', 'SexualThemes', 'ViolentGraphic'])
  // Unsure: hidden (no channel, no labels, labels not a list, a live stream that doesn't say)
  for (const [channel, stream] of [[null, undefined], [{}, undefined], [{ content_classification_labels: 'none' }, undefined], [{ content_classification_labels: [7] }, undefined], [plain, {}], [plain, null], [plain, { is_mature: 'no' }]]) {
    assert.equal(twitchShowsPicture(channel, stream), false, JSON.stringify([channel, stream]))
  }
})
