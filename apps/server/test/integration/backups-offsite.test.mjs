// 0.9.18, copies off the machine from the server's side, with this suite standing in for the backup container (the
// container itself, restic, a real bucket and SSH server: backup-service.test.mjs with BACKUP_IMAGE). The Creator's
// alone; where a copy may go judged before the container is asked (https only, no key or path in the address, every
// class of address never sent to, private ones only behind the switch, Slandr's own services never); 503 while the
// service isn't running or can't make copies; Save and test and Stop copying asking for the password again, reading a
// host key and testing not; the bucket's secret sealed to the container's key (opened here with an X25519
// implementation of the suite's own) and in no table in clear, the job's payload without it; the new key coming back
// sealed to the request's own key, shown once, then gone from the job; a failed test answering 422 with the
// container's words and nothing saved; the audit log and the Creators' email; Home's rows (never leave the machine,
// the last copy failed) and the host-key email once per change.
import { createCipheriv, createDecipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, sleep, query, setRank, confirm, notConfirmed, takeOverEmail, restoreEmail, emailOn, waitForMail, inbox, envVar } from './helpers.mjs'

const P = 'it-bkof'
await cleanupLeftovers(P)
const users = []
const until = async (test, ms = 8000) => { for (let t = 0; t < ms; t += 100) { const v = await test(); if (v) return v; await sleep(100) } return null }

const [settingsBefore] = await query(`select * from backup_settings where id = 1`)
const backupsBefore = await query(`select * from instance_backups`)
if ((await query(`select id from instance_jobs where lane = 'backup' and status in ('queued', 'running')`)).length) {
  console.log('  SKIP  a backup job of the instance\'s own is queued or running; try again when it ends')
  await finish()
}
const startedAt = new Date()

// ------------------------------------------------------------ the suite's own sealing (as apps/backup/src/seal.ts)
const INFO = Buffer.from('slandr backup seal v1')
const SPKI = Buffer.from('302a300506032b656e032100', 'hex')
const raw = (k) => k.export({ format: 'der', type: 'spki' }).subarray(SPKI.length)
const pub = (r) => createPublicKey({ key: Buffer.concat([SPKI, r]), format: 'der', type: 'spki' })
const kdf = (shared, from, to) => Buffer.from(hkdfSync('sha256', shared, Buffer.concat([from, to]), INFO, 32))
const aad = (context) => Buffer.concat([INFO, Buffer.from(`\n${context}`)])
function sealTo(recipient, plain, context) {
  const to = Buffer.from(recipient, 'base64'), once = generateKeyPairSync('x25519'), from = raw(once.publicKey)
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', kdf(diffieHellman({ privateKey: once.privateKey, publicKey: pub(to) }), from, to), iv)
  c.setAAD(aad(context))
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `v1.${Buffer.concat([from, iv, c.getAuthTag(), body]).toString('base64url')}`
}
function openWith(privateKey, sealed, context) {
  const all = Buffer.from(sealed.slice(3), 'base64url'), from = all.subarray(0, 32), iv = all.subarray(32, 44), tag = all.subarray(44, 60)
  const d = createDecipheriv('aes-256-gcm', kdf(diffieHellman({ privateKey, publicKey: pub(from) }), from, raw(createPublicKey(privateKey))), iv)
  d.setAAD(aad(context))
  d.setAuthTag(tag)
  return Buffer.concat([d.update(all.subarray(60)), d.final()]).toString('utf8')
}
const container = generateKeyPairSync('x25519')
const containerPublic = raw(container.publicKey).toString('base64')
// The link's key from deploy/.env's secret, as both sides derive it (lib/seal.ts), and what it signs
const LINK = Buffer.from(hkdfSync('sha256', Buffer.from(envVar('BETTER_AUTH_SECRET'), 'utf8'), Buffer.alloc(0), Buffer.from('slandr backup link'), 32))
const hmac = (text) => createHmac('sha256', LINK).update(text).digest('base64url')
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v)
const jobSig = (job) => { const { sig: _s, waiting: _w, ...signed } = job.payload; return hmac(`job v1\n${job.id}\n${job.kind}\n${canonical(signed)}`) }
const SSH = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest slandr-backup'
const signedPublic = (pub, ssh = SSH) => `${pub}.${hmac(`public v1\n${pub}\n${ssh}`)}`

