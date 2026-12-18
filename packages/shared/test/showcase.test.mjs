// A showcase seed (0.9.19): the schema `deploy/slandr showcase` and slandr.dev's in-browser demo read, Slandr Tour's
// own seed against it, and the dates written from the day the tool runs.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ShowcaseOverlaySchema, ShowcaseSeedSchema, mergeShowcaseOverlay, resolveSeedDate, seedText, seedWarnings, zonedInstant } from '../dist/index.js'

const TOUR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../apps/server/showcase/slandr-tour')
const tour = () => JSON.parse(readFileSync(path.join(TOUR, 'seed.json'), 'utf8'))
const DENVER = 'America/Denver'

/** The smallest seed that passes, to break one thing at a time */
const tiny = () => ({
  format: 1,
  zone: DENVER,
  server: { name: 'Tiny' },
  cast: [{ key: 'ada', name: 'Ada' }, { key: 'bo', name: 'Bo' }],
  categories: [{ name: 'Talk', channels: [
    { name: 'chat', messages: [
      { id: 'c1', by: 'ada', text: 'Hello @bo' },
      { id: 'c2', by: 'bo', thread: 'c1', text: 'Hi' },
      { id: 'c3', by: 'bo', poll: { question: 'Tea or coffee?', answers: [{ text: 'Tea', votes: ['ada'] }, { text: 'Coffee' }] } },
    ] },
    { name: 'ideas', type: 'forum', tags: [{ name: 'Idea' }], posts: [{ id: 'p1', by: 'ada', title: 'A post', text: 'Words', tags: ['Idea'] }] },
    { name: 'room', type: 'voice', member_limit: 4 },
  ] }],
  events: [{ name: 'Meet', kind: 'place', place: 'The lab', starts: { in_days: 1, at: '19:00' } }],
})
const problems = (seed) => {
  const r = ShowcaseSeedSchema.safeParse(seed)
  return r.success ? [] : r.error.issues.map((i) => i.message)
}
const refused = (seed, words) => {
  const p = problems(seed)
  assert.ok(p.some((m) => m.includes(words)), `expected “${words}” in ${JSON.stringify(p)}`)
}

test('Slandr Tour’s seed passes, and every picture it names is in its media folder', () => {
  const seed = tour()
  assert.deepEqual(problems(seed), [])
  const files = JSON.stringify(seed).match(/media\/[a-z0-9_-]+\.(svg|png|jpe?g|webp|mp4|webm)/g)
  assert.ok(files.length >= 8)
  for (const f of new Set(files)) assert.ok(existsSync(path.join(TOUR, f)), `${f} is missing`)
})

test('Slandr Tour: no @everyone, the cast says it’s a demo, the club’s events say they’re demo events', () => {
  const seed = tour()
  assert.doesNotMatch(JSON.stringify(seed), /@everyone|@here/)
  for (const c of seed.cast) assert.match(c.about, /^A demo account of the Slandr tour\./)
  for (const e of seed.events) assert.match(e.description, /^A demo event of the tour’s made-up club\./)
})

test('the built-in tour is true on any instance: the host is whoever runs it, nothing of slandr.app’s own', () => {
  const seed = tour()
  const text = JSON.stringify(seed)
  assert.doesNotMatch(text, /slandr\.app/i)
  assert.match(seed.categories[0].channels[0].messages[0].text, /\{host\}, who runs this instance, and you/)
  // No office hours (no event, no pin) until an instance says when: slandr.app's overlay does
  assert.ok(!seed.events.some((e) => /office hours/i.test(e.name)))
  assert.equal(seed.categories.flatMap((c) => c.channels).find((c) => c.type === 'stage').messages, undefined)
})

test('the tiny seed passes; plain data only: an unknown key (a server id, a token) is refused', () => {
  assert.deepEqual(problems(tiny()), [])
  const withId = tiny(); withId.server.id = '9b2b6c1e-0000-4000-8000-000000000000'
  assert.ok(problems(withId).length > 0)
  const withToken = tiny(); withToken.cast[0].token = 'slandr_abc'
  assert.ok(problems(withToken).length > 0)
  const script = tiny(); script.categories[0].channels[0].messages[0].run = 'rm -rf /'
  assert.ok(problems(script).length > 0)
})

