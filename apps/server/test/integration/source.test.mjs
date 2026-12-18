// 1.0.0 (0103-legal-code S4): GET /api/instance/source, public, names the version the server runs, its official
// archive, the Admins' own source address and the server's plugins; PATCH /api/instance { sourceUrl } sets the address,
// with Manage access, http or https only, 500 characters at most, audited. Restores the instance's own address when done.
import { readFileSync } from 'node:fs'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, T, REPO } from './helpers.mjs'

const P = 'it-source'
await cleanupLeftovers(P)
const users = []
const [saved] = await query(`select source_url from instance_settings where id = 1`)
const version = JSON.parse(readFileSync(`${REPO}/apps/server/package.json`, 'utf8')).version
// The addresses this tree names (packages/shared/src/brand.ts; the public tree's export sets that line to its own tag)
const ADDRESSES = readFileSync(`${REPO}/packages/shared/src/brand.ts`, 'utf8').match(/^const SOURCE_ADDRESSES = \{ home: '([^']+)', archive: '([^']+)' \}$/m)
const archiveOf = (v) => ADDRESSES[2].split('{version}').join(v)
const read = async () => (await http(null, 'GET', '/api/instance/source')).json.source
let role = null

try {
  await query(`update instance_settings set source_url = null where id = 1`)
  const A = await signUp(P, 'admin', 'Ada Admin'), U = await signUp(P, 'user', 'Uma User', { host: false }), E = await signUp(P, 'editor', 'Eli Editor', { host: false })
  users.push(A, U, E)
  await setRank(A.id, 'admin')
  // Edit the front page alone (the page the field is on) isn't Manage access
  ;[role] = await query(`insert into instance_roles (name, permissions, position) values ($1, 65536, 5) returning id`, [`${P} editors ${T}`])
  await query(`update "user" set instance_role_id = $1 where id = $2`, [role.id, E.id])

  // ------------------------------------------------------------ signed out, nothing set
  const first = await http(null, 'GET', '/api/instance/source')
  check('signed out: 200', 200, first.status)
  check('its fields, exactly', ['official', 'plugins', 'sourceUrl', 'version'], Object.keys(first.json.source).sort())
  check('the version the server runs', version, first.json.source.version)
  check('its official archive', archiveOf(version), first.json.source.official)
  check('no address of its own until an Admin sets one', null, first.json.source.sourceUrl)
  check('plugins: a list', true, Array.isArray(first.json.source.plugins))
  const text = JSON.stringify(first.json.source.plugins)
  check('the plugin list names no path on this machine', false, text.includes(REPO) || text.includes(process.cwd()) || /"\/(home|srv|app|usr|opt)\//.test(text))
  check('not a field of the public info (no new public field)', false, 'sourceUrl' in (await http(null, 'GET', '/api/instance')).json.instance)

  // ------------------------------------------------------------ who may set it
  const good = 'https://git.example.edu/esports/slandr-fork'
  // bit: instance MANAGE_ACCESS refused
  check('signed out: refused', 401, (await http(null, 'PATCH', '/api/instance', { sourceUrl: good })).status)
  check('a User: refused', 403, (await http(U.cookie, 'PATCH', '/api/instance', { sourceUrl: good })).status)
  check('Edit the front page without Manage access: refused', 403, (await http(E.cookie, 'PATCH', '/api/instance', { sourceUrl: good })).status)
  check('…and nothing was saved', null, (await read()).sourceUrl)

  // ------------------------------------------------------------ what it may be
  const bad = {
    'javascript:': 'javascript:alert(1)',
    'javascript: in capitals': 'JavaScript:alert(document.cookie)',
    'data:': 'data:text/html,<script>alert(1)</script>',
    'protocol-relative //evil': '//evil.example/source',
    'a bare path': '/source',
    'ftp:': 'ftp://ftp.example.org/slandr.tar.gz',
    'http: with no slashes': 'http:evil.example',
    'https: with one slash': 'https:/evil.example',
    'https:// with no host': 'https:///path',
    'a space inside': 'https://example.org/a b',
    'a newline inside': 'https://example.org/a\nb',
    'a backslash host': 'https:\\\\evil.example',
    '10,000 characters': `https://example.org/${'a'.repeat(9980)}`,
    '501 characters': `https://example.org/${'a'.repeat(481)}`,
    'a number': 42,
    // (fix round 2, N4: the page would print one host and link another)
    'a percent-encoded dot in the host': 'https://github.com%2Eevil.example/x',
    'a percent-encoded host': 'https://%67ithub.com/owner/repo',
  }
  const refused = []
  for (const [name, sourceUrl] of Object.entries(bad)) {
    const res = await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl })
    if (res.status !== 400) refused.push(`${name}: ${res.status}`)
  }
  check(`the Admin's ${Object.keys(bad).length} bad addresses are all refused (400)`, [], refused)
  check('…and none was saved', null, (await read()).sourceUrl)
  check('500 characters is allowed', 200, (await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: `https://example.org/${'a'.repeat(480)}` })).status)
  // (fix round 3: 236 characters typed, 1,964 as the URL reads it; before, the answer had no message and the page said
  // only "Validation failed")
  const wide = await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: `https://example.org/${'日本語'.repeat(72)}` })
  check('an address over 500 characters as the URL reads it: refused, with a message the page shows', [400, 'Keep it under 500 characters'], [wide.status, wide.json.message])

  const set = await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: `  ${good}  ` })
  check('an Admin sets it (spaces round it trimmed)', [200, good], [set.status, (await read()).sourceUrl])
  check('http is allowed too (a campus intranet)', [200, 'http://git.campus.lan/slandr'],
    [(await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: 'http://git.campus.lan/slandr' })).status, (await read()).sourceUrl])
  await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: good })
  check('signed out reads it', good, (await read()).sourceUrl)
  // kept as the URL reads it (fix round 2, N4): the host /source prints is the one its link goes to
  check('a full-width host is kept as the host its link goes to', [200, 'https://git.example.edu/slandr'],
    [(await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: 'https://ＧＩＴ.example.edu/slandr' })).status, (await read()).sourceUrl])
  await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: good })
  check('the official archive is still named beside it', archiveOf(version), (await read()).official)
  check('in the audit log, by the Admin', true,
    (await query(`select details from audit_log where actor_id = $1 and action = 'instance.settings'`, [A.id])).some((r) => r.details.sourceUrl === good))
  check('null clears it', [200, null], [(await http(A.cookie, 'PATCH', '/api/instance', { sourceUrl: null })).status, (await read()).sourceUrl])
  check('the other settings are unchanged by it (the PATCH takes one field at a time)', 200, (await http(A.cookie, 'PATCH', '/api/instance', {})).status)
} finally {
  await query(`update instance_settings set source_url = $1 where id = 1`, [saved.source_url])
  for (const u of users) await deleteAccount(u)
  if (role) await query(`delete from instance_roles where id = $1`, [role.id])
}
await finish()
