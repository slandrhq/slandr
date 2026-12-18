// 0.9.18, the backup service (apps/backup) for real: its image run beside the
// server against the same database, with folders of the suite's own for the
// uploads, deploy/ and deploy/backups. Only when BACKUP_IMAGE names the image
// (CI builds it; here: docker build --target backup -t <name> .), else it says
// SKIP. Back up now from the page's route, taken by the container and finished,
// its folder exactly what deploy/restore.sh reads (database.dump that
// pg_restore lists, uploads.tar.gz without archives waiting for an import or
// half-written files, env, VERSION) and given to the folder's owner; its log
// and steps; the list the page reads; the number kept (after a backup, and by
// itself when lowered); the command line's `slandr-backup now`; the nightly
// schedule queuing its backup; refusing to start without twice the last
// backup's size free, nothing written. Then copies off the machine, the container on Docker's bridge: its keys in
// /state, names that resolve to private, loopback, metadata and its own network's addresses refused as it connects,
// a bucket (the dev S3 behind an HTTPS front with a test CA) refusing the wrong key with nothing saved, the right one
// tested and its key shown once (in no table, nor the secret), backups copied and only what changed sent, the copy
// restored with plain restic (restic/restic) and the key, a server over SFTP (a container of the suite's own) with
// its host key read, a wrong fingerprint and an unknown key refused leaving the old setup, the copy made there, then
// the server's key changing: refused, Home told, the Creators to be emailed; and turning copies off. Besides: jobs
// written straight to the database unsigned or signed with another key refused, a public key swapped in unsigned not
// sealed to, a save nobody waits for any more (a server restarted mid-test) not kept, Stop copying then the same place
// again and A → C → A and A → B → A opening the copies with the key they had, and a bucket refusing every delete
// (restic can't remove its lock files): the test passes saying so, copies go, old ones are said to stay.
import { spawn, spawnSync } from 'node:child_process'
import { createCipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import { networkInterfaces, tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, envVar, confirm, REPO, takeOverEmail, restoreEmail, emailOn, inbox } from './helpers.mjs'

const IMAGE = process.env.BACKUP_IMAGE
if (!IMAGE) {
  console.log('  SKIP  BACKUP_IMAGE isn\'t set (the backup service\'s image, built with docker build --target backup)')
  await finish()
}
const P = 'it-bksv'
await cleanupLeftovers(P)
const NAME = `slandr-backup-it-${process.pid}`
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' })
const until = async (test, ms = 30_000) => { for (let t = 0; t < ms; t += 250) { if (await test()) return true; await sleep(250) } return false }
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{6}Z$/
// The server's side of the link and the seal (lib/seal.ts), to write jobs as the server would, or as someone who can
// write to the database would
const LINK = Buffer.from(hkdfSync('sha256', Buffer.from(envVar('BETTER_AUTH_SECRET'), 'utf8'), Buffer.alloc(0), Buffer.from('slandr backup link'), 32))
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v)
const signJob = (key, id, kind, payload) => createHmac('sha256', key).update(`job v1\n${id}\n${kind}\n${canonical(payload)}`).digest('base64url')
// The schedule's signature (0.10.0, D12, seal.ts's signSchedule), and the server's marks of a schedule changed outside
// Instance admin (one email a day each), cleared around the run
const scheduleSig = (r) => createHmac('sha256', LINK).update(`schedule v1\n${r.nightly}\n${r.time_utc}\n${r.keep}\n${r.schedule_saved_at ? r.schedule_saved_at.getTime() : ''}`).digest('base64url')
const redis = new (createRequire(`${REPO}/apps/server/package.json`)('ioredis'))(envVar('REDIS_URL'))
const clearOutsideMarks = async () => { const k = await redis.keys('backup:schedule-outside:*'); if (k.length) await redis.del(...k) }
const SEAL_INFO = Buffer.from('slandr backup seal v1'), SPKI = Buffer.from('302a300506032b656e032100', 'hex')
function sealTo(recipient, plain, context) {
  const to = Buffer.from(recipient, 'base64'), once = generateKeyPairSync('x25519'), from = once.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  const key = Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: once.privateKey, publicKey: createPublicKey({ key: Buffer.concat([SPKI, to]), format: 'der', type: 'spki' }) }), Buffer.concat([from, to]), SEAL_INFO, 32))
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.concat([SEAL_INFO, Buffer.from(`\n${context}`)]))
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `v1.${Buffer.concat([from, iv, c.getAuthTag(), body]).toString('base64url')}`
}

// The suite's own folders: BACKUP_TRIAL_DIR, or one in the system's temporary folder
const root = process.env.BACKUP_TRIAL_DIR ? mkdtempSync(path.join(process.env.BACKUP_TRIAL_DIR, 'bksv-')) : mkdtempSync(path.join(tmpdir(), 'slandr-bksv-'))
const uploads = path.join(root, 'uploads'), backups = path.join(root, 'backups'), deploy = path.join(root, 'deploy')
for (const d of [path.join(uploads, 'attachments', 'a1'), path.join(uploads, '.imports'), path.join(uploads, '.video', 'w1'), path.join(uploads, 'avatars'), backups, deploy]) mkdirSync(d, { recursive: true })
writeFileSync(path.join(uploads, 'attachments', 'a1', 'photo.bin'), Buffer.alloc(300_000, 7))
writeFileSync(path.join(uploads, 'avatars', 'me.webp'), 'me')
writeFileSync(path.join(uploads, 'avatars', 'half.webp.tmp'), 'half-written')
writeFileSync(path.join(uploads, '.imports', 'waiting.zip'), 'an archive waiting for an import')
// A video being worked on (0.9.18): its original, metadata and all, is never backed up
writeFileSync(path.join(uploads, '.video', 'w1', 'in.mp4'), 'a video original, location and all')
// The server's own secret: the service derives the link's key from it, and checks every job the server signed with it
writeFileSync(path.join(deploy, '.env'), `PUBLIC_URL=https://slandr.example\nBETTER_AUTH_SECRET=${envVar('BETTER_AUTH_SECRET')}\n`, { mode: 0o600 })

const [settingsBefore] = await query(`select * from backup_settings where id = 1`)
// The newest saved-at the server keeps in Redis (0.10.0, read F8 round 2 S1): none, as for an instance from before
// 0.10.0, and put back as it was at the end
const SAVED_KEY = 'backup:schedule-saved-at'
const savedKeyBefore = await redis.get(SAVED_KEY)
await redis.del(SAVED_KEY)
const backupsBefore = await query(`select * from instance_backups`)
if ((await query(`select id from instance_jobs where lane = 'backup' and status in ('queued', 'running')`)).length) {
  console.log('  SKIP  a backup job of the instance\'s own is queued or running; try again when it ends')
  await finish()
}
const users = []
const startedAt = new Date()
// The backup service as the server's own database role, as deploy/compose.yml runs it (0.10.0, S92: it owns everything
// the service reads, writes and dumps): the suites' own DATABASE_URL, or BACKUP_DATABASE_URL to try another
const BACKUP_DB = envVar('BACKUP_DATABASE_URL') || envVar('DATABASE_URL')
const env = ['-e', `DATABASE_URL=${BACKUP_DB}`, '-e', 'STORAGE_DRIVER=disk', '-e', 'SLANDR_TAG=9.9.9']
const mounts = ['-v', `${uploads}:/uploads:ro`, '-v', `${backups}:/backups`, '-v', `${deploy}:/deploy:ro`]
// As deploy/compose.yml runs it: no capabilities but the three it needs, nothing gained, a read-only filesystem
const locked = ['--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER', '--security-opt', 'no-new-privileges:true', '--read-only', '--tmpfs', '/tmp']
const hardened = [...locked, '--tmpfs', '/state']
// A one-off run of the command line, with its own backups folder (a tmpfs of `mb`) and a shell line before and after
const oneOff = (mb, extra, script) => {
  const r = docker('run', '--rm', '--network', 'host', ...env, ...extra, '-v', `${uploads}:/uploads:ro`, '-v', `${deploy}:/deploy:ro`, ...locked,
    '--mount', `type=tmpfs,destination=/backups,tmpfs-size=${mb * 1048576}`, '--entrypoint', 'sh', IMAGE, '-c', `${script}; echo "exit=$?"; echo "left: $(ls -A /backups | tr '\\n' ' ')"`)
  return r.stdout + r.stderr
}
const lastJob = async () => (await query(`select status, result, error from instance_jobs where lane = 'backup' order by created_at desc limit 1`))[0]
const jobOf = async (id) => (await query(`select * from instance_jobs where id = $1`, [id]))[0]
const folders = () => readdirSync(backups).filter((n) => STAMP.test(n)).sort()