// The container's side of a job: take the next queued one of `kind`, then end it as told
const take = async (kind) => until(async () => (await query(`update instance_jobs set status = 'running', started_at = now(), heartbeat_at = now()
  where id = (select id from instance_jobs where lane = 'backup' and status = 'queued' and kind = $1 order by created_at limit 1) returning *`, [kind]))[0])
const end = (id, status, result, error = null) => query(`update instance_jobs set status = $2, result = $3, error = $4, finished_at = now() where id = $1`, [id, status, result, error])
const fresh = () => query(`update backup_settings set service_seen_at = now(), service_version = '0.9.18', service_public_key = $1, service_ssh_key = $2 where id = 1`, [signedPublic(containerPublic), SSH])

let emailRow = null
try {
  const C = await signUp(P, 'cleo', 'Cleo Creator'), A = await signUp(P, 'ada', 'Ada Admin')
  users.push(C, A)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin')
  await query(`update backup_settings set service_seen_at = null, service_public_key = null, service_ssh_key = null, offsite_kind = null, offsite_label = null, offsite_settings = null,
    offsite_host_key = null, offsite_last_at = null, offsite_last_ok = null, offsite_last_reason = null, offsite_last_error = null where id = 1`)
  const S3 = { kind: 's3', endpoint: 'https://s3.us-west-004.backblazeb2.com', bucket: 'kestrel-backups', prefix: 'slandr', keyId: '004a1f6e2c9b0d70000000003', secret: 'K004-the-secret-key-xyz', keepDays: 30, onMyNetwork: false }
  const put = (u, body) => http(u.cookie, 'PUT', '/api/instance/backups/offsite', body)

  // ------------------------------------------------------------ who, and the service
  check('an Admin can\'t read or set copies off the machine', [403, 403, 403], [(await http(A.cookie, 'GET', '/api/instance/backups')).status, (await put(A, S3)).status,
    (await http(A.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: 'nas.example.com', port: 22, onMyNetwork: false })).status])
  const before = (await http(C.cookie, 'GET', '/api/instance/backups')).json
  check('the page\'s offsite part with no service: not available, not set up', [false, null, null, null], [before.offsite.available, before.offsite.kind, before.offsite.sshPublicKey, before.offsite.last])
  await confirm(C)
  const down = await put(C, S3)
  check('Save and test with the backup service not running: 503, saying so', [503, true], [down.status, /isn’t running/.test(down.json?.message ?? '')])
  await query(`update backup_settings set service_seen_at = now(), service_public_key = null where id = 1`)
  const old = await put(C, S3)
  check('…running, but an older one without restic (no public key): 503, update Slandr', [503, true], [old.status, /no restic/.test(old.json?.message ?? '')])
  // Someone who can write to the database swaps in a key of their own (to have the Creator's secret sealed to it)
  const theirs = raw(generateKeyPairSync('x25519').publicKey).toString('base64')
  for (const [what, published] of [['unsigned', theirs], ['signed with another secret', `${theirs}.${createHmac('sha256', Buffer.alloc(32, 7)).update(`public v1\n${theirs}\n${SSH}`).digest('base64url')}`], ['the real key\'s signature on another key', `${theirs}.${signedPublic(containerPublic).split('.')[1]}`]]) {
    await query(`update backup_settings set service_seen_at = now(), service_public_key = $1, service_ssh_key = $2 where id = 1`, [published, SSH])
    const swapped = await put(C, S3)
    const viewed = (await http(C.cookie, 'GET', '/api/instance/backups')).json.offsite
    check(`a public key in the database that the link didn't sign (${what}): nothing sealed to it (503), the page says copies aren't available, no SSH key shown`, [503, true, false, null, 0],
      [swapped.status, /isn’t signed with this instance’s secret/.test(swapped.json?.message ?? ''), viewed.available, viewed.sshPublicKey, (await query(`select count(*)::int as n from instance_jobs where lane = 'backup' and created_at >= $1`, [startedAt]))[0].n])
  }
  await query(`update backup_settings set service_public_key = $1, service_ssh_key = $2 where id = 1`, [signedPublic(containerPublic), 'ssh-ed25519 AAAAOTHER someone-else'])
  check('…nor when the SSH key beside it was swapped (the signature covers both)', 503, (await put(C, S3)).status)
  await fresh()
  const avail = (await http(C.cookie, 'GET', '/api/instance/backups')).json.offsite
  check('a service that can: available, its SSH key shown for authorized_keys', [true, true], [avail.available, /^ssh-ed25519 /.test(avail.sshPublicKey ?? '')])

  // ------------------------------------------------------------ where a copy may go, judged before the container is asked
  const refusedFor = async (body) => { const r = await put(C, body); return [r.status, r.json?.message ?? ''] }
  for (const [what, endpoint, words] of [
    ['plain http', 'http://s3.example.com', /must start https/],
    ['a key in the address', 'https://key:secret@s3.example.com', /key out/],
    ['a path after the host', 'https://s3.example.com/bucket', /without a path/],
    ['loopback', 'https://127.0.0.1', /this machine itself/],
    ['loopback, IPv6', 'https://[::1]', /this machine itself/],
    ['the metadata address', 'https://169.254.169.254', /metadata service/],
    ['AWS\'s IPv6 metadata address', 'https://[fd00:ec2::254]', /metadata service/],
    ['link-local', 'https://169.254.10.10', /link-local/],
    ['IPv4 mapped loopback', 'https://[::ffff:127.0.0.1]', /this machine itself/],
    ['0.0.0.0', 'https://0.0.0.0', /not an address/],
    ['multicast', 'https://224.0.0.1', /multicast/],
    ['a private address without the switch', 'https://10.0.0.5', /This address is on my own network/],
    ['172.16/12 without the switch', 'https://172.20.1.1', /This address is on my own network/],
    ['192.168/16 without the switch', 'https://192.168.1.20', /This address is on my own network/],
    ['a ULA without the switch', 'https://[fd12::1]', /This address is on my own network/],
    ['Postgres on the Compose network', 'https://postgres', /Slandr’s own services/],
    ['Redis', 'https://redis:6379', /Slandr’s own services/],
    ['the server', 'https://server:3000', /Slandr’s own services/],
    ['localhost', 'https://localhost:9000', /this machine itself/],
    ['host.docker.internal', 'https://host.docker.internal', /never sent to/],
    ['a name with no dot, without the switch', 'https://nas', /This address is on my own network/],
    ['a number some resolvers read as an address (the URL reads it as 127.0.0.1)', 'https://2130706433', /this machine itself/],
  ]) {
    const [status, message] = await refusedFor({ ...S3, endpoint })
    check(`refused before anything runs: ${what} (400, in plain words)`, [400, true], [status, words.test(message)])
  }
  for (const [what, onMyNetwork, endpoint] of [['the metadata address, even with the switch on', true, 'https://169.254.169.254'], ['loopback, even with the switch on', true, 'https://127.0.0.1:9000'], ['Postgres, even with the switch on', true, 'https://postgres']]) {
    check(`…${what}`, 400, (await put(C, { ...S3, endpoint, onMyNetwork })).status)
  }
  const sftpBase = { kind: 'sftp', host: 'nas.home.arpa', port: 22, user: 'slandr', path: '/volume1/slandr-backups', hostKey: `SHA256:${'q'.repeat(43)}`, keepDays: 30, onMyNetwork: false }
  check('a server over SSH: a home name without the switch refused, an SSH user that looks like an option refused, a path starting with a dash refused, a number for a name refused', [400, 400, 400, 400],
    [(await put(C, sftpBase)).status, (await put(C, { ...sftpBase, onMyNetwork: true, user: '-oProxyCommand=sh' })).status, (await put(C, { ...sftpBase, onMyNetwork: true, path: '-x' })).status,
      (await put(C, { ...sftpBase, onMyNetwork: true, host: '2130706433' })).status])
  check('reading a host key: loopback refused, the metadata address refused', [400, 400],
    [(await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: '127.0.0.1', port: 22, onMyNetwork: true })).status,
      (await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: '169.254.169.254', port: 22, onMyNetwork: true })).status])
  check('nothing was queued for any of them', 0, (await query(`select count(*)::int as n from instance_jobs where lane = 'backup' and created_at >= $1`, [startedAt]))[0].n)
  check('a first setup with no secret key: 400', 400, (await put(C, { ...S3, secret: undefined })).status)

  // ------------------------------------------------------------ the password again
  await notConfirmed(C)
  const unconfirmed = await put(C, S3)
  check('Save and test without proving it\'s you: 403 CONFIRM_FIRST, nothing queued', [403, 'CONFIRM_FIRST', 0],
    [unconfirmed.status, unconfirmed.json?.code, (await query(`select count(*)::int as n from instance_jobs where lane = 'backup' and created_at >= $1`, [startedAt]))[0].n])

  // ------------------------------------------------------------ a failed test
  await confirm(C)
  const failing = put(C, S3)
  const job1 = await take('set-offsite')
  check('the container gets the job, with the form but never the secret key in it', [true, false, true, true],
    [!!job1, 'secret' in (job1?.payload?.settings ?? {}), /^v1\./.test(job1?.payload?.sealed ?? ''), /^[A-Za-z0-9+/]{43}=$/.test(job1?.payload?.replyKey ?? '')])
  check('…the secret sealed to the container\'s key for this job, opened with its private half', JSON.stringify({ secret: S3.secret }), openWith(container.privateKey, job1.payload.sealed, job1.id))
  check('…and not for another job (the job\'s id is bound into the seal)', true, (() => { try { openWith(container.privateKey, job1.payload.sealed, '00000000-0000-0000-0000-000000000000'); return false } catch { return true } })())
  const dbNow = Number((await query(`select (extract(epoch from now()) * 1000)::bigint::text as at`))[0].at)
  check('…with an expiry ten minutes on by the database\'s clock, inside what\'s signed', true, Math.abs(job1.payload.expires - dbNow - 600_000) < 10_000)
  check('…the job signed with the link\'s key over its id, kind and payload; a changed payload no longer matches', [true, false],
    [job1.payload.sig === jobSig(job1), job1.payload.sig === jobSig({ ...job1, payload: { ...job1.payload, settings: { ...job1.payload.settings, bucket: 'their-bucket' } } })])
  const marked = await until(async () => (await query(`select payload->>'waiting' as w from instance_jobs where id = $1`, [job1.id]))[0]?.w)
  check('…and marked every half second while the page waits (the container saves only while that\'s fresh)', true, !!marked && Date.now() - new Date(marked).getTime() < 5000)
  check('…and in no table in clear', 0, (await query(`select count(*)::int as n from instance_jobs where payload::text like $1 or coalesce(result::text, '') like $1`, [`%${S3.secret}%`]))[0].n)
  await end(job1.id, 'failed', { reason: 'auth' }, 'The bucket refused the key (AccessDenied). Check the key ID and secret, and that the key may read and write kestrel-backups.')
  const failed = await failing
  check('the container\'s test failed: 422 with its words and the reason, nothing saved', [422, 'auth', true, null],
    [failed.status, failed.json?.reason, /The bucket refused the key \(AccessDenied\)/.test(failed.json?.message ?? ''), (await http(C.cookie, 'GET', '/api/instance/backups')).json.offsite.kind])

  // ------------------------------------------------------------ a test that passed: the key shown once
  emailRow = await takeOverEmail()
  await emailOn('Slandr <no-reply@test.local>')
  const passing = put(C, S3)
  const job2 = await take('set-offsite')
  const KEY = 'slandr-7HQ2-M4XD-9WPA-R3KE-TT6N-Y8VC'
  await query(`update backup_settings set offsite_kind = 's3', offsite_label = 'Backblaze B2 · kestrel-backups/slandr', offsite_keep_days = 30,
    offsite_settings = $1, offsite_tested_at = now() where id = 1`, [{ endpoint: S3.endpoint, bucket: S3.bucket, prefix: S3.prefix, keyId: S3.keyId }])
  await end(job2.id, 'done', { ms: 318, noDelete: false, made: true, newKey: true, label: 'Backblaze B2 · kestrel-backups/slandr', sealedKey: sealTo(job2.payload.replyKey, KEY, job2.id) })
  const passed = await passing
  check('passed: 200, the new key (opened from the container\'s reply, sealed to this request\'s own key), the test, the view', [200, KEY, { ms: 318, noDelete: false }, 's3', 'Backblaze B2 · kestrel-backups/slandr'],
    [passed.status, passed.json?.key, passed.json?.test, passed.json?.view?.offsite.kind, passed.json?.view?.offsite.label])
  const [kept] = await query(`select result from instance_jobs where id = $1`, [job2.id])
  check('…the sealed key gone from the job once shown; what a browser reads of the job never had it', [false, false],
    ['sealedKey' in (kept.result ?? {}), 'sealedKey' in ((await http(C.cookie, 'GET', `/api/instance/jobs/${job2.id}`)).json?.job?.result ?? {})])
  check('…the key in no table, sealed or not', 0, (await query(`select count(*)::int as n from instance_jobs where coalesce(result::text, '') like $1 or payload::text like $1`, [`%${KEY}%`]))[0].n)
  const [entry] = await query(`select details from audit_log where action = 'backup.offsite' and actor_id = $1 order by created_at desc limit 1`, [C.id])
  check('…in the audit log: where, how long, a new key, nothing secret', ['s3', 'Backblaze B2 · kestrel-backups/slandr', 30, true, false],
    [entry?.details?.kind, entry?.details?.label, entry?.details?.keepDays, entry?.details?.newKey, JSON.stringify(entry?.details ?? {}).includes(S3.secret)])
  const mail = await waitForMail(C.email)
  check('…and the Creator is emailed where copies now go', [1, true], [mail.length, /backups are now copied to Backblaze B2/.test(mail[0]?.subject ?? '')])
  const view = passed.json.view.offsite
  check('until the page\'s Done comes back, the key isn\'t known to be kept', false, view.keyConfirmed)
  const ack = await http(C.cookie, 'POST', '/api/instance/backups/offsite/key-kept')
  check('…Done: kept', [200, true], [ack.status, ack.json?.view?.offsite.keyConfirmed])
  // In the audit log (0.10.0 F9, W11-9): that the Creator said so, and where the copies go; never the key
  const [keptRow] = await query(`select details from audit_log where action = 'backup.offsite.key-kept' and actor_id = $1 order by created_at desc limit 1`, [C.id])
  check('…in the audit log: the place, not the key', ['Backblaze B2 · kestrel-backups/slandr', false], [keptRow?.details?.label, JSON.stringify(keptRow?.details ?? {}).includes(KEY)])
  check('the page: the form\'s fields for Change, with the key ID but never the secret', [[S3.endpoint, S3.bucket, 'slandr', S3.keyId], false],
    [[view.settings?.endpoint, view.settings?.bucket, view.settings?.prefix, view.settings?.keyId], JSON.stringify(passed.json.view).includes(S3.secret)])

  // ------------------------------------------------------------ a change that keeps the secret, and the same key
  check('a change to a bucket that was set up may leave the secret out (the container keeps its own for the same address and key)', true,
    (await (async () => { const p = put(C, { ...S3, secret: undefined, keepDays: 60 }); const j = await take('set-offsite'); const has = 'sealed' in (j?.payload ?? {}); await end(j.id, 'done', { ms: 200, noDelete: true, label: 'Backblaze B2 · kestrel-backups/slandr' }); const r = await p; return r.status === 200 && !has && r.json.key === null && r.json.test.noDelete === true })()))

  // ------------------------------------------------------------ reading a host key, and testing
  await notConfirmed(C)
  const scanRefused = await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: 'backups.example.com', port: 2222, onMyNetwork: false })
  check('reading a host key asks for the password again (it connects out to an address the Creator names)', [403, 'CONFIRM_FIRST'], [scanRefused.status, scanRefused.json?.code])
  await confirm(C)
  const scanning = http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: 'backups.example.com', port: 2222, onMyNetwork: false })
  const scanJob = await take('scan-host-key')
  check('…confirmed: the container gets the host and port, signed', [['backups.example.com', 2222, false], true], [[scanJob?.payload.host, scanJob?.payload.port, scanJob?.payload.onMyNetwork], scanJob?.payload.sig === jobSig(scanJob)])
  const HOST_KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyBytesTheContainerSaw0000000000000'
  await end(scanJob.id, 'done', { keys: [{ type: 'ED25519', fingerprint: `SHA256:${'q'.repeat(43)}`, key: HOST_KEY }] })
  check('…and the page gets the key\'s type and fingerprint', [200, 'ED25519'], [(await scanning).status, (await scanning).json?.keys?.[0]?.type])
  // In the audit log (0.10.0 F9, W11-9): the server asked, each key's type and fingerprint, never a key's bytes
  const [scanned] = await query(`select details from audit_log where action = 'backup.offsite.host-key' and actor_id = $1 order by created_at desc limit 1`, [C.id])
  check('…in the audit log: the server and the fingerprint, not the key', ['backups.example.com', 2222, [{ type: 'ED25519', fingerprint: `SHA256:${'q'.repeat(43)}` }], false],
    [scanned?.details?.host, scanned?.details?.port, scanned?.details?.keys, JSON.stringify(scanned?.details ?? {}).includes(HOST_KEY)])
  await notConfirmed(C)
  const testing = http(C.cookie, 'POST', '/api/instance/backups/offsite/test')
  const testJob = await take('test-offsite')
  await end(testJob.id, 'done', { ms: 250, noDelete: false })
  check('Test: no password asked, the container tests, the page hears how it went', [200, { ms: 250, noDelete: false }], [(await testing).status, (await testing).json?.test])

  // ------------------------------------------------------------ Home's rows
  const rows = async () => (await http(C.cookie, 'GET', '/api/instance/health')).json.rows.filter((r) => r.kind === 'backup')
  // A backup last night (else "No backup in 3 days" comes first)
  await query(`delete from instance_backups`)
  await query(`insert into instance_backups (stamp, bytes, database_bytes, uploads_bytes, has_env, complete, version, created_at) values ('2099-01-01T000000Z', 1000, 600, 400, true, true, '0.9.18', now() - interval '6 hours')`)
  await query(`update backup_settings set offsite_last_at = now(), offsite_last_ok = false, offsite_last_reason = 'host-key', offsite_last_error = 'nas’s key isn’t the one you pinned' where id = 1`)
  check('the last copy failed (the server\'s key changed): Home says so to the Creator', [[{ state: 'copy-failed', reason: 'host-key' }], []],
    [(await rows()).map((r) => ({ state: r.state, reason: r.reason })), (await http(A.cookie, 'GET', '/api/instance/health')).json.rows.filter((r) => r.kind === 'backup')])
  check('…and the page\'s last copy says why', [false, 'host-key'], [(await http(C.cookie, 'GET', '/api/instance/backups')).json.offsite.last?.ok, (await http(C.cookie, 'GET', '/api/instance/backups')).json.offsite.last?.reason])

  // The host-key email: once for the change, by one node, not again the next night
  const plantDone = async (reason) => {
    const [row] = await query(`insert into instance_jobs (lane, runner, kind, status, payload, result, started_at, finished_at) values ('backup', 'backup', 'backup-now', 'done', '{"scheduled":true}', $1, now(), now()) returning id`,
      [{ stamp: 'x', offsite: { ok: false, reason, message: 'changed' } }])
    await query(`select pg_notify('instance_job_updated', $1)`, [row.id])
    return row.id
  }
  const first = await plantDone('host-key')
  const told = await until(async () => (await query(`select result ? 'told' as t from instance_jobs where id = $1`, [first]))[0]?.t)
  // (Two before it: the setup, and the change that kept the secret)
  const keyMail = await waitForMail(C.email, 3)
  check('a backup whose copy met a changed host key: every Creator emailed, the job marked told', [true, true], [!!told, keyMail.some((m) => /the server’s key changed/.test(m.subject))])
  await sleep(300)
  const second = await plantDone('host-key')
  await sleep(1500)
  check('…the next one failing the same way emails nobody again', [false, 3], [(await query(`select result ? 'told' as t from instance_jobs where id = $1`, [second]))[0]?.t, (await inbox(C.email)).length])

  // ------------------------------------------------------------ a new key
  await query(`update backup_settings set offsite_last_ok = true, offsite_last_reason = null where id = 1`)
  await notConfirmed(C)
  check('Make a new key without proving it\'s you: 403 CONFIRM_FIRST', 403, (await http(C.cookie, 'POST', '/api/instance/backups/offsite/new-key')).status)
  await confirm(C)
  const renewing = http(C.cookie, 'POST', '/api/instance/backups/offsite/new-key')
  const keyJob = await take('new-offsite-key')
  const KEY2 = 'slandr-NEW0-NEW1-NEW2-NEW3-NEW4-NEW5'
  await end(keyJob.id, 'done', { newKey: true, oldKeyRemoved: false, label: 'Backblaze B2 · kestrel-backups/slandr', sealedKey: sealTo(keyJob.payload.replyKey, KEY2, keyJob.id) })
  const renewed = await renewing
  check('…and says the old key couldn\'t be removed when the service says so', false, renewed.json?.oldKeyRemoved)
  check('…confirmed: the new key shown once, gone from the job, not yet known to be kept; audited; the Creator emailed', [200, KEY2, false, false, 1, true],
    [renewed.status, renewed.json?.key, 'sealedKey' in ((await query(`select result from instance_jobs where id = $1`, [keyJob.id]))[0].result ?? {}), renewed.json?.view?.offsite.keyConfirmed,
      (await query(`select count(*)::int as n from audit_log where action = 'backup.offsite.key' and actor_id = $1`, [C.id]))[0].n, (await waitForMail(C.email, 4)).some((m) => /A new key for .* copies off the machine/.test(m.subject))])
  await http(C.cookie, 'POST', '/api/instance/backups/offsite/key-kept')

  // ------------------------------------------------------------ stopping copies
  await notConfirmed(C)
  const stopRefused = await http(C.cookie, 'DELETE', '/api/instance/backups/offsite')
  check('Stop copying without proving it\'s you: 403 CONFIRM_FIRST', [403, 'CONFIRM_FIRST'], [stopRefused.status, stopRefused.json?.code])
  await confirm(C)
  const stopping = http(C.cookie, 'DELETE', '/api/instance/backups/offsite')
  const offJob = await take('stop-offsite')
  check('…confirmed: the container is asked to turn copies off, signed', true, !!offJob && offJob.payload.sig === jobSig(offJob))
  await query(`update backup_settings set offsite_kind = null, offsite_label = null, offsite_settings = null, offsite_last_at = null, offsite_last_ok = null where id = 1`)
  await end(offJob.id, 'done', { off: true })
  check('…off, in the audit log, and the Creator emailed', [200, null, true, true], [(await stopping).status, (await stopping).json?.view?.offsite.kind,
    (await query(`select count(*)::int as n from audit_log where action = 'backup.offsite.off' and actor_id = $1`, [C.id]))[0].n === 1,
    (await waitForMail(C.email, 5)).some((m) => /no longer copied off the machine/.test(m.subject))])
  await restoreEmail(emailRow)
  emailRow = null
  check('Home: "Backups never leave this machine" beside the rest, to the Creator alone', [true, false],
    [(await rows()).some((r) => r.state === 'local-only'), (await http(A.cookie, 'GET', '/api/instance/health')).json.rows.some((r) => r.kind === 'backup')])
  await query(`update backup_settings set service_seen_at = now() - interval '20 minutes' where id = 1`)
  check('…not while the service is gone (its own row says so)', [false, true], [(await rows()).some((r) => r.state === 'local-only'), (await rows()).some((r) => r.state === 'service')])
} finally {
  if (emailRow) await restoreEmail(emailRow)
  await query(`delete from instance_jobs where lane = 'backup' and created_at >= $1`, [startedAt])
  await query(`delete from audit_log where action like 'backup.%' and actor_id = any($1::text[])`, [users.map((u) => u.id)])
  await query(`delete from instance_backups`)
  for (const b of backupsBefore) {
    const cols = Object.keys(b)
    await query(`insert into instance_backups (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) on conflict do nothing`, cols.map((c) => b[c]))
  }
  if (settingsBefore) {
    const cols = Object.keys(settingsBefore).filter((k) => k !== 'id')
    await query(`update backup_settings set ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 1`, cols.map((c) => settingsBefore[c]))
  }
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
}
await finish()
