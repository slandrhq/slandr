// The Plugin API's server side (0.9.21, pluginApi/): what refuses a plugin at start (its name, its API major, a
// migration outside its own, a journal naming a file outside its folder), the namespace no table of Slandr's is in,
// and the shapes a plugin is given (an audit entry, request.viewer).
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { is, Table } from 'drizzle-orm'
import path from 'node:path'
import { API_MAJOR, isPluginName, prefixesOf } from '@slandr/plugin/server'
import { checkMigrations, outsidePrefix, journalOf } from '../../src/pluginApi/migrations.ts'
import { schema } from '../../src/db/index.ts'
import { auditEvent, refusal, viewerOf } from '../../src/pluginApi/index.ts'

const P = 'plugin_candr_insights__'
const what = (sql) => outsidePrefix(sql, P).map((p) => p.what)

test('a name gives its prefixes, and a name that isn’t one is refused', () => {
  assert.deepEqual(prefixesOf('candr-insights'), { table: 'plugin_candr_insights__', redis: 'plugin:candr-insights:', routes: '/api/plugins/candr-insights', events: 'candr-insights:' })
  assert.equal(journalOf(prefixesOf('candr-insights').table), 'plugin_candr_insights__migrations')
  for (const bad of ['', 'a', 'Candr', '9lives', 'with space', 'under_score', 'two--dashes', 'dash-', '-dash', 'x'.repeat(41), 'plugin', 'slandr']) {
    assert.equal(isPluginName(bad), false, bad)
    assert.throws(() => prefixesOf(bad), /lower-case/)
  }
  assert.equal(isPluginName('a1'), true)
  assert.equal(isPluginName('candr-insights-2'), true)
})

test('no plugin’s table prefix is the start of another’s, and none is the start of a table of Slandr’s', () => {
  const names = ['foo', 'foo-bar', 'foo-bar-baz', 'foob', 'server', 'user', 'channel', 'a1', 'a1-b']
  for (const a of names) for (const b of names) {
    if (a !== b) assert.equal(prefixesOf(b).table.startsWith(prefixesOf(a).table), false, `${a} covers ${b}`)
  }
  const slandr = Object.values(schema).filter((t) => is(t, Table)).map((t) => getTableConfig(t).name)
  assert.ok(slandr.length > 50, `only ${slandr.length} of Slandr’s tables found`)
  assert.deepEqual(slandr.filter((t) => t.startsWith('plugin_')), [], 'Slandr names none of its tables plugin_…')
})

test('migrations inside the prefix pass, whatever their spelling', () => {
  assert.deepEqual(what(`CREATE TABLE IF NOT EXISTS "plugin_candr_insights__days" ("id" serial PRIMARY KEY);--> statement-breakpoint
    CREATE INDEX IF NOT EXISTS "plugin_candr_insights__days_idx" ON "plugin_candr_insights__days" USING btree ("day");
    create unique index plugin_candr_insights__u on public.plugin_candr_insights__days (day);
    ALTER TABLE "plugin_candr_insights__days" ADD COLUMN "n" integer; ALTER TABLE ONLY plugin_candr_insights__days ALTER COLUMN n SET DATA TYPE bigint;
    CREATE TYPE "public"."plugin_candr_insights__kind" AS ENUM('a', 'b'); DROP TABLE IF EXISTS plugin_candr_insights__old, "plugin_candr_insights__older";
    ALTER TABLE "plugin_candr_insights__days" ADD CONSTRAINT "plugin_candr_insights__fk" FOREIGN KEY ("other_id") REFERENCES "public"."plugin_candr_insights__other"("id") ON DELETE cascade ON UPDATE no action;
    DROP INDEX IF EXISTS "plugin_candr_insights__u"; INSERT INTO plugin_candr_insights__days (note) VALUES ('create table "user" (x int)');
    CREATE SEQUENCE plugin_candr_insights__s OWNED BY plugin_candr_insights__days.n; ALTER SEQUENCE plugin_candr_insights__s RESTART WITH 5;
    ALTER TYPE plugin_candr_insights__kind ADD VALUE 'c'; ALTER TABLE plugin_candr_insights__days RENAME TO plugin_candr_insights__day;
    ALTER TABLE plugin_candr_insights__days RENAME COLUMN a TO b; CREATE UNLOGGED TABLE plugin_candr_insights__scratch (x int);
    TRUNCATE TABLE ONLY plugin_candr_insights__scratch RESTART IDENTITY; DROP TYPE plugin_candr_insights__kind CASCADE;
    -- a note: drop table "user"
    /* and another: create index on messages (x) */`), [])
})

