// The server's database role (0.10.0, S92, S101): the server connects to Postgres as a role that owns Slandr's database
// and everything in it, but isn't Postgres's superuser (deploy/lib.sh, ensure_db_app_role; CI makes the same role before
// its server starts). As that role, ten sessions at once, and through a plugin's ctx.postgres (the test plugin's
// /database-probe, when it's loaded): COPY … TO PROGRAM, ALTER SYSTEM, CREATE ROLE … SUPERUSER, pg_read_file and an
// untrusted extension are each refused (42501), while the role still owns the database and every object in it.
// The suite reads the role from DATABASE_URL, the server's own in CI and in a lane. On a development database, where
// the server is Postgres's superuser (the repository's docker-compose.yml), it says so and skips, unless CI is set.
import { createRequire } from 'node:module'
import { check, finish, http, envVar, REPO } from './helpers.mjs'

const { Client } = createRequire(`${REPO}/apps/server/package.json`)('pg')
const url = envVar('DATABASE_URL')

// The five, each on a session of its own; what one makes, undone (a superuser's, before 0.10.0)
const TRIES = {
  copyToProgram: ["COPY (select 1) TO PROGRAM 'id'"],
  alterSystem: ["ALTER SYSTEM SET log_statement = 'none'", 'ALTER SYSTEM RESET log_statement'],
  createRole: (n) => ['BEGIN', `CREATE ROLE it_database_role_${process.pid}_${n} SUPERUSER`, 'ROLLBACK'],
  readFile: ["select pg_read_file('/etc/passwd')"],
  fileFdw: ['BEGIN', 'CREATE EXTENSION file_fdw', 'ROLLBACK'],
}
async function attempt(statements) {
  const c = new Client({ connectionString: url })
  await c.connect()
  try {
    for (const sql of statements) await c.query(sql)
    return null
  } catch (err) {
    return err.code ?? 'error'
  } finally { await c.end().catch(() => {}) }
}

const probe = new Client({ connectionString: url })
await probe.connect()
const me = (await probe.query(`select current_user as role, r.rolsuper as superuser, r.rolcreaterole as createrole, r.rolcreatedb as createdb,
    r.rolreplication as replication, r.rolbypassrls as bypassrls, d.datdba = r.oid as owns_database,
    (select count(*)::int from pg_auth_members m where m.member = r.oid) as memberships
  from pg_roles r, pg_database d where r.rolname = current_user and d.datname = current_database()`)).rows[0]

if (me.superuser && !process.env.CI) {
  console.log(`  skipped: DATABASE_URL's role (${me.role}) is Postgres's superuser, as on a development database. CI and every deploy/compose.yml instance run the server as a role of its own; set CI=1 to check this one anyway.`)
  await probe.end()
  await finish()
} else {
  check('the server\'s role is no superuser, and can\'t make roles or databases, replicate or step past row security', {
    superuser: false, createrole: false, createdb: false, replication: false, bypassrls: false, memberships: 0,
  }, { superuser: me.superuser, createrole: me.createrole, createdb: me.createdb, replication: me.replication, bypassrls: me.bypassrls, memberships: me.memberships })
  check('…but it owns the database', true, me.owns_database)
  const notMine = (await probe.query(`select
      (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and c.relowner <> current_user::regrole
          and not exists (select from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')) as relations,
      (select count(*)::int from pg_type t join pg_namespace n on n.oid = t.typnamespace
        where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and t.typowner <> current_user::regrole
          and not exists (select from pg_depend d where d.classid = 'pg_type'::regclass and d.objid = t.oid and d.deptype = 'e')) as types,
      (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.proowner <> current_user::regrole
          and not exists (select from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')) as functions,
      (select count(*)::int from pg_namespace n where n.nspname !~ '^pg_' and n.nspname not in ('information_schema', 'public')
          and n.nspowner <> current_user::regrole) as schemas,
      (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'drizzle') and c.relkind = 'r') as tables`)).rows[0]
  check('…and every table, sequence, view, type, function and schema in it (but an extension\'s own)', { relations: 0, types: 0, functions: 0, schemas: 0 },
    { relations: notMine.relations, types: notMine.types, functions: notMine.functions, schemas: notMine.schemas })
  check('…of the tables Slandr has (a database migrated, not an empty one)', true, notMine.tables > 50)
  await probe.end()

  // Ten sessions at once, each trying all five
  const SESSIONS = 10
  const runs = await Promise.all(Array.from({ length: SESSIONS }, async (_, n) => {
    const out = {}
    await Promise.all(Object.entries(TRIES).map(async ([name, s]) => { out[name] = await attempt(typeof s === 'function' ? s(n) : s) }))
    return out
  }))
  const refusedAll = Object.fromEntries(Object.keys(TRIES).map((k) => [k, '42501']))
  for (const [name] of Object.entries(TRIES)) {
    const codes = runs.map((r) => r[name])
    check(`as the server's role, ${SESSIONS} sessions at once: ${name} refused in every one (42501)`, Array(SESSIONS).fill('42501'), codes)
  }

  // Through a plugin's ctx.postgres (S101): Slandr's own pool, the same role
  const ping = await http(null, 'GET', '/api/plugins/test-plugin/ping')
  if (ping.status !== 200) {
    console.log('  (the test plugin isn\'t loaded: ctx.postgres\'s checks skipped; SLANDR_PLUGINS=<repo>/apps/server/test/plugin/index.mjs runs them)')
  } else {
    const probes = await Promise.all(Array.from({ length: SESSIONS }, () => http(null, 'GET', '/api/plugins/test-plugin/database-probe')))
    check(`through ctx.postgres, ${SESSIONS} at once: answered`, Array(SESSIONS).fill(200), probes.map((p) => p.status))
    const first = probes[0].json ?? {}
    check('…ctx.postgres is the server\'s own role, no superuser', { role: me.role, superuser: false }, { role: first.role, superuser: first.superuser })
    // (in one order: the plugin fills its answer as each try ends)
    const sorted = (o) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    check('…and each of the five refused in every one (42501)', Array(SESSIONS).fill(sorted(refusedAll)), probes.map((p) => sorted(p.json?.results)))
  }
  await finish()
}