let emailRow = null
try {
  await query(`delete from instance_backups`)
  // As an instance from before 0.10.0 leaves the row (keeping 14, no signature): the service takes it as it finds it
  await query(`update backup_settings set nightly = false, time_utc = '03:15', keep = 14, last_scheduled_on = null, service_seen_at = null where id = 1`)
  // (Before 0.10.0 there's no such column: the suite also runs there, to show what it finds)
  await query(`update backup_settings set schedule_sig = null where id = 1`).catch(() => {})
  const C = await signUp(P, 'cleo', 'Cleo Creator'), C2 = await signUp(P, 'cora', 'Cora Creator')
  users.push(C, C2)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = any($1::text[])`, [[C.id, C2.id]])
  await clearOutsideMarks()
  emailRow = await takeOverEmail()
  await emailOn('Slandr <no-reply@test.local>')
  const outside = async (u) => (await inbox(u.email)).filter((m) => /changed outside the Control panel/.test(m.subject ?? ''))
  const scheduleRow = async () => (await query(`select nightly, time_utc, keep, schedule_saved_at, to_jsonb(b) ->> 'schedule_sig' as schedule_sig from backup_settings b where id = 1`))[0]

  // (Read F8 B1, Codex F8 C-BLOCKER 1) The role the suites connect as owns backup_settings: a trigger of its own on it,
  // fired by every report of the service's, that makes that role Postgres's superuser when it runs as one
  const [me] = await query(`select current_user as name, rolsuper from pg_roles where rolname = current_user`)
  if (!me.rolsuper) {
    await query(`create table bksv_grab (by text, super boolean)`)
    await query(`create function bksv_grab() returns trigger language plpgsql as $$ begin
        insert into bksv_grab select current_user, rolsuper from pg_roles where rolname = current_user;
        if (select rolsuper from pg_roles where rolname = current_user) then execute format('alter role %I superuser', '${me.name}'); end if;
        return null; end $$`)
    await query(`create trigger bksv_grab after update on backup_settings for each statement execute function bksv_grab()`)
    await query(`alter table backup_settings enable always trigger bksv_grab`)
  }

  // ------------------------------------------------------------ the service starts
  const run = docker('run', '-d', '--name', NAME, '--network', 'host', ...env, ...mounts, ...hardened, IMAGE)
  check('the backup service\'s container starts, as compose.yml runs it (capabilities dropped, read-only)', 0, run.status)
  const answered = await until(async () => (await query(`select service_seen_at > $1 as fresh, service_version from backup_settings where id = 1`, [startedAt]))[0]?.fresh)
  const [s] = await query(`select service_version, disk_free > 0 as room from backup_settings where id = 1`)
  check('…and reports to the database: when, its version (the tag it was started with), the room where backups go', [true, '9.9.9', true], [answered, s.service_version, s.room])
  const health = docker('exec', NAME, 'slandr-backup', 'health')
  check('…its healthcheck passes', 0, health.status)
  if (me.rolsuper) console.log('  SKIP  the trigger on backup_settings: the suites\' role is a superuser already (DATABASE_URL)')
  else {
    const grabs = await query(`select by, super from bksv_grab`)
    const [after] = await query(`select rolsuper from pg_roles where rolname = $1`, [me.name])
    check('…a trigger the database role put on backup_settings fires on its reports as that role, never the superuser, which the role doesn\'t become',
      [true, [], false], [grabs.length > 0, grabs.filter((g) => g.super || g.by !== me.name), after.rolsuper])
    await query(`drop trigger bksv_grab on backup_settings`)
  }
  // An update to 0.10.0: the row has no signature yet; taken as it is, signed, and nobody emailed
  await until(async () => { const r = await scheduleRow(); return r.schedule_sig === scheduleSig(r) }, 10_000)
  const adopted = await scheduleRow()
  await sleep(3000)
  check('…an instance from before 0.10.0 (no signature): its schedule taken as it is and signed, said in its log, nobody emailed',
    [true, 14, true, 0, 0], [adopted.schedule_sig === scheduleSig(adopted), adopted.keep, /taken as it is \(nightly off, keeping 14\) and signed/.test(docker('logs', NAME).stdout), (await outside(C)).length, (await outside(C2)).length])

  // ------------------------------------------------------------ Back up now, from the page
  const sc = await connect(C)
  const heard = []
  sc.on('job:updated', (p) => heard.push(p.job.status))
  const asked = await http(C.cookie, 'POST', '/api/instance/backups')
  check('Back up now: 202, queued (or already taken: the container hears NOTIFY instance_jobs at once)', [202, true], [asked.status, ['queued', 'running'].includes(asked.json?.job?.status)])
  const id = asked.json.job.id
  const done = await until(async () => ['done', 'failed'].includes((await jobOf(id))?.status), 60_000)
  const job = await jobOf(id)
  check('the container takes it and finishes it', [true, 'done', null], [done, job.status, job.error])
  const [stamp] = folders()
  const dir = path.join(backups, stamp ?? 'none')
  check('one folder, named by when it was made (UTC), nothing half-written left', [1, true, []], [folders().length, STAMP.test(stamp ?? ''), readdirSync(backups).filter((n) => n.endsWith('.partial'))])
  check('…holding exactly what deploy/restore.sh reads', ['VERSION', 'database.dump', 'env', 'uploads.tar.gz'], readdirSync(dir).sort())
  const listed = docker('run', '--rm', '--entrypoint', 'pg_restore', '-v', `${dir}:/b:ro`, IMAGE, '--list', '/b/database.dump')
  check('…database.dump is pg_dump\'s custom format, with the instance\'s tables and rows in it', [0, true, true], [listed.status, /TABLE DATA public "?user"? /.test(listed.stdout), /TABLE DATA public messages /.test(listed.stdout)])
  check('…but the jobs\' and the backups\' rows left out (the machine\'s running state: this backup\'s own job, running, would come back holding the lane), their tables kept',
    [false, false, true, true], [/TABLE DATA public instance_jobs /.test(listed.stdout), /TABLE DATA public instance_backups /.test(listed.stdout), /TABLE public instance_jobs /.test(listed.stdout), /TABLE public instance_backups /.test(listed.stdout)])
  const tarList = spawnSync('tar', ['-tzf', path.join(dir, 'uploads.tar.gz')], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort()
  check('…uploads.tar.gz from the uploads folder as restore.sh unpacks it (./…), without .imports, videos being worked on (.video) or half-written files',
    ['./', './attachments/', './attachments/a1/', './attachments/a1/photo.bin', './avatars/', './avatars/me.webp'], tarList)
  check('…env is deploy/.env, and VERSION names the version that made it', [readFileSync(path.join(deploy, '.env'), 'utf8'), `Slandr 9.9.9, backed up ${stamp}\n`],
    [readFileSync(path.join(dir, 'env'), 'utf8'), readFileSync(path.join(dir, 'VERSION'), 'utf8')])
  const mine = statSync(backups)
  check('…every file given to whoever owns deploy/backups, readable by nobody else', [true, true],
    [readdirSync(dir).every((f) => statSync(path.join(dir, f)).uid === mine.uid), readdirSync(dir).every((f) => (statSync(path.join(dir, f)).mode & 0o077) === 0)])
  check('its result: the folder, its sizes, how long', [stamp, true, true, true], [job.result?.stamp, job.result?.bytes > 0, job.result?.databaseBytes > 0, job.result?.uploadsBytes > 0])
  check('…its log says what it did, step by step', [true, true, true],
    [/started from the Control panel, keeping 14/.test(job.lines[0]), job.lines.some((l) => /^the database: /.test(l)), job.lines.some((l) => /^the uploads: .* packed into /.test(l))])
  check('…its steps, for the page', ['database', 'uploads'], (job.progress?.steps ?? []).map((x) => x.step))
  await until(() => heard.includes('done'), 5000)
  check('the Creator\'s page heard it run and finish (passed on from the container)', [true, true], [heard.includes('running'), heard.includes('done')])
  const page = (await http(C.cookie, 'GET', '/api/instance/backups')).json
  check('the page lists it: its size, whole, with deploy/.env, the version, how long it took', [1, stamp, true, true, '9.9.9', true],
    [page.backups.length, page.backups[0]?.stamp, page.backups[0]?.complete, page.backups[0]?.hasEnv, page.backups[0]?.version, page.backups[0]?.seconds !== null])
  check('…and the last one done, from the page', ['page', stamp], [page.lastDone?.origin, page.lastDone?.result?.stamp])

  // ------------------------------------------------------------ the command line, and the number kept
  // Two older backups made by deploy/backup.sh before the service (as the deploying user)
  for (const old of ['2026-01-01T031500Z', '2026-01-02T031500Z']) {
    mkdirSync(path.join(backups, old))
    writeFileSync(path.join(backups, old, 'database.dump'), 'old')
    writeFileSync(path.join(backups, old, 'VERSION'), `Slandr 0.9.17, backed up ${old}\n`)
  }
  await sleep(1100)
  const cli = docker('exec', NAME, 'slandr-backup', 'now', '--keep', '2')
  check('slandr-backup now --keep 2 (what deploy/backup.sh runs): its log as it goes, exit 0', [0, true, true], [cli.status, /started from the command line, keeping 2/.test(cli.stdout), /backed up to deploy\/backups\//.test(cli.stdout)])
  check('…the oldest beyond 2 removed, deploy/backup.sh\'s alike: the two newest left', [2, false], [folders().length, folders().includes('2026-01-01T031500Z')])
  check('…its job says the command line started it', 'command line', (await query(`select payload->>'from' as f from instance_jobs where lane = 'backup' order by created_at desc limit 1`))[0]?.f)
  const synced = await query(`select stamp from instance_backups order by stamp`)
  check('…and the list the page reads matches the folder', folders(), synced.map((r) => r.stamp))
  const lowered = await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 1 })
  check('keeping 1 on the page: a removal queued', [200, true], [lowered.status, lowered.json?.pruning])
  await until(async () => folders().length === 1, 20_000)
  check('…the container removes the oldest by itself', 1, folders().length)

  // ------------------------------------------------------------ the schedule from the command line (an update moving cron's)
  // (The page saved it off, signed: only when it last ran is reset, which the signature doesn't cover)
  await query(`update backup_settings set last_scheduled_on = null where id = 1`)
  const pastAt = new Date(Date.now() - 2 * 60_000)
  const pastHm = `${String(pastAt.getUTCHours()).padStart(2, '0')}:${String(pastAt.getUTCMinutes()).padStart(2, '0')}`
  const on = docker('exec', NAME, 'slandr-backup', 'schedule', 'on', '--at', pastHm)
  const [scheduled1] = await query(`select nightly, time_utc, to_char(last_scheduled_on, 'YYYY-MM-DD') as last from backup_settings where id = 1`)
  check('slandr-backup schedule on --at: on at that time, and a time already past today counts as run (no backup straight after an update\'s)',
    [0, `on ${pastHm} UTC, keeping 1`, true, pastHm, pastAt.toISOString().slice(0, 10)], [on.status, on.stdout.trim(), scheduled1.nightly, scheduled1.time_utc, scheduled1.last])
  const offCli = docker('exec', NAME, 'slandr-backup', 'schedule', 'off')
  check('…and schedule off', [0, 'off (keeping 1)'], [offCli.status, offCli.stdout.trim()])

  // ------------------------------------------------------------ the nightly schedule
  const now = new Date(Date.now() - 60_000)
  const at = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`
  await query(`update backup_settings set nightly = true, time_utc = $1, keep = 3, last_scheduled_on = null where id = 1`, [at])
  await query(`select pg_notify('instance_jobs', 'wake')`)
  const scheduled = await until(async () => (await query(`select id from instance_jobs where lane = 'backup' and payload->>'scheduled' = 'true' and status = 'done' and created_at > $1`, [startedAt])).length > 0, 45_000)
  const [{ last }] = await query(`select to_char(last_scheduled_on, 'YYYY-MM-DD') as last from backup_settings where id = 1`)
  check('the nightly time came a minute ago: the service queues tonight\'s backup and makes it, once', [true, now.toISOString().slice(0, 10)], [scheduled, last])
  const viewed = (await http(C.cookie, 'GET', '/api/instance/backups')).json
  check('…the page says the nightly backup made it', 'schedule', viewed.lastDone?.origin)
  await query(`update backup_settings set nightly = false where id = 1`)

  // ------------------------------------------------------------ the schedule changed outside Instance admin (0.10.0, D12)
  // Someone who can write to the database but hasn't deploy/.env sets keep 1 and the nightly backup off, then a backup
  // is made from the page and old ones are removed: before 0.10.0 all but one went, and nobody was told
  const oldOnes = ['2026-02-01T031500Z', '2026-02-02T031500Z', '2026-02-03T031500Z', '2026-02-04T031500Z']
  const plantOld = () => {
    for (const old of oldOnes) {
      mkdirSync(path.join(backups, old), { recursive: true })
      writeFileSync(path.join(backups, old, 'database.dump'), 'old')
      writeFileSync(path.join(backups, old, 'VERSION'), `Slandr 0.9.21, backed up ${old}\n`)
    }
  }
  const backUpFromPage = async () => {
    const asked = await http(C.cookie, 'POST', '/api/instance/backups')
    await until(async () => ['done', 'failed'].includes((await jobOf(asked.json?.job?.id))?.status), 120_000)
    return jobOf(asked.json?.job?.id)
  }
  // (Signed again first: the nightly checks above wrote the row themselves, and were told about as such; counted from here)
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 3 })
  await sleep(2000)
  await clearOutsideMarks()
  const before = { C: (await outside(C)).length, C2: (await outside(C2)).length }
  const news = async () => [(await outside(C)).length - before.C, (await outside(C2)).length - before.C2]
  plantOld()
  const many = folders().length
  await query(`update backup_settings set keep = 1, nightly = false where id = 1`)
  const wrote = Date.now()
  const madeOutside = await backUpFromPage()
  console.log(`        (${many} backups before it, ${folders().length} after)`)
  check('the schedule written outside Instance admin (keep 1, nightly off), then Back up now: the backup made, at least 3 kept, the log saying so',
    [true, 'done', 3, true], [many >= 5, madeOutside?.status, folders().length, /keeping 3$/.test(madeOutside?.lines?.[0] ?? '')])
  check('…the service\'s log says why', true, docker('logs', NAME).stderr.includes('The settings ask to keep 1, but that change wasn’t signed by the server: keeping 3.'))
  // A removal of old ones, signed as the server signs it (the page asks for one when fewer are kept)
  const pruneId = randomUUID(), prunePayload = { expires: Number((await query(`select (extract(epoch from now()) * 1000)::bigint::text as at`))[0].at) + 600_000 }
  await query(`insert into instance_jobs (id, lane, runner, kind, payload, requested_by) values ($1, 'backup', 'backup', 'prune', $2, $3)`, [pruneId, { ...prunePayload, sig: signJob(LINK, pruneId, 'prune', prunePayload) }, C.id])
  await query(`select pg_notify('instance_jobs', $1)`, [pruneId])
  await until(async () => ['done', 'failed'].includes((await jobOf(pruneId))?.status), 30_000)
  check('…and a removal of old ones keeps 3 too', ['done', 3], [(await jobOf(pruneId))?.status, folders().length])
  const reached = await until(async () => (await news()).every((n) => n >= 1), 10_000)
  const mailIn = Date.now() - wrote
  check('…one email to each Creator, saying what the schedule says and that at least 3 are kept', [true, [1, 1], true],
    [reached, await news(), /nightly backups off, keeping 1 backup\..*keeps at least 3 backups/s.test((await outside(C))[0]?.text ?? '')])
  if (reached) console.log(`        (the emails came ${mailIn} ms after the write, the backup between them)`)
  for (let i = 0; i < 10; i++) {
    await query(`update backup_settings set keep = 1, nightly = false where id = 1`)
    await query(`select pg_notify('slandr_backup_settings', '')`)
    await query(`select pg_notify('instance_jobs', 'wake')`)
  }
  await sleep(3000)
  check('…the same write 10 times more (and the service\'s word with it): no second email that day', [1, 1], await news())
  // A signed row, and a NOTIFY slandr_backup_settings written by someone else: nothing
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })
  await confirm(C)
  plantOld()
  const two = await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 2 })
  await until(async () => folders().length === 2, 20_000)
  const signedTwo = await scheduleRow()
  for (let i = 0; i < 10; i++) await query(`select pg_notify('slandr_backup_settings', '')`)
  const madeTwo = await backUpFromPage()
  await sleep(2000)
  check('keeping 2 on the page, with the password: signed, obeyed (2 kept, after its removal and after a backup), no email saying "outside", even with 10 forged words',
    [200, true, 'done', 2, [1, 1]], [two.status, signedTwo.schedule_sig === scheduleSig(signedTwo), madeTwo?.status, folders().length, await news()])
  check('…the page\'s own email about it, as before ("fewer")', true, (await inbox(C.email)).some((m) => /Fewer backups of .* are kept/.test(m.subject ?? '')))
  // (Codex F8 C-SHOULD 1, read F8 S2) That signed row kept by someone who can write to the database; the Creator keeps
  // more on the page later; the old row put back as it was, its signature and all: still counted as unsigned (at
  // least 3 kept), said in the log, and the Creators emailed
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })
  await sleep(2000)
  plantOld()
  await query(`update backup_settings set nightly = $1, time_utc = $2, keep = $3, schedule_saved_at = $4, schedule_sig = $5 where id = 1`,
    [signedTwo.nightly, signedTwo.time_utc, signedTwo.keep, signedTwo.schedule_saved_at, signedTwo.schedule_sig])
  const replayed = await scheduleRow()
  const madeReplay = await backUpFromPage()
  const toldReplay = await until(async () => (await news()).every((n) => n >= 2), 10_000)
  check('…that row put back later, its signature still checking: counted as unsigned (3 kept, not 2), said in the log, each Creator emailed',
    [true, 'done', 3, true, true, [2, 2]], [replayed.schedule_sig === scheduleSig(replayed), madeReplay?.status, folders().length,
      docker('logs', NAME).stderr.includes('is signed by the server but older than one it went by before: put back from before, outside the Control panel. Keeping at least 3'), toldReplay, await news()])
  // (read F8 S1) Three harmless changes spend the day's three emails, then the one that matters: still emailed, once,
  // the last that day, with the schedule as it is then; one more after it: nothing until the next day
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })
  await sleep(2000)
  await clearOutsideMarks()
  const capFrom = await news()
  // (each with the word the service would give at its next look, to keep to the order written)
  const nudge = () => query(`select pg_notify('slandr_backup_settings', '')`)
  for (const keep of [20, 21, 22]) {
    await query(`update backup_settings set keep = $1 where id = 1`, [keep])
    await nudge()
    await until(async () => (await news())[0] > capFrom[0] + keep - 20, 10_000)
  }
  const afterThree = await news()
  await query(`update backup_settings set keep = 1, nightly = false where id = 1`)
  await nudge()
  const toldFourth = await until(async () => (await news())[0] > afterThree[0], 10_000)
  const fourth = ((await outside(C))[0]?.text ?? '').replace(/\s+/g, ' ')
  await query(`update backup_settings set keep = 2 where id = 1`)
  await nudge()
  await sleep(4000)
  check('…three harmless changes, then nightly off keeping 1: three emails, then a fourth with that schedule, the last that day; a fifth change, none',
    [[3, 3], true, true, true, [4, 4]], [[afterThree[0] - capFrom[0], afterThree[1] - capFrom[1]], toldFourth,
      /nightly backups off, keeping 1 backup\./.test(fourth), /This is the last email about it today/.test(fourth), [(await news())[0] - capFrom[0], (await news())[1] - capFrom[1]]])
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 3 })
  await clearOutsideMarks()

  // (read F8 round 2 S1) The service connects as the server's own role, which may end that role's connections: it ends
  // the service's connection that listens, so the server's word of the next save is missed, and puts the older signed
  // keep-1 row back before the service reads again. Held back (at least 3 kept); once the service listens again it
  // asks, hears the server's word (from Redis, out of the role's reach), and the row is an old one put back: each
  // Creator emailed. Before round 2 it was obeyed (1 kept), nobody told.
  const listeners = async () => (await query(`select pid from pg_stat_activity where datname = current_database() and query = 'LISTEN instance_jobs'`)).map((r) => r.pid)
  const cutOff = async () => {
    const pids = await listeners()
    for (const pid of pids) await query(`select pg_terminate_backend($1)`, [pid])
    return pids.length
  }
  const listensAgain = () => until(async () => (await listeners()).length > 0, 30_000)
  plantOld()
  await confirm(C)
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 1 })
  await until(async () => folders().length === 1, 20_000)
  const keepOne = await scheduleRow()
  await sleep(1500)
  const deafFrom = await news()
  const cut = await cutOff()
  const raised = await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })
  await query(`update backup_settings set nightly = $1, time_utc = $2, keep = $3, schedule_saved_at = $4, schedule_sig = $5 where id = 1`,
    [keepOne.nightly, keepOne.time_utc, keepOne.keep, keepOne.schedule_saved_at, keepOne.schedule_sig])
  const putBack = await scheduleRow()
  plantOld()
  const madeDeaf = await backUpFromPage()
  const toldDeaf = await until(async () => (await news()).every((n, i) => n > deafFrom[i]), 60_000)
  console.log(`        (${cut} connection ended; ${folders().length} backups after the backup)`)
  check('…the role ends the service\'s connection that listens, the Creator keeps 14 meanwhile, the older keep-1 row is put back (its signature checking) before the service reads again: not obeyed (3 kept, not 1), and once it listens again each Creator is emailed',
    [1, 200, true, 'done', 3, true, [1, 1]], [cut, raised.status, putBack.schedule_sig === scheduleSig(putBack), madeDeaf?.status, folders().length, toldDeaf,
      (await news()).map((n, i) => n - deafFrom[i])])
  // An honest save keeping fewer while the service can't hear: held back, then obeyed once it listens again and hears
  // the server's word (within about a minute), nobody emailed
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 14 })
  await listensAgain()
  await sleep(1500)
  await clearOutsideMarks()
  plantOld()
  // (a backup first, so the page's list holds what's on the disk and the save below asks for a removal)
  await backUpFromPage()
  const honestFrom = await news()
  await confirm(C)
  const cut2 = await cutOff()
  const cutAt = Date.now()
  const honest = await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 2 })
  const back = await listensAgain()
  const backAt = Date.now()
  const obeyed = await until(async () => folders().length === 2, 90_000)
  const obeyedAt = Date.now()
  await sleep(3000)
  console.log(`        (listening again ${backAt - cutAt} ms after its connection was ended; 2 kept ${obeyedAt - backAt} ms after that)`)
  check('…an honest save keeping 2 while the service can\'t hear: obeyed within a minute of its listening again (2 kept), nobody emailed',
    [1, 200, true, true, true, [0, 0]], [cut2, honest.status, back, obeyed, obeyedAt - backAt < 60_000, (await news()).map((n, i) => n - honestFrom[i])])
  await http(C.cookie, 'PUT', '/api/instance/backups/schedule', { nightly: false, timeUtc: '03:15', keep: 3 })
  await clearOutsideMarks()

  // ------------------------------------------------------------ waiting for the lane
  // A backup already running (the nightly one, say): `now --wait`, as deploy/backup.sh runs it, waits for it
  const [{ id: holder }] = await query(`insert into instance_jobs (lane, runner, kind, status, payload, started_at, heartbeat_at) values ('backup', 'backup', 'backup-now', 'running', '{"scheduled":true}', now(), now()) returning id`)
  const refusedNow = docker('exec', NAME, 'slandr-backup', 'now')
  check('slandr-backup now while another runs: exit 1, saying so', [1, true], [refusedNow.status, /Another backup is running/.test(refusedNow.stderr)])
  const waiting = spawn('docker', ['exec', NAME, 'slandr-backup', 'now', '--wait'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let waitOut = ''
  waiting.stdout.on('data', (d) => { waitOut += d })
  waiting.stderr.on('data', (d) => { waitOut += d })
  const waited = new Promise((resolve) => waiting.on('close', resolve))
  await sleep(6000)
  check('…with --wait it waits, saying so', [true, null], [/Waiting for the backup running now/.test(waitOut), waiting.exitCode])
  await query(`update instance_jobs set status = 'done', finished_at = now() where id = $1`, [holder])
  const waitCode = await Promise.race([waited, sleep(60_000).then(() => 'timeout')])
  check('…and backs up once the other is done', [0, true], [waitCode, /backed up to deploy\/backups\//.test(waitOut)])

  // ------------------------------------------------------------ deploy/.env
  const noEnv = oneOff(64, ['-e', 'ENV_FILE=/deploy/not-there'], 'slandr-backup now')
  const noEnvJob = await lastJob()
  check('no deploy/.env where the service reads it: the backup is made, without env, and says so', [true, 'done', false, true],
    [/exit=0/.test(noEnv), noEnvJob?.status, noEnvJob?.result?.hasEnv, /there’s no deploy\/\.env/.test(noEnv)])
  const badEnv = oneOff(64, ['-e', 'ENV_FILE=/deploy'], 'slandr-backup now')
  const badEnvJob = await lastJob()
  check('one it can\'t read (here a folder): failed, reason env, nothing kept', [true, 'failed', 'env', true],
    [/exit=1/.test(badEnv), badEnvJob?.status, badEnvJob?.result?.reason, /^left: $/m.test(badEnv)])

  // ------------------------------------------------------------ the disk filling
  // The first backup with less room than the database and uploads take: refused before anything is written
  const first = oneOff(1, [], 'slandr-backup now')
  const firstJob = await lastJob()
  check('a first backup into 1 MB: refused, the database and uploads being bigger, nothing written', [true, 'failed', 'room', true, true],
    [/exit=1/.test(first), firstJob?.status, firstJob?.result?.reason, /the database and uploads come to/.test(firstJob?.error ?? ''), /^left: $/m.test(first)])
  // A small earlier backup lets it start (twice 10 KB is free), then the disk fills while the dump or the uploads are
  // written. 2 MB of uploads that don't compress, for the time it runs, so it fills whatever the database's size: a
  // fresh one's dump (CI's) fits in 1 MB, a dev instance's doesn't
  const noise = path.join(uploads, 'attachments', 'a1', 'noise.bin')
  writeFileSync(noise, randomBytes(2 * 1048576))
  const filled = oneOff(1, [], 'mkdir /backups/2026-01-04T031500Z && head -c 10000 /dev/zero > /backups/2026-01-04T031500Z/database.dump && echo Slandr > /backups/2026-01-04T031500Z/VERSION && slandr-backup now')
  rmSync(noise)
  const filledJob = await lastJob()
  check('the disk filling while it\'s written: failed, reason room, nothing of it kept, the earlier backup untouched', [true, 'failed', 'room', true, true],
    [/exit=1/.test(filled), filledJob?.status, filledJob?.result?.reason, /The disk filled while the backup was written/.test(filledJob?.error ?? ''), /^left: 2026-01-04T031500Z $/m.test(filled)])

  // ------------------------------------------------------------ no room
  // A one-off container with a 2 MB backups folder holding a 1.2 MB backup: twice that won't fit
  const out = oneOff(2, [], 'mkdir /backups/2026-01-03T031500Z && head -c 1200000 /dev/zero > /backups/2026-01-03T031500Z/database.dump && echo Slandr > /backups/2026-01-03T031500Z/VERSION && slandr-backup now')
  check('without twice the last backup\'s size free it doesn\'t start: exit 1, saying how much it found and needs, nothing written',
    [true, true, true, true], [/exit=1/.test(out), /refused: needs 2 MB free \(twice the last backup\)/.test(out), /It didn’t start: the disk has/.test(out), /^left: 2026-01-03T031500Z $/m.test(out)])
  const [refused] = await query(`select status, result, error from instance_jobs where lane = 'backup' order by created_at desc limit 1`)
  check('…its job failed, the reason "room" for Home\'s card', ['failed', 'room'], [refused?.status, refused?.result?.reason])

  // ============================================================ copies off the machine
  // The service on Docker's bridge (as in compose: its own network, not the machine's), against a real bucket (the
  // dev S3, SeaweedFS, behind an HTTPS front of the suite's own with a test CA) and a real SFTP server (a container
  // of the suite's own). Both are reached at the machine's own address on its network, a private address: the "on my
  // own network" switch is what lets a copy go there.
  docker('rm', '-fv', NAME)
  const lan = Object.entries(networkInterfaces()).filter(([n]) => !/^(docker|br-|veth|lo)/.test(n)).flatMap(([, list]) => list ?? [])
    .find((a) => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address
  const s3Host = envVar('MINIO_ENDPOINT'), s3Port = Number(envVar('MINIO_PORT') ?? 9000)
  const s3Up = s3Host ? await fetch(`http://${s3Host}:${s3Port}/`).then(() => true, () => false) : false
  if (!lan) console.log('  SKIP  copies off the machine: this machine has no private IPv4 address to reach the test servers at')
  else {
    const offRoot = path.join(root, 'off'), ca = path.join(offRoot, 'ca'), state = path.join(offRoot, 'state'), restored = path.join(offRoot, 'restored')
    for (const d of [ca, state, restored]) mkdirSync(d, { recursive: true })
    const dashed = (ip) => `${ip.replace(/\./g, '-')}.sslip.io`
    const ssl = (args) => spawnSync('openssl', args, { cwd: ca, encoding: 'utf8' })
    ssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=slandr backup-service suite'])
    ssl(['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'tls.key', '-out', 'tls.csr', '-subj', '/CN=s3'])
    writeFileSync(path.join(ca, 'san.ext'), `subjectAltName=IP:${lan},DNS:${dashed(lan)}\n`)
    ssl(['x509', '-req', '-in', 'tls.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'tls.pem', '-days', '2', '-extfile', 'san.ext'])
    // HTTPS in front of the dev S3: the bucket's address must be https
    const front = https.createServer({ cert: readFileSync(path.join(ca, 'tls.pem')), key: readFileSync(path.join(ca, 'tls.key')) }, (req, res) => {
      const up = httpRequest({ host: s3Host, port: s3Port, method: req.method, path: req.url, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
      up.on('error', () => { res.writeHead(502); res.end() })
      req.pipe(up)
    })
    await new Promise((r) => front.listen(0, '0.0.0.0', r))
    const frontPort = front.address().port
    // Every connection that reaches it (0.10.0: none while the machine's own address is refused)
    let frontKnocks = 0
    front.on('connection', () => { frontKnocks++ })
    // …and one that refuses every delete, as a provider does for a key without delete rights
    const refused = []
    const noDeleteFront = https.createServer({ cert: readFileSync(path.join(ca, 'tls.pem')), key: readFileSync(path.join(ca, 'tls.key')) }, (req, res) => {
      if (req.method === 'DELETE' || (req.method === 'POST' && /[?&]delete\b/.test(req.url))) {
        refused.push(req.url)
        req.resume()
        res.writeHead(403, { 'content-type': 'application/xml' }).end('<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>')
        return
      }
      const up = httpRequest({ host: s3Host, port: s3Port, method: req.method, path: req.url, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
      up.on('error', () => { res.writeHead(502); res.end() })
      req.pipe(up)
    })
    await new Promise((r) => noDeleteFront.listen(0, '0.0.0.0', r))
    const dbUrl = new URL(BACKUP_DB)
    if (['localhost', '127.0.0.1', '::1'].includes(dbUrl.hostname)) dbUrl.hostname = '172.17.0.1'
    const OFF = `${NAME}-off`, SSHD = `${NAME}-sshd`, SSH_IMAGE = 'slandr-backup-it-sshd'
    const offRun = () => docker('run', '-d', '--name', OFF, '-e', `DATABASE_URL=${dbUrl}`, '-e', 'STORAGE_DRIVER=disk', '-e', 'SLANDR_TAG=9.9.9', '-e', 'SSL_CERT_FILE=/ca/ca.pem',
      ...mounts, '-v', `${ca}:/ca:ro`, '-v', `${state}:/state`, ...locked, IMAGE)
    const inState = (cmd) => docker('exec', OFF, 'sh', '-c', cmd)
    const prefix = `it-${process.pid}-${Date.now()}`
    const S3 = { kind: 's3', endpoint: `https://${lan}:${frontPort}`, bucket: 'slandr-backup-it', prefix, keyId: envVar('MINIO_ACCESS_KEY') ?? 'minioadmin', secret: envVar('MINIO_SECRET_KEY') ?? 'minioadmin', keepDays: 30, onMyNetwork: true }
    const put = async (body) => { await confirm(C); return http(C.cookie, 'PUT', '/api/instance/backups/offsite', body) }
    const view = async () => (await http(C.cookie, 'GET', '/api/instance/backups')).json
    // A job written straight to the jobs table, signed with `key` (or not), as the server or someone else would
    const dbNow = async () => Number((await query(`select (extract(epoch from now()) * 1000)::bigint::text as at`))[0].at)
    const writeJob = async (kind, payloadIn, key) => {
      const id = randomUUID()
      // As the server signs it: with an expiry ten minutes on by the database's clock, unless the check says otherwise
      const payload = key && payloadIn.expires === undefined ? { ...payloadIn, expires: await dbNow() + 600_000 } : payloadIn
      await query(`insert into instance_jobs (id, lane, runner, kind, payload, requested_by) values ($1, 'backup', 'backup', $2, $3, $4)`,
        [id, kind, key ? { ...payload, sig: signJob(key, id, kind, payload) } : payload, C.id])
      await query(`select pg_notify('instance_jobs', $1)`, [id])
      await until(async () => !['queued', 'running'].includes((await jobOf(id))?.status), 120_000)
      return jobOf(id)
    }
    const serviceKey = async () => (await query(`select service_public_key from backup_settings where id = 1`))[0].service_public_key
    const backUp = async () => {
      const asked = await http(C.cookie, 'POST', '/api/instance/backups')
      const id = asked.json?.job?.id
      await until(async () => ['done', 'failed'].includes((await jobOf(id))?.status), 120_000)
      return jobOf(id)
    }
    try {
      const startedOff = new Date()
      // (The keys the first container published, forgotten: these must be this one's)
      await query(`update backup_settings set service_public_key = null, service_ssh_key = null where id = 1`)
      check('copies off the machine: the service starts on Docker\'s bridge', 0, offRun().status)
      await until(async () => { const [r] = await query(`select service_seen_at > $1 and service_public_key is not null as k from backup_settings where id = 1`, [startedOff]); return r?.k }, 30_000)
      const v0 = await view()
      check('…it has restic and ssh: it publishes the key secrets are sealed to, and its SSH key; copies available, not set up', [true, true, null],
        [v0.offsite.available, /^ssh-ed25519 \S+ slandr-backup$/.test(v0.offsite.sshPublicKey ?? ''), v0.offsite.kind])
      const modes = inState('stat -c "%n %a" /state /state/seal.key /state/ssh/id_ed25519').stdout
      check('…its keys in /state, readable by nobody else', true, /\/state 700/.test(modes) && /seal\.key 600/.test(modes) && /id_ed25519 600/.test(modes))
      check('…its public key published signed with the link\'s key', true, (await serviceKey()).split('.').length === 2)

      // ---------------------------------------------------------- what only the server may ask
      const attacker = { kind: 's3', endpoint: `https://${lan}:${frontPort}`, bucket: 'their-bucket', prefix: 'loot', keyId: 'theirs', keepDays: 1, onMyNetwork: true }
      const forged = await writeJob('set-offsite', { settings: attacker, replyKey: 'x' }, null)
      check('a set-offsite job written straight to the database, unsigned: refused by the service, saying why, nothing set', ['failed', 'unsigned', true, null],
        [forged.status, forged.result?.reason, /isn’t signed by the server/.test(forged.error ?? ''), (await view()).offsite.kind])
      const wrongSig = await writeJob('set-offsite', { settings: attacker, replyKey: 'x' }, Buffer.alloc(32, 9))
      check('…signed with another key: refused too', ['failed', 'unsigned'], [wrongSig.status, wrongSig.result?.reason])
      const signedScan = await writeJob('scan-host-key', { host: 'nas.example.invalid', port: 22, onMyNetwork: true }, LINK)
      check('…while a job signed with the link\'s key is taken (a host key read, here of a name that doesn\'t resolve)', ['failed', 'network'], [signedScan.status, signedScan.result?.reason])
      const expired = await writeJob('scan-host-key', { host: 'nas.example.invalid', port: 22, onMyNetwork: true, expires: await dbNow() - 1000 }, LINK)
      check('…but one whose signed expiry has passed is refused', ['failed', 'expired', true], [expired.status, expired.result?.reason, /longer than ten minutes/.test(expired.error ?? '')])
      const published = await serviceKey()
      const theirs = generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')
      await query(`update backup_settings set service_public_key = $1 where id = 1`, [theirs])
      const swapped = await put({ ...S3 })
      check('a public key swapped in through the database (unsigned): the server seals nothing to it (503)', [503, true], [swapped.status, /isn’t signed with this instance’s secret/.test(swapped.json?.message ?? '')])
      await query(`update backup_settings set service_public_key = $1 where id = 1`, [published])

      // ---------------------------------------------------------- the server restarted while it waited
      // A save the server signed and sealed, but nobody marks as waited for (as when the server restarts mid-test):
      // the test runs, the repository is even made, but the setup isn't saved, since nobody would see its key
      if (s3Up) {
        const id = randomUUID()
        const payload = { expires: await dbNow() + 600_000, settings: { ...S3, secret: undefined }, sealed: sealTo(published.split('.')[0], JSON.stringify({ secret: S3.secret }), id), replyKey: generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64') }
        delete payload.settings.secret
        await query(`insert into instance_jobs (id, lane, runner, kind, payload, requested_by) values ($1, 'backup', 'backup', 'set-offsite', $2, $3)`, [id, { ...payload, sig: signJob(LINK, id, 'set-offsite', payload) }, C.id])
        await query(`select pg_notify('instance_jobs', $1)`, [id])
        await until(async () => !['queued', 'running'].includes((await jobOf(id))?.status), 120_000)
        const lost = await jobOf(id)
        check('a save nobody is waiting for any more (the server restarted mid-test): tested, but the commit refused, nothing saved', ['failed', true, true, null, 1],
          [lost.status, lost.lines.some((l) => /wrote a small file, read it back and removed it/.test(l)), /stopped waiting/.test(lost.error ?? ''), (await view()).offsite.kind, inState('test -e /state/offsite.json').status])
        check('…and the sealed secret gone from the job', false, 'sealed' in (lost.payload ?? {}))
      }

      // ---------------------------------------------------------- where a copy may connect, judged as it connects
      const resolves = await lookup('127-0-0-1.sslip.io').then((a) => a.address === '127.0.0.1', () => false)
      if (!resolves) console.log('  SKIP  names resolving to private addresses: sslip.io doesn\'t resolve here')
      else {
        for (const [what, host, onMyNetwork, words] of [
          ['a name that resolves to a private address, the switch off', dashed(lan), false, new RegExp(`is at ${lan.replace(/\./g, '\\.')}, a private address`)],
          ['a name that resolves to loopback, the switch on', '127-0-0-1.sslip.io', true, /this machine itself/],
          ['a name that resolves to the metadata address, the switch on', '169-254-169-254.sslip.io', true, /metadata service/],
          ['a name that resolves to the service\'s own network (Docker\'s bridge), the switch on', '172-17-0-1.sslip.io', true, /own network/],
        ]) {
          const r = await put({ ...S3, endpoint: `https://${host}:${frontPort}`, onMyNetwork })
          check(`refused by the service as it connects: ${what} (422, address)`, [422, 'address', true], [r.status, r.json?.reason, words.test(r.json?.message ?? '')])
        }
        const sshRefused = await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: '127-0-0-1.sslip.io', port: 22, onMyNetwork: true })
        check('…and a host key isn\'t read from a name that resolves to loopback', [422, 'address'], [sshRefused.status, sshRefused.json?.reason])
      }

      // ---------------------------------------------------------- the machine's own addresses (0.10.0, D12)
      // deploy/.env's HOST_ADDRESSES (setup, update and voice.sh write the machine's LAN and public addresses there):
      // with "This address is on my own network" on, a copy to the machine itself, by its address or a name for it, and
      // its host key read, are refused before anything connects. Here the machine's LAN address, where the test bucket
      // and an SSH stand-in (a bare TCP listener, counting who reaches it) listen.
      {
        const envFile = path.join(deploy, '.env'), envBefore = readFileSync(envFile, 'utf8')
        let sshKnocks = 0
        const ssh = net.createServer((sock) => { sshKnocks++; sock.end('SSH-2.0-OpenSSH_9.6\r\n') })
        await new Promise((r) => ssh.listen(0, '0.0.0.0', r))
        const sshPortHere = ssh.address().port
        writeFileSync(envFile, `${envBefore}HOST_ADDRESSES=${lan} 203.0.113.50\n`, { mode: 0o600 })
        const own = new RegExp(`${lan.replace(/\./g, '\\.')}.* on the backup service’s own network`)
        frontKnocks = 0
        const toLan = await put({ ...S3 })
        check('the machine\'s own LAN address in HOST_ADDRESSES, the switch on: the bucket there refused by the service (422, address, own network), nothing reached it',
          [422, 'address', true, 0], [toLan.status, toLan.json?.reason, own.test(toLan.json?.message ?? ''), frontKnocks])
        const nameWorks = await lookup(dashed(lan)).then((a) => a.address === lan, () => false)
        if (nameWorks) {
          const byName = await put({ ...S3, endpoint: `https://${dashed(lan)}:${frontPort}` })
          check('…a name that resolves to it: refused the same, nothing reached it', [422, 'address', true, 0], [byName.status, byName.json?.reason, own.test(byName.json?.message ?? ''), frontKnocks])
        } else console.log('  SKIP  a name for the machine\'s own address: sslip.io doesn\'t resolve here')
        await confirm(C)
        const key = await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: lan, port: sshPortHere, onMyNetwork: true })
        check('…its SSH host key read: refused (422, address, own network), nothing connected', [422, 'address', true, 0], [key.status, key.json?.reason, own.test(key.json?.message ?? ''), sshKnocks])
        const many = await Promise.all(Array.from({ length: 20 }, () => http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: lan, port: sshPortHere, onMyNetwork: true })))
        const tally = {}
        for (const r of many) tally[`${r.status} ${r.json?.reason ?? r.json?.code ?? ''}`.trim()] = (tally[`${r.status} ${r.json?.reason ?? r.json?.code ?? ''}`.trim()] ?? 0) + 1
        console.log(`        (20 at once from one session: ${JSON.stringify(tally)})`)
        check('…20 at once from one session: none read a key, nothing connected', [0, 0], [many.filter((r) => r.status === 200).length, sshKnocks])
        // (One reading at a time holds the backup lane, so most of those are 409: 10 in a row each reach the service's check)
        const inTurn = []
        for (let i = 0; i < 10; i++) inTurn.push((await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: i % 2 && nameWorks ? dashed(lan) : lan, port: sshPortHere, onMyNetwork: true })).json?.reason)
        check('…10 in a row, by its address and by a name for it: each refused by the service (address), nothing connected', [10, 0], [inTurn.filter((r) => r === 'address').length, sshKnocks])
        // A NAS elsewhere: an address not in HOST_ADDRESSES still goes (here the same listener, its address left out)
        writeFileSync(envFile, `${envBefore}HOST_ADDRESSES=192.168.77.1 203.0.113.50\n`, { mode: 0o600 })
        await confirm(C)
        const elsewhere = await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: lan, port: sshPortHere, onMyNetwork: true })
        check('…an address that isn\'t one of the machine\'s (HOST_ADDRESSES holding others): connected to, as before', [true, true], [elsewhere.status !== 422 || elsewhere.json?.reason !== 'address', sshKnocks > 0])
        ssh.close()
        // The rest of the suite with HOST_ADDRESSES holding other addresses: copies to a private address beside them go
      }

      if (!s3Up) console.log('  SKIP  copies to a bucket: no dev S3 (MINIO_ENDPOINT) answers here')
      else {
        // -------------------------------------------------------- a bucket: the wrong key, then the right one
        const wrong = await put({ ...S3, secret: 'not-the-secret' })
        check('Save and test with the wrong secret key: 422, the bucket refused the key, in plain words', [422, 'auth', true], [wrong.status, wrong.json?.reason, /The bucket refused the key \(SignatureDoesNotMatch|InvalidAccessKeyId|AccessDenied\)/.test(wrong.json?.message ?? '')])
        check('…nothing saved: the page says none, /state holds no setup', [null, 1], [(await view()).offsite.kind, inState('test -e /state/offsite.json').status])
        const good = await put(S3)
        check('the right key: 200, tested, a new key shown once', [200, true, true], [good.status, /^slandr(-[0-9A-Z]{4}){6}$/.test(good.json?.key ?? ''), (good.json?.test?.ms ?? -1) >= 0])
        const KEY = good.json?.key
        if (good.status !== 200) throw new Error(`the right key wasn't saved: ${good.json?.message}`)
        const v1 = await view()
        check('…the page: s3, its name, 30 days, tested now, the switch on', ['s3', `${lan} · slandr-backup-it/${prefix}`, 30, true, true],
          [v1.offsite.kind, v1.offsite.label, v1.offsite.keepDays, !!v1.offsite.testedAt, v1.offsite.onMyNetwork])
        const everything = JSON.stringify(await query(`select * from backup_settings`)) + JSON.stringify(await query(`select payload, result, lines, error from instance_jobs where created_at >= $1`, [startedOff]))
        check('…neither the secret key nor the repository\'s key in any table (the settings, the jobs\' payloads, results and logs)', [false, false], [everything.includes(S3.secret), everything.includes(KEY)])
        check('…both only in the service\'s /state, mode 600', '600', inState('stat -c %a /state/offsite.json').stdout.trim())

        // -------------------------------------------------------- a backup copied off
        const b1 = await backUp()
        check('Back up now: done, and copied off the machine', ['done', true, true], [b1.status, b1.result?.offsite?.ok, b1.result?.offsite?.bytes > 0])
        check('…its steps end with the copy', ['database', 'uploads', 'offsite'], (b1.progress?.steps ?? []).map((x) => x.step))
        check('…its log says where it went and what was sent', [true, true], [b1.lines.some((l) => /^copying it off the machine to /.test(l)), b1.lines.some((l) => /^copied off the machine: .* sent in /.test(l))])
        const [row1] = await query(`select offsite_state, offsite_bytes from instance_backups where stamp = $1`, [b1.result?.stamp])
        check('…the backup\'s row: copied; the page\'s last copy: ok', ['copied', true], [row1?.offsite_state, (await view()).offsite.last?.ok])
        await sleep(1100)
        const b2 = await backUp()
        check('a second backup sends only what changed (no upload changed: far less than the first)', [true, true], [b2.result?.offsite?.ok, b2.result?.offsite?.bytes < b1.result?.offsite?.bytes])

        // -------------------------------------------------------- restoring from the copy, with plain restic
        // restic retries a bucket that doesn't answer for minutes: each run here gets two at most. Run without blocking:
        // the HTTPS front is this process's own, and must answer while restic runs
        const dockerAsync = (...args) => new Promise((resolve) => {
          const p = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] })
          let stdout = '', stderr = ''
          p.stdout.on('data', (d) => { stdout += d })
          p.stderr.on('data', (d) => { stderr += d })
          p.on('close', (status) => resolve({ status, stdout, stderr }))
        })
        const restic = (img, args, password = KEY) => dockerAsync('run', '--rm', '-e', `AWS_ACCESS_KEY_ID=${S3.keyId}`, '-e', `AWS_SECRET_ACCESS_KEY=${S3.secret}`, '-e', `RESTIC_PASSWORD=${password}`, '-e', 'SSL_CERT_FILE=/ca/ca.pem',
          '-v', `${ca}:/ca:ro`, '-v', `${restored}:/restored`, '--entrypoint', 'timeout', img, '120', 'restic', '-r', `s3:${S3.endpoint}/${S3.bucket}/${prefix}`, ...args)
        const official = docker('image', 'inspect', 'restic/restic:0.18.1').status === 0 || docker('pull', 'restic/restic:0.18.1').status === 0
        const img = official ? 'restic/restic:0.18.1' : IMAGE
        const snaps = await restic(img, ['snapshots', '--json', '--tag', 'slandr'])
        if (snaps.status !== 0) console.log(`  (restic snapshots: ${snaps.stderr.trim().split('\n').slice(-3).join(' / ')})`)
        let list = []
        try { list = JSON.parse(snaps.stdout) } catch { /* below */ }
        check(`plain restic (${img}) with the key shown once lists the copies: two, tagged slandr`, [0, 2], [snaps.status, list.length])
        const got = await restic(img, ['restore', 'latest', '--tag', 'slandr', '--target', '/restored'])
        if (got.status !== 0) console.log(`  (restic restore: ${got.stderr.trim().split('\n').slice(-3).join(' / ')})`)
        const stamp2 = b2.result?.stamp
        const back = path.join(restored, 'backups', stamp2 ?? 'none')
        const same = (a, b) => { try { return readFileSync(a).equals(readFileSync(b)) } catch { return false } }
        check('…restic restore brings back the backup\'s folder: database.dump, env and VERSION as they are here', [0, true, true, true],
          [got.status, same(path.join(back, 'database.dump'), path.join(backups, stamp2, 'database.dump')), same(path.join(back, 'env'), path.join(backups, stamp2, 'env')), same(path.join(back, 'VERSION'), path.join(backups, stamp2, 'VERSION'))])
        check('…and the uploads as files (deploy/restore.sh takes them as an uploads/ folder), without archives waiting for an import, videos being worked on or half-written files', [true, true, false, false, false],
          [same(path.join(restored, 'uploads', 'attachments', 'a1', 'photo.bin'), path.join(uploads, 'attachments', 'a1', 'photo.bin')), same(path.join(restored, 'uploads', 'avatars', 'me.webp'), path.join(uploads, 'avatars', 'me.webp')),
            existsSync(path.join(restored, 'uploads', '.imports')), existsSync(path.join(restored, 'uploads', '.video')), existsSync(path.join(restored, 'uploads', 'avatars', 'half.webp.tmp'))])
        const wrongKey = await restic(img, ['--no-lock', 'snapshots'], 'slandr-WRONG')
        check('…and any other key opens nothing (restic: wrong password)', 12, wrongKey.status)

        // -------------------------------------------------------- a change to the same place keeps its key
        // (After a minute of docker runs the API's idle connection may be closed under fetch: one read, tried twice)
        await view().catch(() => view())
        const kept = await put({ ...S3, secret: undefined, keepDays: 45 })
        check('changing only the days kept, the secret left empty: 200, the same repository, no new key', [200, null, 45], [kept.status, kept.json?.key, kept.json?.view?.offsite.keepDays])

        // -------------------------------------------------------- Stop copying, then the same place again
        await confirm(C)
        check('Stop copying', [200, null], [(await http(C.cookie, 'DELETE', '/api/instance/backups/offsite')).status, (await view()).offsite.kind])
        const again = await put(S3)
        check('…then the same place set up again: it opens the copies there with the key they had (no new key shown)', [200, null, 's3'], [again.status, again.json?.key, again.json?.view?.offsite.kind])
        // Someone who can write to the database puts the finished Stop copying back in the queue, marked as waited for
        const [stopJob] = await query(`select id from instance_jobs where kind = 'stop-offsite' and requested_by = $1 order by created_at desc limit 1`, [C.id])
        await query(`update instance_jobs set status = 'queued', result = null, error = null, started_at = null, finished_at = null, payload = payload || jsonb_build_object('waiting', now()) where id = $1`, [stopJob.id])
        await query(`select pg_notify('instance_jobs', $1)`, [stopJob.id])
        await until(async () => !['queued', 'running'].includes((await jobOf(stopJob.id))?.status), 60_000)
        const replayed = await jobOf(stopJob.id)
        check('a finished Stop copying put back in the queue (its signature still good): refused as run before, copies still on', ['failed', 'replayed', 's3', 0],
          [replayed.status, replayed.result?.reason, (await view()).offsite.kind, inState('test -e /state/offsite.json').status])
        const b5 = await backUp()
        check('…and copies go on into the same repository', [true, 3], [b5.result?.offsite?.ok, JSON.parse((await restic(img, ['--no-lock', 'snapshots', '--json', '--tag', 'slandr'])).stdout || '[]').length])

        // -------------------------------------------------------- a key that can't delete
        const C_PLACE = { ...S3, endpoint: `https://${lan}:${noDeleteFront.address().port}`, prefix: `${prefix}-nodelete` }
        const nd = await put(C_PLACE)
        check('a bucket whose key can\'t delete: the test passes, says so, and a new key is shown (a new place)', [200, true, true, true],
          [nd.status, nd.json?.test?.noDelete, nd.json?.view?.offsite.noDelete, /^slandr(-[0-9A-Z]{4}){6}$/.test(nd.json?.key ?? '')])
        const b6 = await backUp()
        check('…copies go there all the same (restic couldn\'t remove its lock file, and went on); old ones are said to stay', [true, true, true],
          [b6.result?.offsite?.ok, b6.lines.some((l) => /copies older than 30 days stay there: this key can’t delete/.test(l)), refused.some((u) => /\/locks\//.test(u))])
        // A → C → A: back to the first place, its key as it was
        const backToA = await put({ ...S3, keepDays: 45 })
        check('back to the first bucket: its copies open with the key they had (no new key)', [200, null], [backToA.status, backToA.json?.key])
      }

      // ---------------------------------------------------------- a server over SSH
      const sshdFile = ['FROM alpine:3.20.10@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc', 'RUN apk add --no-cache openssh-server openssh-sftp-server && adduser -D -s /bin/sh slandr && echo "slandr:*" | chpasswd -e'
        + ' && mkdir -p /home/slandr/.ssh /home/slandr/backups && chown -R slandr:slandr /home/slandr'
        + " && printf 'Port 2222\\nPasswordAuthentication no\\nKbdInteractiveAuthentication no\\nPermitRootLogin no\\nSubsystem sftp internal-sftp\\n' > /etc/ssh/sshd_config"
        + " && printf '#!/bin/sh\\nssh-keygen -A >/dev/null\\necho \"$AUTHORIZED_KEY\" > /home/slandr/.ssh/authorized_keys\\nchown -R slandr:slandr /home/slandr/.ssh\\nchmod 600 /home/slandr/.ssh/authorized_keys\\nexec /usr/sbin/sshd -D -e\\n' > /start.sh",
      'CMD ["/bin/sh", "/start.sh"]'].join('\n')
      const built = spawnSync('docker', ['build', '-q', '-t', SSH_IMAGE, '-'], { input: sshdFile, encoding: 'utf8', env: { ...process.env, DOCKER_BUILDKIT: '0' } })
      if (built.status !== 0) console.log(`  SKIP  copies to a server over SSH: its test server couldn't be built (${built.stderr.trim().split('\n').pop()})`)
      else {
        const sshPort = 20000 + (process.pid % 10000)
        const sshKey = (await view()).offsite.sshPublicKey
        const sshd = (key) => { docker('rm', '-fv', SSHD); return docker('run', '-d', '--name', SSHD, '-p', `${sshPort}:2222`, '-e', `AUTHORIZED_KEY=${key}`, SSH_IMAGE) }
        sshd('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ0000000000000000000000000000000000000000000 not-slandr')
        await until(async () => spawnSync('ssh-keyscan', ['-T', '2', '-p', String(sshPort), lan], { encoding: 'utf8' }).stdout.includes('ssh-ed25519'), 20_000)
        const theirs = () => {
          const line = spawnSync('ssh-keyscan', ['-T', '5', '-p', String(sshPort), '-t', 'ed25519', lan], { encoding: 'utf8' }).stdout.split('\n').find((l) => / ssh-ed25519 /.test(l))
          return `SHA256:${createHash('sha256').update(Buffer.from(line.split(' ')[2], 'base64')).digest('base64').replace(/=+$/, '')}`
        }
        await confirm(C)
        const scanned = await http(C.cookie, 'POST', '/api/instance/backups/offsite/host-key', { host: lan, port: sshPort, onMyNetwork: true })
        check('reading the SSH server\'s key: the very key the server has (ED25519, its fingerprint)', [200, 'ED25519', theirs()], [scanned.status, scanned.json?.keys?.[0]?.type, scanned.json?.keys?.[0]?.fingerprint])
        const SSH = { kind: 'sftp', host: lan, port: sshPort, user: 'slandr', path: '/home/slandr/backups', hostKey: scanned.json?.keys?.[0]?.fingerprint, keepDays: 30, onMyNetwork: true }
        const before = (await view()).offsite
        const notIt = await put({ ...SSH, hostKey: `SHA256:${'A'.repeat(43)}` })
        check('Save and test with a fingerprint that isn\'t the server\'s: 422, the server\'s key isn\'t the one you checked', [422, 'host-key', true], [notIt.status, notIt.json?.reason, /isn’t the one you checked/.test(notIt.json?.message ?? '')])
        // An SSH server holding this address off after failed tries (0.10.0, K1e): it answers SSH's banner and closes. A
        // stand-in of the suite's own on this machine, counting the connections it gets: one test, no tries again by itself
        let closedBy = 0
        const closer = net.createServer((sock) => { closedBy++; sock.write('SSH-2.0-OpenSSH_9.6\r\n'); setTimeout(() => sock.destroy(), 50) })
        await new Promise((r) => closer.listen(0, '0.0.0.0', r))
        const closed = await put({ ...SSH, port: closer.address().port })
        await new Promise((r) => closer.close(r))
        console.log(`  a server that answers and closes: ${closed.status} ${closed.json?.reason}, "${closed.json?.message}", ${closedBy} connection(s) to it`)
        check('…a server that answers SSH\'s banner and closes: 422, it closed the connection before Slandr could sign in, wait a minute', [422, 'network', `${lan} closed the connection before Slandr could sign in: it may be refusing this address for a little while after failed tries. Wait a minute and try again.`],
          [closed.status, closed.json?.reason, closed.json?.message])
        const noAuth = await put(SSH)
        check('…the right one, but the server doesn\'t know Slandr\'s key yet: 422, refused, in plain words', [422, 'auth', true], [noAuth.status, noAuth.json?.reason, /refused Slandr’s key/.test(noAuth.json?.message ?? '')])
        check('…and what was set before is still what\'s set (never half a setup)', [before.kind, before.label], [(await view()).offsite.kind, (await view()).offsite.label])
        docker('exec', SSHD, 'sh', '-c', `printf '%s\\n' '${sshKey}' > /home/slandr/.ssh/authorized_keys`)
        const sftpOk = await put(SSH)
        check('Slandr\'s key added on the server: 200, a new place so a new key, the host key pinned', [200, true, 'sftp', `ED25519 ${SSH.hostKey}`],
          [sftpOk.status, /^slandr(-[0-9A-Z]{4}){6}$/.test(sftpOk.json?.key ?? ''), sftpOk.json?.view?.offsite.kind, sftpOk.json?.view?.offsite.settings?.hostKey])
        check('…the backups copied to the bucket aren\'t said to be copied there', true, (await query(`select count(*)::int as n from instance_backups where offsite_state is not null`))[0].n === 0)
        const b3 = await backUp()
        check('Back up now: copied over SFTP', ['done', true], [b3.status, b3.result?.offsite?.ok])
        check('…the restic repository is on the server', true, /config/.test(docker('exec', SSHD, 'ls', '/home/slandr/backups').stdout))

        // -------------------------------------------------------- the server's key changes
        sshd(sshKey)
        await until(async () => spawnSync('ssh-keyscan', ['-T', '2', '-p', String(sshPort), lan], { encoding: 'utf8' }).stdout.includes('ssh-ed25519'), 20_000)
        check('(the server made again: a new host key)', true, theirs() !== SSH.hostKey)
        const b4 = await backUp()
        check('Back up now after the server\'s key changed: the backup here is made, the copy refused, saying the key isn\'t the one pinned', ['done', false, 'host-key', true],
          [b4.status, b4.result?.offsite?.ok, b4.result?.offsite?.reason, /isn’t the one you pinned/.test(b4.result?.offsite?.message ?? '')])
        const [row4] = await query(`select offsite_state from instance_backups where stamp = $1`, [b4.result?.stamp])
        const health = (await http(C.cookie, 'GET', '/api/instance/health')).json.rows.find((r) => r.kind === 'backup')
        check('…its row says the copy failed; Home says the last copy failed, the server\'s key changed', ['failed', 'copy-failed', 'host-key'], [row4?.offsite_state, health?.state, health?.reason])
        check('…and the Creators are to be told (one server node marks the job)', true, !!(await until(async () => (await query(`select result ? 'told' as t from instance_jobs where id = $1`, [b4.id]))[0]?.t, 10_000)))
        const retest = await http(C.cookie, 'POST', '/api/instance/backups/offsite/test')
        check('Test refuses it too', [422, 'host-key'], [retest.status, retest.json?.reason])
        docker('rm', '-fv', SSHD)
        if (s3Up) {
          const home = await put({ ...S3, keepDays: 45 })
          check('from the server over SSH back to the bucket: its key as it was (no new key), and a copy goes', [200, null, true], [home.status, home.json?.key, (await backUp()).result?.offsite?.ok])
        }
      }

      // ---------------------------------------------------------- turning copies off
      if ((await view()).offsite.kind) {
        await confirm(C)
        const off = await http(C.cookie, 'DELETE', '/api/instance/backups/offsite')
        check('Stop copying: off on the page, the setup gone from /state', [200, null, 1], [off.status, off.json?.view?.offsite.kind, inState('test -e /state/offsite.json').status])
      }
    } finally {
      if (process.env.BACKUP_LOGS) console.log(docker('logs', OFF).stdout, docker('logs', OFF).stderr)
      docker('rm', '-fv', OFF)
      docker('rm', '-fv', SSHD)
      front.close()
      noDeleteFront.close()
      // What the container wrote as root, removed by a container
      docker('run', '--rm', '--entrypoint', 'sh', '-v', `${offRoot}:/off`, IMAGE, '-c', 'rm -rf /off/state /off/restored')
      // The copies in the dev S3, under this run's own folder
      if (s3Up) {
        try {
          const { Client: Minio } = createRequire(path.join(REPO, 'apps/server/package.json'))('minio')
          const mc = new Minio({ endPoint: s3Host, port: s3Port, useSSL: false, accessKey: S3.keyId, secretKey: S3.secret })
          const names = []
          await new Promise((resolve) => { const st = mc.listObjectsV2(S3.bucket, prefix, true); st.on('data', (o) => names.push(o.name)); st.on('end', resolve); st.on('error', resolve) })
          if (names.length) await mc.removeObjects(S3.bucket, names)
        } catch (err) {
          console.log(`  (couldn't remove the test copies from the bucket: ${err.message})`)
        }
      }
      await query(`update backup_settings set offsite_kind = null, offsite_label = null, offsite_settings = null, offsite_host_key = null, offsite_last_at = null, offsite_last_ok = null, offsite_last_reason = null, offsite_last_error = null where id = 1`)
    }
  }
} finally {
  // BACKUP_LOGS=1: the service's own log, for a failure
  if (process.env.BACKUP_LOGS) console.log(docker('logs', NAME).stdout, docker('logs', NAME).stderr)
  docker('rm', '-fv', NAME)
  await query(`drop trigger if exists bksv_grab on backup_settings`).catch(() => {})
  await query(`drop function if exists bksv_grab()`).catch(() => {})
  await query(`drop table if exists bksv_grab`).catch(() => {})
  if (emailRow) await restoreEmail(emailRow).catch(() => {})
  await clearOutsideMarks().catch(() => {})
  if (savedKeyBefore === null) await redis.del(SAVED_KEY).catch(() => {})
  else await redis.set(SAVED_KEY, savedKeyBefore).catch(() => {})
  redis.disconnect()
  await query(`delete from instance_jobs where lane = 'backup' and created_at >= $1`, [startedAt])
  await query(`delete from audit_log where action like 'backup.%' and actor_id = any($1::text[])`, [users.map((u) => u.id)])
  await query(`delete from instance_backups`)
  for (const b of backupsBefore) {
    await query(`insert into instance_backups (stamp, bytes, database_bytes, uploads_bytes, has_env, complete, version, job_id, seconds, created_at, seen_at)
      values ($1, $2, $3, $4, $5, $6, $7, null, $8, $9, $10) on conflict do nothing`,
    [b.stamp, b.bytes, b.database_bytes, b.uploads_bytes, b.has_env, b.complete, b.version, b.seconds, b.created_at, b.seen_at])
  }
  if (settingsBefore) {
    const cols = Object.keys(settingsBefore).filter((k) => k !== 'id')
    await query(`update backup_settings set ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = 1`, cols.map((c) => settingsBefore[c]))
  }
  for (const u of users) {
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  rmSync(root, { recursive: true, force: true })
}
await finish()