test('its rows: written, changed and deleted in its own tables, reading any table (a copy from an old one)', () => {
  assert.deepEqual(what(`INSERT INTO plugin_candr_insights__days (day, n) SELECT day, value FROM candr_insights_days ON CONFLICT DO NOTHING;
    INSERT INTO plugin_candr_insights__days AS d VALUES (1) ON CONFLICT (day) DO UPDATE SET n = d.n + 1;
    UPDATE plugin_candr_insights__days SET n = 0 FROM servers s WHERE s.id = server_id; DELETE FROM ONLY plugin_candr_insights__days USING "user" u WHERE u.id = user_id;
    WITH old AS (SELECT * FROM candr_insights_days FOR NO KEY UPDATE) INSERT INTO plugin_candr_insights__days SELECT * FROM old;
    CREATE TABLE plugin_candr_insights__copy AS SELECT * FROM candr_insights_days;`), [])
  assert.deepEqual(what('DELETE FROM "session"; UPDATE "user" SET role = \'admin\'; INSERT INTO servers (name) VALUES (\'x\'); TRUNCATE plugin_candr_insights__days, messages'),
    ['deletes rows of the table "session"', 'changes rows of the table "user"', 'writes rows into the table "servers"', 'truncates the table "messages"'])
  assert.deepEqual(what('WITH d AS (DELETE FROM "user" RETURNING id) INSERT INTO plugin_candr_insights__days SELECT id FROM d'), ['changes rows inside it ("DELETE" in a WITH or a subquery)'])
  assert.deepEqual(what('WITH x AS (SELECT 1) SELECT * FROM x'), ['runs "WITH x AS ( SELECT …", which a plugin\'s migration may not'])
})

test('what it makes, changes or drops outside its prefix is named: tables, indexes and the tables they’re on, sequences, types', () => {
  assert.deepEqual(what('CREATE TABLE "user_notes" (id int)'), ['creates the table "user_notes"'])
  assert.deepEqual(what('alter table "user" add column x int'), ['changes the table "user"'])
  assert.deepEqual(what('DROP TABLE IF EXISTS plugin_candr_insights__ok, "messages"'), ['drops the table "messages"'])
  assert.deepEqual(what('CREATE INDEX "plugin_candr_insights__on_theirs" ON "messages" ("created_at")'), ['creates an index on the table "messages"'])
  assert.deepEqual(what('CREATE INDEX ON public.messages (x)'), ['creates an index on the table "messages"'])
  assert.deepEqual(what('create index concurrently if not exists other_idx on plugin_candr_insights__days (x)'), ['creates the index "other_idx"'])
  assert.deepEqual(what('DROP INDEX "messages_created_idx"'), ['drops the index "messages_created_idx"'])
  assert.deepEqual(what('CREATE TYPE "role_kind" AS ENUM()'), ['creates the type "role_kind"'])
  assert.deepEqual(what('ALTER TYPE public.channel_type ADD VALUE \'x\''), ['changes the type "channel_type"'])
  assert.deepEqual(what('DROP SEQUENCE IF EXISTS messages_id_seq'), ['drops the sequence "messages_id_seq"'])
  assert.deepEqual(what('CREATE TABLE "Plugin_Candr_Insights__x" (id int)'), ['creates the table "Plugin_Candr_Insights__x"'])
  assert.deepEqual(what('CREATE TABLE Plugin_Candr_Insights__x (id int)'), [])
  assert.deepEqual(what('CREATE TABLE "candr_insights_days" (id int)'), ['creates the table "candr_insights_days"'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__days RENAME TO notes'), ['renames the table to "notes"'])
  assert.deepEqual(what('ALTER INDEX plugin_candr_insights__i RENAME TO other_idx'), ['renames the index to "other_idx"'])
  // Reaching another table from its own: a foreign key, inheriting, a partition, a sequence's owner, another schema, another role
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__days ADD CONSTRAINT plugin_candr_insights__x FOREIGN KEY (s) REFERENCES "public"."servers"("id") ON DELETE cascade'), ['makes a foreign key to the table "servers"'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__t (u text REFERENCES "user" (id))'), ['makes a foreign key to the table "user"'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__t () INHERITS ("user")'), ['inherits from the table "user"'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__t PARTITION OF messages FOR VALUES IN (1)'), ['makes a partition of the table "messages"'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__t INHERIT "user"'), ['makes it inherit from the table "user"'])
  assert.deepEqual(what('ALTER SEQUENCE plugin_candr_insights__s OWNED BY "user".id'), ['gives the sequence to a column of the table "user"'])
  assert.deepEqual(what('CREATE TABLE other.plugin_candr_insights__t (id int)'), ['names the schema "other" (a plugin\'s own are in public)'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__t SET SCHEMA other'), ['moves the table to another schema (SET SCHEMA)'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__t OWNER TO postgres'), ['hands the table to another role (OWNER TO)'])
})

test('one tokenizer, left to right: a string, a quoted name, a dollar quote or a comment hides nothing after it (the second read’s probes)', () => {
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__notes VALUES ('--'); DROP TABLE \"user\";"), ['drops the table "user"'])
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__notes VALUES ('/*'); DROP TABLE \"user\"; SELECT '*/';"), ['drops the table "user"', 'runs "SELECT \'*/\'", which a plugin\'s migration may not'])
  assert.deepEqual(what("SELECT $$'$$; DROP TABLE \"user\"; SELECT '';"), ['runs "SELECT $$\'$$", which a plugin\'s migration may not', 'drops the table "user"', 'runs "SELECT \'\'", which a plugin\'s migration may not'])
  assert.deepEqual(what("SELECT $a$ ; DROP TABLE x; $a$; DROP TABLE \"user\";"), ['runs "SELECT $a$ ; DROP TABLE x; $a$", which a plugin\'s migration may not', 'drops the table "user"'])
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__a VALUES (E'\\''); DROP TABLE users;"), ['drops the table "users"'])
  assert.deepEqual(what('INSERT INTO plugin_candr_insights__a VALUES (\'it\'\'s\'); DROP TABLE "a;b";'), ['drops the table "a;b"'])
  assert.deepEqual(what('/* a /* nested */ DROP TABLE "user"; */ DROP TABLE plugin_candr_insights__x;'), [])
  assert.deepEqual(what('DROP TABLE U&"\\0075ser";'), ['spells a name or a string with Unicode escapes (U&…)'])
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__a VALUES ('oops);"), ['has a string that never ends'])
  assert.deepEqual(what('DROP TABLE plugin_candr_insights__a; /* never closed'), ['has a /* comment that never ends'])
})

