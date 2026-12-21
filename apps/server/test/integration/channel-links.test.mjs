// What goes with a deleted channel's row (lib/channelLinks.ts). Its row takes everything that names the channel along, in
// one statement, while whoever posts in it waits: so whatever can grow must be emptied first. Every foreign key
// to `channels` is in one of two lists, emptied first or goes with the row (and why it can't be many), and a new table
// that names a channel fails here until somebody decides. Asked of the database's own catalog.
//   node apps/server/test/integration/channel-links.test.mjs      (needs DATABASE_URL only)
import { createRequire } from 'node:module'
import { check, envVar, finish, REPO } from './helpers.mjs'
import { EMPTIED_FIRST, GOES_WITH_THE_ROW } from '../../src/lib/channelLinks.ts'

const db = new (createRequire(`${REPO}/apps/server/package.json`)('pg').Client)({ connectionString: envVar('DATABASE_URL') })
await db.connect()
const links = async () => (await db.query(`select c.conrelid::regclass::text || '.' || a.attname as key from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
  where c.contype = 'f' and c.confrelid = 'channels'::regclass and c.connamespace = 'public'::regnamespace order by 1`)).rows.map((r) => r.key)
const listed = [...Object.keys(EMPTIED_FIRST), ...Object.keys(GOES_WITH_THE_ROW)]
const missing = (keys) => keys.filter((k) => !listed.includes(k))

const keys = await links()
check('every foreign key to channels is emptied first or said to go with the row', [], missing(keys))
check('… and both lists name only keys there are, each once', [[], listed.length], [listed.filter((k) => !keys.includes(k)), new Set(listed).size])
check('… each that goes with the row says why it can’t be many', true, Object.values(GOES_WITH_THE_ROW).every((why) => why.length > 5))
// (the check itself: a table that names a channel and is in neither list is found)
// (in a transaction that's undone, so no other suite sees the table)
await db.query('begin')
await db.query('create table it_chlinks_scratch (channel_id uuid references channels (id) on delete cascade)')
check('a new table that names a channel is missing from both', ['it_chlinks_scratch.channel_id'], missing(await links()))
await db.query('rollback')
await db.end()
await finish()