test('what a seed can’t say', () => {
  const ping = tiny(); ping.categories[0].channels[0].messages[0].text = 'Hey @everyone'
  refused(ping, 'No @everyone')
  const unknown = tiny(); unknown.categories[0].channels[0].messages[0].by = 'cy'
  refused(unknown, 'cy isn’t in the cast')
  const mention = tiny(); mention.categories[0].channels[0].messages[0].text = 'Hello @cy'
  refused(mention, '@cy isn’t a cast member’s key')
  const later = tiny(); later.categories[0].channels[0].messages[1].thread = 'c3'
  refused(later, 'isn’t an earlier message here')
  const twice = tiny(); twice.categories[0].channels[0].messages.push({ id: 'c4', by: 'ada', text: 'Hello @bo' })
  refused(twice, 'says the same thing twice')
  const sameId = tiny(); sameId.categories[0].channels[1].posts[0].id = 'c1'
  refused(sameId, 'The id c1 is used twice')
  const tag = tiny(); tag.categories[0].channels[1].posts[0].tags = ['Bug']
  refused(tag, 'has no tag Bug')
  const gallery = tiny(); gallery.categories[0].channels[1].type = 'gallery'
  refused(gallery, 'A gallery post starts with a picture')
  const outside = tiny(); outside.categories[0].channels[0].messages[0].files = [{ file: '../../.env' }]
  assert.ok(problems(outside).length > 0)
  const host = tiny(); host.cast[1].key = 'host'
  refused(host, 'host is whoever runs the tool')
  const zone = tiny(); zone.zone = 'Mars/Olympus'
  refused(zone, 'isn’t a time zone')
  const event = tiny(); event.events[0] = { name: 'Talk', kind: 'stage', channel: 'room', starts: { in_days: 1, at: '19:00' } }
  refused(event, '#room isn’t a stage channel')
  const vote = tiny(); vote.categories[0].channels[0].messages[2].poll.answers[1].votes = ['ada']
  refused(vote, 'votes twice')
  const forward = tiny(); forward.categories[0].channels[0].messages.unshift({ id: 'f1', by: 'ada', forward: { of: 'c1' } })
  refused(forward, 'isn’t an earlier message')
  const pagePic = { name: 'book', type: 'pages', pages: [{ id: 'pg', by: 'ada', title: 'One', text: '![x](https://example.com/x.png)' }] }
  const pages = tiny(); pages.categories[0].channels.push(pagePic)
  refused(pages, 'come from the seed’s media folder')
  const clock = tiny(); clock.events[0].starts = { in_days: 1, at: '7pm' }
  assert.ok(problems(clock).length > 0)
})