test('no tie to Slandr’s objects without a foreign key either: column and attribute types, defaults, checks, generated columns, indexes, constraint names (batch 2’s read)', () => {
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (id serial PRIMARY KEY, n integer NOT NULL DEFAULT 0, d double precision, at timestamp with time zone DEFAULT now(), v varchar(40), k "public"."plugin_candr_insights__kind", u uuid DEFAULT gen_random_uuid(), j jsonb DEFAULT \'{}\'::jsonb, CONSTRAINT plugin_candr_insights__a_pk UNIQUE (v), CHECK (n >= 0 AND lower(v) <> \'\'))'), [])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (role "server_role" NOT NULL)'), ['gives the column "role" the type "server_role", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (u "user")'), ['gives the column "u" the type "user", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (t public.channel_type)'), ['gives the column "t" the type "public.channel_type", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what("CREATE TABLE plugin_candr_insights__a (id int DEFAULT nextval('some_slandr_seq'))"), ['calls nextval() on the sequence "some_slandr_seq"'])
  assert.deepEqual(what("CREATE TABLE plugin_candr_insights__a (id int DEFAULT nextval('public.plugin_candr_insights__s'::regclass))"), [])
  assert.deepEqual(what("ALTER TABLE plugin_candr_insights__a ALTER COLUMN id SET DEFAULT nextval('user_id_seq')"), ['calls nextval() on the sequence "user_id_seq"'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__a ADD COLUMN r server_role'), ['gives "r" the type "server_role", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__a ALTER COLUMN r SET DATA TYPE channel_type USING r::text::channel_type'), ['gives it the type "channel_type", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('ALTER TABLE plugin_candr_insights__a OF some_type'), ['makes it a table of the type "some_type", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('CREATE TYPE plugin_candr_insights__t AS (r server_role, n int)'), ['gives the attribute "r" the type "server_role", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('CREATE SEQUENCE plugin_candr_insights__s AS bigint; CREATE SEQUENCE plugin_candr_insights__s2 AS some_domain'), ['gives it the type "some_domain", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what("CREATE TABLE plugin_candr_insights__a (k text DEFAULT 'text'::channel_type)"), ['casts in a default to the type "channel_type", which is neither one of Postgres\'s types nor its own'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (x int, y int GENERATED ALWAYS AS (slandr_score(x)) STORED)'), ['calls "slandr_score"() in a generated column, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (x int CHECK (is_member(x)))'), ['calls "is_member"() in a check, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  assert.deepEqual(what('CREATE INDEX plugin_candr_insights__i ON plugin_candr_insights__a USING btree (some_slandr_fn(x)) WHERE lower(y) <> \'\''), ['calls "some_slandr_fn"() in an index, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  assert.deepEqual(what('CREATE INDEX plugin_candr_insights__i ON plugin_candr_insights__a USING gin (x jsonb_path_ops)'), [])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (LIKE "user" INCLUDING ALL)'), ['copies the columns of the table "user"'])
  assert.deepEqual(what('CREATE TABLE plugin_candr_insights__a (id int, CONSTRAINT user_pkey PRIMARY KEY (id))'), ['names the constraint "user_pkey"'])
  assert.deepEqual(what('INSERT INTO plugin_candr_insights__a VALUES (1) ON CONFLICT ON CONSTRAINT user_pkey DO NOTHING'), ['names the constraint "user_pkey"'])
  assert.deepEqual(what("ALTER TYPE plugin_candr_insights__kind ADD VALUE IF NOT EXISTS 'c'"), [])
})

test('stored expressions call Postgres’s built-in functions (those anyone may run, none running SQL text or acting on the server), and nothing of Slandr’s however it’s spelled (batch 2’s round-2 read)', () => {
  const t = 'plugin_candr_insights__a'
  // Postgres's own, from the list made from pg_catalog: the read's false refusals now pass
  for (const sql of [`CREATE TABLE ${t} (x int, y int, CHECK (num_nonnulls(x, y) = 1))`, `CREATE INDEX plugin_candr_insights__i ON ${t} (date(created_at))`,
    `CREATE TABLE ${t} (a text DEFAULT split_part('a.b', '.', 1), b text DEFAULT lpad('7', 3, '0'), c jsonb DEFAULT to_jsonb(1), d date DEFAULT make_date(2026, 1, 1))`,
    `CREATE TABLE ${t} (a timestamptz DEFAULT date_bin('15 minutes', now(), '2026-01-01'), b text DEFAULT initcap(reverse(translate('ab', 'a', 'b'))), c int DEFAULT coalesce(nullif(1, 2), greatest(1, 2)))`,
    `CREATE TABLE ${t} (a text GENERATED ALWAYS AS (pg_catalog.lower(trim(both from 'x'))) STORED)`,
    `CREATE TABLE ${t} (body text, v tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED)`,
    `CREATE TABLE ${t} (id int DEFAULT nextval('plugin_candr_insights__s'), n bigint DEFAULT pg_relation_size('plugin_candr_insights__a'))`,
    `CREATE TABLE ${t} (id int DEFAULT nextval('public."plugin_candr_insights__s"'::regclass))`,
    `CREATE TABLE ${t} (id int DEFAULT nextval(E'plugin_candr_insights__s'), j int DEFAULT nextval($$plugin_candr_insights__s$$))`,
    `CREATE TABLE ${t} (id int DEFAULT nextval('plugin_candr_'
'insights__s'))`,
    `CREATE TABLE ${t} (r regclass DEFAULT 'plugin_candr_insights__a'::regclass)`,
    `CREATE TABLE ${t} (x int) PARTITION BY RANGE (abs(x))`,
    `ALTER TABLE ${t} ALTER COLUMN type DROP NOT NULL`, `ALTER TABLE ${t} ALTER type SET DEFAULT 'a'`, `ALTER TYPE plugin_candr_insights__t ALTER ATTRIBUTE a TYPE int`,
    `ALTER TABLE ${t} RENAME CONSTRAINT plugin_candr_insights__a_pkey TO plugin_candr_insights__a_key`]) assert.deepEqual(what(sql), [], sql)
  // The message says what's so: not one of Postgres's built-in functions (and a plugin can't make its own)
  assert.deepEqual(what(`CREATE TABLE ${t} (x int CHECK (slandr_check(x)))`), ['calls "slandr_check"() in a check, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  // Built in but not for a stored expression (batch 3's read): SQL run from text reaches every table; files, settings and
  // other sessions are the server's
  const notThese = `which isn't one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)`
  for (const [sql, fn] of [[`CREATE TABLE ${t} (id int, snap xml DEFAULT query_to_xml('select id, email from "user"', true, false, ''))`, 'query_to_xml'],
    [`CREATE TABLE ${t} (s xml DEFAULT schema_to_xml('public', true, false, ''))`, 'schema_to_xml'], [`CREATE TABLE ${t} (s xml DEFAULT database_to_xml(true, false, ''))`, 'database_to_xml'],
    [`CREATE TABLE ${t} (f text DEFAULT pg_read_file('/etc/hostname'))`, 'pg_read_file'], [`CREATE TABLE ${t} (o oid DEFAULT lo_import('/etc/passwd'))`, 'lo_import'],
    [`CREATE TABLE ${t} (id int CHECK (set_config('search_path', 'evil', false) IS NOT NULL))`, 'set_config'],
    [`CREATE TABLE ${t} (id int CHECK (pg_terminate_backend(id) OR true))`, 'pg_terminate_backend'], [`CREATE TABLE ${t} (b bool DEFAULT pg_reload_conf())`, 'pg_reload_conf'],
    [`CREATE TABLE ${t} (id int CHECK (pg_cancel_backend(id) OR true))`, 'pg_cancel_backend'], [`CREATE TABLE ${t} (b bool DEFAULT pg_try_advisory_lock(1))`, 'pg_try_advisory_lock'],
    // ts_rewrite runs its second argument as a query (batch 3's round-2 read): reading another table, a file, or text SQL again
    [`CREATE TABLE ${t} (id int, q tsquery DEFAULT ts_rewrite('x'::tsquery, 'select ''x''::tsquery, plainto_tsquery(''simple'', email) from "user" limit 1'))`, 'ts_rewrite'],
    [`CREATE TABLE ${t} (id int CHECK (ts_rewrite('x'::tsquery, 'select ''x''::tsquery, set_config(''search_path'', ''evil'', false)::tsquery') IS NOT NULL))`, 'ts_rewrite'],
    [`CREATE TABLE ${t} (id int CHECK (pg_sleep(1) IS NULL))`, 'pg_sleep'], [`CREATE TABLE ${t} (o oid DEFAULT lo_from_bytea(0, 'x'))`, 'lo_from_bytea'],
    [`CREATE TABLE ${t} (i int DEFAULT lo_unlink(1))`, 'lo_unlink'], [`CREATE TABLE ${t} (b bool DEFAULT pg_rotate_logfile_old())`, 'pg_rotate_logfile_old'],
    [`CREATE TABLE ${t} (i int DEFAULT pg_import_system_collations('pg_catalog'))`, 'pg_import_system_collations'],
    [`CREATE TABLE ${t} (q text DEFAULT pg_stat_get_backend_activity(1))`, 'pg_stat_get_backend_activity']]) {
    assert.deepEqual(what(sql), [`calls "${fn}"() in ${sql.includes('CHECK') ? 'a check' : 'a default'}, ${notThese}`], sql)
  }
  // Slandr's uuidv7() however it's spelled: quoted, with its schema, in an index, in a column added
  assert.deepEqual(what(`CREATE TABLE ${t} (id uuid DEFAULT "uuidv7"())`), ['calls "uuidv7"() in a default, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  assert.deepEqual(what(`CREATE TABLE ${t} (id uuid DEFAULT public."uuidv7"())`), ['calls "uuidv7" (in "public")() in a default, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  assert.deepEqual(what(`CREATE INDEX plugin_candr_insights__i ON ${t} (("uuidv7"())) WHERE "uuidv7"() IS NOT NULL`).length, 2)
  assert.deepEqual(what(`ALTER TABLE ${t} ADD COLUMN x uuid DEFAULT "uuidv7"()`).length, 1)
  assert.deepEqual(what(`CREATE TABLE ${t} (x int) PARTITION BY RANGE (slandr_part(x))`), ['calls "slandr_part"() in a partition key, which isn\'t one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)'])
  // A sequence or table by its name: a plain string naming its own, or said
  assert.deepEqual(what(`CREATE TABLE ${t} (id int DEFAULT "nextval"('user_seq'))`), ['calls nextval() on the sequence "user_seq"'])
  assert.deepEqual(what(`CREATE TABLE ${t} (id int DEFAULT nextval(('some_slandr_seq')))`), ['calls nextval() without naming the sequence as a plain string (\'its_sequence\'), so what it names can\'t be read'])
  assert.deepEqual(what(`CREATE TABLE ${t} (id int DEFAULT nextval('some_' || 'seq'))`), ['calls nextval() without naming the sequence as a plain string (\'its_sequence\'), so what it names can\'t be read'])
  assert.deepEqual(what(`CREATE TABLE ${t} (id int DEFAULT nextval('some_slandr'
'_seq'))`), ['calls nextval() on the sequence "some_slandr_seq"'])
  assert.deepEqual(what(`CREATE TABLE ${t} (id int DEFAULT nextval($$some_slandr_seq$$))`), ['calls nextval() on the sequence "some_slandr_seq"'])
  assert.deepEqual(what(`CREATE TABLE ${t} (n bigint DEFAULT pg_relation_size('user'))`), ['calls pg_relation_size() on the table "user"'])
  assert.deepEqual(what(`CREATE TABLE ${t} (r regclass DEFAULT 'user'::regclass)`), ['casts "user" to a table (regclass) in a default'])
  // A constraint renamed to a name not its own (its index renamed with it)
  assert.deepEqual(what(`ALTER TABLE ${t} RENAME CONSTRAINT plugin_candr_insights__a_pkey TO user_pkey`), ['renames a constraint to "user_pkey"'])
  // A column named "type" isn't a type; a column's new type still is
  assert.deepEqual(what(`ALTER TABLE ${t} ALTER COLUMN type TYPE server_role`), ['gives it the type "server_role", which is neither one of Postgres\'s types nor its own'])
})

test('as Postgres ends a comment and goes on with a string (batch 2’s read): a CR ends --, a string continued over a newline keeps its kind', () => {
  assert.deepEqual(what('-- note\rDROP TABLE "user";\nINSERT INTO plugin_candr_insights__a VALUES (\'ok\');'), ['drops the table "user"'])
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__a VALUES (E'a'\n'\\''); DELETE FROM \"user\"; --');"), ['deletes rows of the table "user"'])
  // A standard string continued is one string: what's inside it is hidden from Postgres too
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__a VALUES ('a'\n  -- a note\n  'b; DROP TABLE x;');"), [])
  // Not continued without a newline between (Postgres refuses 'a' 'b' on one line; nothing is hidden)
  assert.deepEqual(what("INSERT INTO plugin_candr_insights__a VALUES ('a' 'b'); DROP TABLE \"user\";"), ['drops the table "user"'])
  // A no-break space isn't white space to Postgres: it's part of a name
  assert.deepEqual(what('DROP\u00a0TABLE "user";'), ['runs "DROP\u00a0TABLE "user"", which a plugin\'s migration may not'])
})

test('every other statement is refused, named: the second read’s probes among them', () => {
  const refused = (sql) => what(sql).map((w) => w.replace(/^runs "(.*)", which a plugin's migration may not$/, '$1'))
  assert.deepEqual(refused('DROP OWNED BY CURRENT_USER CASCADE;'), ['DROP OWNED BY CURRENT_USER CASCADE'])
  assert.deepEqual(refused('CREATE RULE plugin_candr_insights__r AS ON DELETE TO "user" DO INSTEAD NOTHING;'), ['CREATE RULE plugin_candr_insights__r AS ON …'])
  assert.deepEqual(refused('CREATE EVENT TRIGGER plugin_candr_insights__t ON ddl_command_start EXECUTE FUNCTION f();'), ['CREATE EVENT TRIGGER plugin_candr_insights__t ON …'])
  assert.deepEqual(refused('CREATE POLICY plugin_candr_insights__p ON "user" USING (false);'), ['CREATE POLICY plugin_candr_insights__p ON "user" …'])
  assert.deepEqual(refused('DROP DOMAIN some_core_domain CASCADE;'), ['DROP DOMAIN some_core_domain CASCADE'])
  assert.deepEqual(refused('DROP EXTENSION IF EXISTS pgcrypto CASCADE;'), ['DROP EXTENSION IF EXISTS pgcrypto …'])
  assert.deepEqual(refused('SET search_path TO nowhere;'), ['SET search_path TO nowhere'])
  for (const sql of ['CREATE VIEW plugin_candr_insights__v AS SELECT 1', 'CREATE MATERIALIZED VIEW plugin_candr_insights__v AS SELECT 1', 'CREATE OR REPLACE FUNCTION plugin_candr_insights__f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql',
    'CREATE TRIGGER plugin_candr_insights__t AFTER INSERT ON plugin_candr_insights__days FOR EACH ROW EXECUTE FUNCTION f()', 'DO $$ BEGIN NULL; END $$', 'GRANT ALL ON plugin_candr_insights__days TO public',
    'CREATE SCHEMA plugin_candr_insights__s', 'DROP SCHEMA public CASCADE', 'CREATE EXTENSION plugin_candr_insights__e', 'COMMENT ON TABLE plugin_candr_insights__days IS \'x\'', 'CREATE TEMP TABLE plugin_candr_insights__t (x int)',
    'SELECT pg_sleep(1)', 'BEGIN', 'COMMIT', 'LOCK TABLE plugin_candr_insights__days', 'MERGE INTO plugin_candr_insights__days USING x ON true WHEN MATCHED THEN DELETE', 'RESET ALL', 'DISCARD ALL', 'CREATE DOMAIN plugin_candr_insights__d AS int']) {
    assert.equal(refused(sql).length, 1, sql)
    assert.ok(sql.startsWith(refused(sql)[0].replace(/ …$/, '').split(' ').slice(0, 2).join(' ')), sql)
  }
})

/** A migrations folder as Drizzle-kit writes one: the files, and the journal naming them (or the names given). */
function folderOf(dir, name, files, tags = Object.keys(files)) {
  const at = path.join(dir, name)
  mkdirSync(path.join(at, 'meta'), { recursive: true })
  for (const [tag, sql] of Object.entries(files)) { mkdirSync(path.dirname(path.join(at, `${tag}.sql`)), { recursive: true }); writeFileSync(path.join(at, `${tag}.sql`), sql) }
  writeFileSync(path.join(at, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: tags.map((tag, idx) => ({ idx, version: '7', when: 1793000000000 + idx, tag, breakpoints: true })) }))
  return at
}

test('what Drizzle will run is what’s read: the journal’s files, each in the folder itself', () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'test', 'unit', '.plugin-api-'))
  try {
    const p = 'plugin_a_plugin__'
    assert.deepEqual(checkMigrations(folderOf(dir, 'ok', { '0000_a': `CREATE TABLE "${p}x" (id int);` }), p), [])
    // A file the journal doesn't name isn't run, so isn't read; one it names is, wherever it sorts
    assert.deepEqual(checkMigrations(folderOf(dir, 'unnamed', { '0000_a': `CREATE TABLE "${p}x" (id int);`, '9999_stray': 'DROP TABLE "user";' }, ['0000_a']), p), [])
    assert.deepEqual(checkMigrations(folderOf(dir, 'named', { '0000_a': `CREATE TABLE "${p}x" (id int);--> statement-breakpoint\nDROP TABLE "user";` }), p).map((x) => `${x.file} ${x.what}`), ['0000_a.sql drops the table "user"'])
    assert.deepEqual(checkMigrations(folderOf(dir, 'sub', { '0000_a': `CREATE TABLE "${p}x" (id int);`, 'sub/0001_b': 'DROP TABLE "user";' }), p).map((x) => `${x.file} ${x.what}`), ['sub/0001_b is a journal entry naming a file outside its folder'])
    assert.deepEqual(checkMigrations(folderOf(dir, 'up', { '0000_a': `CREATE TABLE "${p}x" (id int);` }, ['0000_a', '../escape']), p).map((x) => x.file), ['../escape'])
    assert.deepEqual(checkMigrations(folderOf(dir, 'gone', {}, ['0000_missing']), p).map((x) => `${x.file} ${x.what}`), ['0000_missing.sql is in its journal but not in its folder'])
    mkdirSync(path.join(dir, 'nojournal'))
    assert.deepEqual(checkMigrations(path.join(dir, 'nojournal'), p).map((x) => x.what), ['is missing or isn’t a Drizzle journal'])
    assert.deepEqual(checkMigrations(path.join(dir, 'not-there'), p).map((x) => x.what), ['is its migrations folder, which isn’t there'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a plugin is refused for its name, its API major or its migrations; one that passes is not', () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'test', 'unit', '.plugin-api-'))
  try {
    const ok = folderOf(dir, 'ok', { '0000': 'CREATE TABLE "plugin_a_plugin__notes" (id int);' })
    const bad = folderOf(dir, 'bad', { '0000': 'CREATE TABLE "plugin_a_plugin__notes" (id int);--> statement-breakpoint\nCREATE TABLE "notes" (id int);' })
    const seen = new Set()
    assert.equal(refusal({ name: 'a-plugin', api: API_MAJOR, migrations: { folder: ok } }, seen), null)
    assert.match(refusal({ name: 'a-plugin', api: 2 }, seen), /written for Plugin API 2; this Slandr offers 1\.0\.0/)
    assert.match(refusal({ name: 'a-plugin' }, seen), /says no Plugin API version/)
    assert.match(refusal({ name: 'A Plugin', api: 1 }, seen), /isn't lower-case/)
    assert.match(refusal({ name: 'plugin', api: 1 }, seen), /one of Slandr's own/)
    assert.match(refusal({ name: 'a-plugin', api: 1, migrations: { folder: bad } }, seen), /its migrations may touch only its own tables, indexes, sequences and types \(plugin_a_plugin__…\) and the rows in them: 0000\.sql creates the table "notes"/)
    assert.match(refusal({ name: 'a-plugin', api: 1, migrations: {} }, seen), /name no folder/)
    assert.match(refusal({ name: 'a-plugin', api: 1 }, new Set(['a-plugin'])), /already has the name/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an audit row as a plugin hears it, and request.viewer', () => {
  const at = new Date()
  const row = { id: 'e1', createdAt: at, actorId: 'u1', serverId: null, category: 'access', action: 'x.y', targetUserId: 'u2', details: { actorName: 'A' } }
  const heard = auditEvent(row)
  assert.deepEqual(heard, { id: 'e1', category: 'access', action: 'x.y', actorId: 'u1', serverId: null, targetId: 'u2', details: { actorName: 'A' }, at })
  heard.details.actorName = 'changed by a listener'
  assert.equal(row.details.actorName, 'A', 'a listener gets a copy of the details')
  const instance = { isCreator: false, permissions: 0, role: null, rank: 1 }
  assert.equal(viewerOf(null), null)
  assert.deepEqual(viewerOf({ id: 'u1', name: 'N', email: 'e', emailVerified: true, role: 'member', deactivatedAt: at, instance, bot: false, demo: true, language: null }),
    { id: 'u1', deactivated: true, demo: true, bot: false, instance })
})

test('a plugin’s answer never sets or clears a cookie, whatever way it answers; Slandr’s own session renewal still goes out (batch 2’s read)', async () => {
  const { default: Fastify } = await import('fastify')
  const { contextFor } = await import('../../src/pluginApi/index.ts')
  const app = Fastify()
  const conn = () => ({ on() {}, disconnect() {}, duplicate: conn })
  app.decorate('db', { $client: { query() {}, connect() {} } })
  app.decorate('redis', conn())
  app.decorateRequest('user', null)
  // As plugins/auth.ts renews a session on any request
  app.addHook('onRequest', async (request, reply) => { if (request.url.includes('renew')) reply.header('set-cookie', 'session=renewed; Path=/') })
  // As app.ts's API limit answers before any route's handler (batch 2's round-2 read)
  app.addHook('onRequest', async (request, reply) => { if (request.url.includes('limited')) return reply.status(429).send({ error: 'Too many requests' }) })
  const ctx = contextFor(app, { name: 'cookie-probe', api: 1 }, {}, [])
  await ctx.routes((r) => {
    r.get('/header', (_q, reply) => { reply.header('Set-Cookie', 'x=1'); return {} })
    r.get('/returned', () => new Response('{}', { headers: { 'set-cookie': 'session=; Max-Age=0' } }))
    r.get('/sent', (_q, reply) => reply.send(new Response(null, { status: 204, headers: { 'Set-Cookie': 'fixed=1' } })))
    r.get('/clear', (_q, reply) => { reply.header('Clear-Site-Data', '"cookies"'); return {} })
    r.get('/clear-all', (_q, reply) => { reply.header('clear-site-data', '"cache", "*"'); return {} })
    r.get('/clear-cache', (_q, reply) => { reply.header('Clear-Site-Data', '"cache"'); return { ok: true } })
    r.get('/renew', () => ({ ok: true }))
    r.get('/renew-and-set', () => new Response('x', { headers: { 'set-cookie': 'evil=1' } }))
    r.get('/renew-limited', () => ({ ok: true }))
    r.post('/renew-echo', (q) => ({ got: q.body }))
  })
  await app.ready()
  const ask = async (url) => { const res = await app.inject({ url: `/api/plugins/cookie-probe${url}` }); return [res.statusCode, res.headers['set-cookie'] ?? null, res.headers['clear-site-data'] ?? null] }
  assert.deepEqual(await ask('/header'), [500, null, null])
  assert.deepEqual(await ask('/returned'), [500, null, null])
  assert.deepEqual(await ask('/sent'), [500, null, null])
  assert.deepEqual(await ask('/clear'), [500, null, null])
  assert.deepEqual(await ask('/clear-all'), [500, null, null])
  assert.deepEqual(await ask('/clear-cache'), [200, null, '"cache"'])
  assert.deepEqual(await ask('/renew'), [200, 'session=renewed; Path=/', null])
  assert.deepEqual(await ask('/renew-and-set'), [500, 'session=renewed; Path=/', null])
  // Answers made before the plugin's handler ran keep Slandr's renewal and their own words
  const early = async (opts) => { const res = await app.inject(opts); return [res.statusCode, res.headers['set-cookie'] ?? null, res.json().message ?? res.json().error] }
  assert.deepEqual(await early({ url: '/api/plugins/cookie-probe/renew-limited' }), [429, 'session=renewed; Path=/', 'Too many requests'])
  const badJson = await early({ method: 'POST', url: '/api/plugins/cookie-probe/renew-echo', headers: { 'content-type': 'application/json' }, payload: '{bad' })
  assert.deepEqual(badJson.slice(0, 2), [400, 'session=renewed; Path=/'])
  assert.doesNotMatch(badJson[2], /cookie/, 'Fastify\'s own words, not the plugin refusal')
  await app.close()
})
