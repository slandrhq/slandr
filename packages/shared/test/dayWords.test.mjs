// The date in the chat (0.9.15): the day a message is on and the words of the line between two days, in the
// reader's time zone. And a coming day's words (0.9.19), for a stage's next event.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayAhead, dayNumber, dayWords } from '../dist/index.js'

const BOISE = 'America/Boise', TOKYO = 'Asia/Tokyo', UTC = 'UTC'
// Noon on Thursday, October 15, 2026 in Boise (Mountain daylight time, UTC-6)
const NOW = '2026-10-15T18:00:00Z'
const words = (when, zone = BOISE, now = NOW) => dayWords(when, now, zone, 'en-US')

test('today: from midnight to the last minute of the day', () => {
  assert.equal(words('2026-10-15T06:00:00Z'), 'Today') // 12:00 AM
  assert.equal(words('2026-10-16T05:59:00Z'), 'Today') // 11:59 PM
  assert.equal(words(NOW), 'Today')
})

test('yesterday, then the weekday and date within this year', () => {
  assert.equal(words('2026-10-15T05:59:00Z'), 'Yesterday') // 11:59 PM on the 14th
  assert.equal(words('2026-10-14T06:00:00Z'), 'Yesterday') // 12:00 AM on the 14th
  assert.equal(words('2026-10-14T05:59:00Z'), 'Tuesday, October 13')
  assert.equal(words('2026-10-08T18:00:00Z'), 'Thursday, October 8')
  assert.equal(words('2026-01-01T07:00:00Z'), 'Thursday, January 1')
})

test('another year: the date with its year, no weekday', () => {
  assert.equal(words('2025-10-14T18:00:00Z'), 'October 14, 2025')
  // 11:30 PM on New Year's Eve in Boise is still last year there
  assert.equal(words('2026-01-01T06:30:00Z'), 'December 31, 2025')
  assert.equal(words('2019-03-02T18:00:00Z'), 'March 2, 2019')
})

test('a day ahead of today is named by its date, never Tomorrow', () => {
  assert.equal(words('2026-10-16T18:00:00Z'), 'Friday, October 16')
  assert.equal(words('2027-01-02T18:00:00Z', BOISE, '2026-12-31T18:00:00Z'), 'January 2, 2027')
})

test('the day follows the time zone: one instant, two days', () => {
  // 11:30 PM on the 14th in Boise is 5:30 AM on the 15th in UTC and 2:30 PM on the 15th in Tokyo
  const late = '2026-10-15T05:30:00Z'
  assert.equal(words(late, BOISE), 'Yesterday')
  assert.equal(words(late, UTC), 'Today')
  // In Tokyo it's already 3:00 AM on the 16th at NOW, so the 15th is yesterday there
  assert.equal(words(late, TOKYO), 'Yesterday')
  assert.equal(dayNumber(late, BOISE) + 1, dayNumber(late, UTC))
  assert.equal(dayNumber(late, UTC), dayNumber(late, TOKYO))
})

test('a time zone change across midnight moves the line between two messages', () => {
  // Two messages either side of Boise's midnight: two days in Boise, one in Tokyo (both in its afternoon)
  const before = '2026-10-15T05:50:00Z', after = '2026-10-15T06:10:00Z'
  assert.notEqual(dayNumber(before, BOISE), dayNumber(after, BOISE))
  assert.equal(dayNumber(before, TOKYO), dayNumber(after, TOKYO))
  // Either side of Tokyo's midnight (15:00 UTC): one day in Boise, two in Tokyo
  const a = '2026-10-15T14:50:00Z', b = '2026-10-15T15:10:00Z'
  assert.equal(dayNumber(a, BOISE), dayNumber(b, BOISE))
  assert.notEqual(dayNumber(a, TOKYO), dayNumber(b, TOKYO))
  // The same now, read after the reader moves: the 15th's evening in Boise is Today there and Yesterday in Tokyo
  const evening = '2026-10-16T03:00:00Z' // 9:00 PM on the 15th in Boise, noon on the 16th in Tokyo
  const later = '2026-10-16T04:00:00Z'
  assert.equal(words(evening, BOISE, later), 'Today')
  assert.equal(words('2026-10-15T05:00:00Z', TOKYO, later), 'Yesterday')
})