test('dates: days from the run day on the zone’s clock, across a change of the clocks', () => {
  // Saturday, October 31, 2026, 9 AM in Denver (MDT, UTC-6); the clocks go back on Sunday, November 1
  const now = new Date('2026-10-31T15:00:00Z')
  assert.equal(resolveSeedDate({ in_days: 0, at: '19:00' }, now, DENVER).toISOString(), '2026-11-01T01:00:00.000Z')
  // Two days on, 7 PM is MST (UTC-7): still 7 PM on the clock
  assert.equal(resolveSeedDate({ in_days: 2, at: '19:00' }, now, DENVER).toISOString(), '2026-11-03T02:00:00.000Z')
  // The day it runs is day 0; an event is ahead, so a negative count is refused
  assert.equal(resolveSeedDate({ in_days: 0, at: '08:30' }, now, DENVER).toISOString(), '2026-10-31T14:30:00.000Z')
  const back = tiny(); back.events[0].starts = { in_days: -1, at: '08:30' }
  assert.ok(problems(back).length > 0)
  // Late in the evening in Denver is already the next day in UTC: the zone's calendar counts
  const lateEvening = new Date('2026-10-30T05:30:00Z') // Thursday, October 29, 11:30 PM MDT
  assert.equal(resolveSeedDate({ in_days: 1, at: '10:00' }, lateEvening, DENVER).toISOString(), '2026-10-30T16:00:00.000Z')
  // The next weekday is after today, never today
  assert.equal(resolveSeedDate({ next: 'saturday', at: '14:00' }, now, DENVER).toISOString(), '2026-11-07T21:00:00.000Z')
  assert.equal(resolveSeedDate({ next: 'thursday', at: '19:00' }, now, DENVER).toISOString(), '2026-11-06T02:00:00.000Z')
  assert.equal(resolveSeedDate({ next: 'sunday', at: '18:00', weeks: 1 }, now, DENVER).toISOString(), '2026-11-09T01:00:00.000Z')
  // An ISO date is itself
  assert.equal(resolveSeedDate('2027-01-15T18:00:00-07:00', now, DENVER).toISOString(), '2027-01-16T01:00:00.000Z')
  // Another zone: that instant is already Sunday, November 1 in Tokyo, so a day on is the 2nd there
  assert.equal(resolveSeedDate({ in_days: 1, at: '09:00' }, now, 'Asia/Tokyo').toISOString(), '2026-11-02T00:00:00.000Z')
})

test('a time the clocks skip is the hour after; one they repeat is the first', () => {
  // March 14, 2027: 2:00 AM MST becomes 3:00 AM MDT
  assert.equal(zonedInstant(2027, 3, 14, 2, 30, DENVER).toISOString(), '2027-03-14T09:30:00.000Z') // 3:30 AM MDT
  assert.equal(zonedInstant(2027, 3, 14, 3, 30, DENVER).toISOString(), '2027-03-14T09:30:00.000Z')
  // November 1, 2026: 1:30 AM happens twice; the first is MDT
  assert.equal(zonedInstant(2026, 11, 1, 1, 30, DENVER).toISOString(), '2026-11-01T07:30:00.000Z')
  assert.equal(zonedInstant(2026, 11, 1, 12, 0, 'UTC').toISOString(), '2026-11-01T12:00:00.000Z')
})

/** The reference: every UTC minute over two days, the first whose clock in the zone reads so (null if none) */
function bruteForce(y, mo, d, h, mi, zone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
  for (let t = Date.UTC(y, mo - 1, d) - 86_400_000; t < Date.UTC(y, mo - 1, d) + 2 * 86_400_000; t += 60_000) {
    const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]))
    if (p.year === y && p.month === mo && p.day === d && p.hour % 24 === h && p.minute === mi) return t
  }
  return null
}

test('zones far from UTC: Auckland (+13/+12) and Chatham (+13:45/+12:45) on their change days', () => {
  // Auckland's clocks go back at 3:00 on April 4, 2027: 2:30 happens twice; the first is NZDT (+13)
  assert.equal(zonedInstant(2027, 4, 4, 2, 30, 'Pacific/Auckland').toISOString(), '2027-04-03T13:30:00.000Z')
  // And forward at 2:00 on September 26, 2027: 2:30 isn't on the clock, so it's 3:30 NZDT
  assert.equal(zonedInstant(2027, 9, 26, 2, 30, 'Pacific/Auckland').toISOString(), '2027-09-25T14:30:00.000Z')
  // Every hour of the change days, in both zones, as the reference finds it (where the time is on the clock at all)
  for (const [zone, days] of [['Pacific/Auckland', [[2027, 4, 4], [2027, 9, 26]]], ['Pacific/Chatham', [[2027, 4, 4], [2027, 9, 26]]], [DENVER, [[2026, 11, 1], [2027, 3, 14]]]]) {
    for (const [y, mo, d] of days) for (let h = 0; h < 24; h++) for (const mi of [0, 30, 45]) {
      const ref = bruteForce(y, mo, d, h, mi, zone)
      if (ref !== null) assert.equal(zonedInstant(y, mo, d, h, mi, zone).getTime(), ref, `${zone} ${y}-${mo}-${d} ${h}:${mi}`)
    }
  }
  // Chatham's skipped quarter-hours: 2:45 to 3:44 on September 26, 2027 aren't on the clock; 3:00 reads as 4:00
  assert.equal(bruteForce(2027, 9, 26, 3, 0, 'Pacific/Chatham'), null)
  assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'Pacific/Chatham', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(zonedInstant(2027, 9, 26, 3, 0, 'Pacific/Chatham')), '04:00')
  // A day ahead from 11:30 PM on April 3 in Auckland: 7 PM on the 4th, after the clocks went back (+12)
  assert.equal(resolveSeedDate({ in_days: 1, at: '19:00' }, new Date('2027-04-03T10:30:00Z'), 'Pacific/Auckland').toISOString(), '2027-04-04T07:00:00.000Z')
})

