// 0.10.0, K9's G3: who runs this community. The instance's public info says whether the sign-in page, the front page and
// the Guide say so (whoRunsLine, on by default); the Front page's switch turns it off and on (PATCH /api/instance,
// Manage access); a member or someone signed out can't; it's kept in the database (instance_settings.who_runs_line), so
// a restart reads it as it was left, and it's in the audit log.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank } from './helpers.mjs'

const P = 'it-whoruns'
await cleanupLeftovers(P)
const [before] = await query(`select who_runs_line from instance_settings where id = 1`)
const users = []
try {
  const A = await signUp(P, 'ada', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false })
  users.push(A, U)
  await setRank(A.id, 'admin')
  await query(`update instance_settings set who_runs_line = true where id = 1`)
  const pub = async () => (await http(null, 'GET', '/api/instance')).json?.instance?.whoRunsLine
  check('the public info says the line is shown (on by default, for someone signed out too)', true, await pub())
  check('a member can\'t turn it off, nor someone signed out', [403, 401, true], [(await http(U.cookie, 'PATCH', '/api/instance', { whoRunsLine: false })).status,
    (await http(null, 'PATCH', '/api/instance', { whoRunsLine: false })).status, await pub()])
  check('…nor with something that isn\'t a yes or no', [400, true], [(await http(A.cookie, 'PATCH', '/api/instance', { whoRunsLine: 'off' })).status, await pub()])
  const off = await http(A.cookie, 'PATCH', '/api/instance', { whoRunsLine: false })
  check('Manage access turns it off: the answer, the public info and the database say so', [200, false, false, false],
    [off.status, off.json?.instance?.whoRunsLine, await pub(), (await query(`select who_runs_line from instance_settings where id = 1`))[0]?.who_runs_line])
  const [audited] = await query(`select details from audit_log where actor_id = $1 and action = 'instance.settings' order by created_at desc limit 1`, [A.id])
  check('…in the audit log', false, audited?.details?.whoRunsLine)
  const on = await http(A.cookie, 'PATCH', '/api/instance', { whoRunsLine: true })
  check('…and on again', [200, true], [on.status, await pub()])
} finally {
  if (before) await query(`update instance_settings set who_runs_line = $1 where id = 1`, [before.who_runs_line])
  for (const u of users) await deleteAccount(u)
}
await finish()