test('the day counts across a daylight saving change', () => {
  // Boise falls back on November 1, 2026: that day is 25 hours long, and still one day
  assert.equal(dayNumber('2026-11-01T06:30:00Z', BOISE), dayNumber('2026-11-02T06:30:00Z', BOISE)) // 12:30 AM MDT and 11:30 PM MST
  assert.equal(dayNumber('2026-11-02T07:30:00Z', BOISE) - dayNumber('2026-11-01T06:30:00Z', BOISE), 1)
  assert.equal(words('2026-11-01T06:30:00Z', BOISE, '2026-11-02T19:00:00Z'), 'Yesterday')
})

test('a date that is not one gives nothing', () => {
  assert.equal(words('not a date'), '')
  assert.ok(Number.isNaN(dayNumber('not a date')))
})

// A coming day (0.9.19): a stage's "Next here"
const DENVER = 'America/Denver'
const ahead = (when, zone = BOISE, now = NOW) => dayAhead(when, now, zone, 'en-US')

test('a coming day: today, tomorrow, then the weekday and short date', () => {
  assert.equal(ahead('2026-10-16T05:59:00Z'), 'Today') // 11:59 PM tonight
  assert.equal(ahead('2026-10-16T06:00:00Z'), 'Tomorrow') // 12:00 AM on the 16th
  assert.equal(ahead('2026-10-17T05:59:00Z'), 'Tomorrow')
  assert.equal(ahead('2026-10-17T06:00:00Z'), 'Saturday, Oct 17')
  assert.equal(ahead('2026-12-19T01:00:00Z'), 'Friday, Dec 18') // 6:00 PM on the 18th, weeks away
  // A day already gone (an event still on from earlier) by its date, never Yesterday
  assert.equal(ahead('2026-10-14T18:00:00Z'), 'Wednesday, Oct 14')
})

test('a coming day in another year has its year, and tomorrow is tomorrow across New Year', () => {
  const eve = '2026-12-31T19:00:00Z' // noon on New Year's Eve in Boise
  assert.equal(ahead('2027-01-01T06:30:00Z', BOISE, eve), 'Today') // 11:30 PM on the 31st there
  assert.equal(ahead('2027-01-02T01:00:00Z', BOISE, eve), 'Tomorrow') // 6:00 PM on January 1
  assert.equal(ahead('2027-01-03T01:00:00Z', BOISE, eve), 'Saturday, Jan 2, 2027')
  assert.equal(ahead('2027-12-18T01:00:00Z', BOISE), 'Friday, Dec 17, 2027')
})

test('a coming day follows the time zone', () => {
  // 11:30 PM on the 15th in Boise is the 16th in UTC, and the afternoon of the 16th in Tokyo, where NOW is already the 16th
  const late = '2026-10-16T05:30:00Z'
  assert.equal(ahead(late, BOISE), 'Today')
  assert.equal(ahead(late, UTC), 'Tomorrow')
  assert.equal(ahead(late, TOKYO), 'Today')
  // New Year's Eve noon in Boise is already January 1 in Tokyo: a Boise evening event is that day there
  assert.equal(ahead('2027-01-01T06:30:00Z', UTC, '2026-12-31T19:00:00Z'), 'Tomorrow')
  assert.equal(ahead('2027-01-01T06:30:00Z', TOKYO, '2026-12-31T19:00:00Z'), 'Today')
})

test('a coming day across daylight saving in Denver', () => {
  // Falls back on Sunday, November 1, 2026: from 6:00 PM on Saturday the 31st (MDT), Sunday is one day ahead however long it is
  const saturday = '2026-11-01T00:00:00Z'
  assert.equal(ahead('2026-11-01T07:30:00Z', DENVER, saturday), 'Tomorrow') // 1:30 AM MDT, before the change
  assert.equal(ahead('2026-11-02T06:30:00Z', DENVER, saturday), 'Tomorrow') // 11:30 PM MST, after it
  assert.equal(ahead('2026-11-02T07:30:00Z', DENVER, saturday), 'Monday, Nov 2') // 12:30 AM MST on Monday
  // Springs forward on Sunday, March 14, 2027: a 23-hour day
  const march = '2027-03-13T19:00:00Z' // noon MST on Saturday the 13th
  assert.equal(ahead('2027-03-14T07:30:00Z', DENVER, march), 'Tomorrow') // 12:30 AM MST
  assert.equal(ahead('2027-03-15T05:30:00Z', DENVER, march), 'Tomorrow') // 11:30 PM MDT
  assert.equal(ahead('2027-03-15T06:30:00Z', DENVER, march), 'Monday, Mar 15') // 12:30 AM MDT on Monday
})

test('a coming day that is not one gives nothing', () => {
  assert.equal(ahead('not a date'), '')
})
