// Every foreign key has an index its column leads (migration 0186 on 1.0.x; on 1.1.0 and later team-mod R1's 0179 for
// those that point at channels, roles and servers and R2's 0185 for the rest, which 0186 repeats). Deleting a row makes
// Postgres look for the rows pointing at it, for each row deleted: with no such index each look reads the whole table, so
// deleting one person's webhook, message or account cost more the more the whole instance held, and held up whatever
// waited for it. A new foreign key with no such index fails here: give it one in its migration (partial, `where
// the_column is not null`, when the column can be empty). Asked of the database's own catalog.
//   node apps/server/test/integration/foreign-key-indexes.test.mjs      (needs DATABASE_URL only)
import { check, finish, query } from './helpers.mjs'

// A foreign key whose index would cost its table's writes more than the looks it saves: 'table.column' → why, with what
// was measured. One that has an index after all fails too, so the list can't go stale.
const EXCEPT = {}

// A foreign key on several columns is found by an index leading with any one of them
const keys = `select c.confrelid::regclass::text as parent, c.conrelid::regclass::text || '.' || (select string_agg(a.attname, ',' order by k.n) from unnest(c.conkey) with ordinality k(attnum, n) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as key,
    exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
      where i.indrelid = c.conrelid and i.indkey[0] = any(c.conkey) and i.indisvalid
        and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = format('(%I IS NOT NULL)', a.attname))) as indexed
  from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace order by 1, 2`
const all = await query(keys)
for (const parent of [...new Set(all.map((k) => k.parent))]) {
  const its = all.filter((k) => k.parent === parent)
  check(`foreign keys to ${parent} without an index leading with the column (${its.length} in all)`, [], its.filter((k) => !k.indexed && !(k.key in EXCEPT)).map((k) => k.key))
}
check('every exception names a foreign key that has no index', [], Object.keys(EXCEPT).filter((key) => !all.some((k) => k.key === key && !k.indexed)))
// (the query itself: it finds the keys there are)
check('the catalog was read: "user", messages, channels, roles and servers each have foreign keys to them', true, ['"user"', 'messages', 'channels', 'roles', 'servers'].every((p) => all.some((k) => k.parent === p)))
await finish()