test('an overlay: a line with a seed’s id takes its place, a new one is added; checked as any seed', () => {
  const overlay = ShowcaseOverlaySchema.parse({ format: 1, channels: { chat: { messages: [{ id: 'c1', by: 'ada', text: 'Hello @bo, from the overlay.' }, { id: 'o1', by: 'host', pin: true, text: 'A line of the host’s own.' }] } } })
  const { seed, missing, replaced } = mergeShowcaseOverlay(tiny(), overlay)
  assert.deepEqual(missing, [])
  assert.deepEqual(replaced, { c1: { text: 'Hello @bo' } })
  const parsed = ShowcaseSeedSchema.parse(seed)
  assert.deepEqual(parsed.categories[0].channels[0].messages.map((m) => [m.id, m.text ?? null]), [['c1', 'Hello @bo, from the overlay.'], ['c2', 'Hi'], ['c3', null], ['o1', 'A line of the host’s own.']])
  assert.deepEqual(mergeShowcaseOverlay(tiny(), ShowcaseOverlaySchema.parse({ format: 1, channels: { nowhere: { messages: [{ id: 'x', by: 'ada', text: 'x' }] } } })).missing, ['nowhere'])
  assert.ok(!ShowcaseOverlaySchema.safeParse({ format: 1, channels: { chat: { messages: [{ id: 'x', by: 'ada', text: 'x', files: [{ file: 'media/a.png' }] }] } } }).success)
  assert.ok(!ShowcaseOverlaySchema.safeParse({ format: 1, channels: {}, categories: [] }).success)
  const pinged = mergeShowcaseOverlay(tiny(), ShowcaseOverlaySchema.parse({ format: 1, channels: { chat: { messages: [{ id: 'o2', by: 'host', text: 'Hey @everyone' }] } } }))
  assert.ok(!ShowcaseSeedSchema.safeParse(pinged.seed).success)
})

test('warnings: an event at a date that has passed', () => {
  const seed = ShowcaseSeedSchema.parse({ ...tiny(), events: [{ name: 'Old', kind: 'place', place: 'x', starts: '2026-01-01T19:00:00-07:00' }, { name: 'New', kind: 'place', place: 'x', starts: '2027-01-01T19:00:00-07:00' }] })
  assert.deepEqual(seedWarnings(seed, new Date('2026-10-26T12:00:00Z')).length, 1)
  assert.match(seedWarnings(seed, new Date('2026-10-26T12:00:00Z'))[0], /Old/)
})

test('seedText: @keys as mentions, {host} as the host’s name, nothing else touched', () => {
  const ids = { ada: 'id-ada', host: 'id-host' }
  assert.equal(seedText('Hi @ada and @host, ask {host}', ids, 'Eric'), 'Hi <@id-ada> and <@id-host>, ask Eric')
  assert.equal(seedText('mail ada@ada.example, @nobody', ids, 'Eric'), 'mail ada@ada.example, @nobody')
  assert.equal(seedText('(@ada)', ids, 'Eric'), '(<@id-ada>)')
})
