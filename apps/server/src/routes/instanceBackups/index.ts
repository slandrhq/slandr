import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { eq, sql } from 'drizzle-orm'
import { BackupScheduleSchema, judgeHost, OffsiteHostKeySchema, OffsiteSchema, parseBucketAddress, issueWords, tk, type Translate } from '@slandr/shared'
import { confirmedRecently, requireCreator } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { audit } from '../../lib/audit.js'
import { createJob, laneFree, LaneExclusive } from '../../lib/jobs.js'
import { open, oneTimeKeyPair, seal } from '../../lib/seal.js'
import { instanceJobs, type InstanceJob } from '../../db/index.js'
import { randomUUID } from 'node:crypto'
import { backupsView, beyond, markKeyKept, offsiteServiceCheck, readBackupSettings, saveSchedule, servicePublicKey, serviceRunning, ServiceDown, settle, tellCreators } from '../../lib/backups.js'

// ------------------------------------------------------------------
// /api/instance/backups — Instance admin → Backups (0.9.18), the Creator's
// alone: a backup holds every message, the password hashes and deploy/.env's
// secrets. The backup container (apps/backup) makes them, in the `backup`
// lane of the jobs table (lib/jobs.ts: one at a time, read and stopped
// through /api/instance/jobs/:id), and keeps the nightly schedule saved here.
// What's on the machine is what the container last reported (lib/backups.ts).
// Restoring is never done from here: it stops this server, so the page shows
// the command for the machine. Downloading a backup isn't offered either.
//
// Copies off the machine (/offsite): where they go, tested by the container
// before anything is kept. A bucket's secret key is sealed to the container's
// own key here and never stored in clear; the repository's password is made in
// the container and comes back sealed to a key this request alone holds, to be
// shown to the Creator once. Setting, changing and turning copies off ask for
// the password again and email the Creators.
// ------------------------------------------------------------------

// How long Save and test, and reading a host key, wait for the container
const TEST_WAIT_MS = 120_000
const SCAN_WAIT_MS = 45_000

/** What took too long, each a whole sentence (0.9.20) */
const TOOK_TOO_LONG = {
  key: tk('Reading the server’s key took longer than it should, so it was stopped and nothing was saved. Try again.'),
  test: tk('The test took longer than it should, so it was stopped and nothing was saved. Try again.'),
  off: tk('Turning copies off took longer than it should, so it was stopped and nothing was saved. Try again.'),
  newKey: tk('Making a new key took longer than it should, so it was stopped and nothing was saved. Try again.'),
}
/**
 * A job of the container's that didn't end done: its plain words (422), and why in a word. The container's own words
 * (job.error) are the backup service's, written once in English; what took too long is said in the asker's language.
 */
function didntWork(request: FastifyRequest, reply: FastifyReply, job: InstanceJob | null, what: keyof typeof TOOK_TOO_LONG) {
  const reason = (job?.result as { reason?: string } | null)?.reason ?? null
  return reply.status(422).send({
    error: request.t('Unprocessable'), code: 'OFFSITE_FAILED', reason,
    message: job?.error ?? request.t(TOOK_TOO_LONG[what]),
  })
}

/** Where a copy may go, judged before the container is asked (it judges again, with what each name resolves to). */
function addressProblem(input: { kind: 's3'; endpoint: string; onMyNetwork: boolean } | { kind: 'sftp'; host: string; onMyNetwork: boolean }, t: Translate) {
  let host: string
  if (input.kind === 's3') {
    const where = parseBucketAddress(input.endpoint, t)
    if (!where.ok) return where.message
    host = where.host
  } else {
    host = input.host
  }
  const judged = judgeHost(host, input.onMyNetwork, t)
  return judged.ok ? null : judged.message
}
const instanceBackupRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/instance/backups → BackupsView
  fastify.get('/', { preHandler: [requireCreator] }, async (_request, reply) => {
    return reply.send(await backupsView(fastify))
  })

  // ----------------------------------------------------------------
  // POST /api/instance/backups → 202 { job }
  // Back up now: a job for the backup container. 503 when the container
  // isn't running (nothing would take it), 409 while another backup job holds
  // the lane (with that job).
  // ----------------------------------------------------------------
  fastify.post('/', { preHandler: [requireCreator, rateLimit('backupNow')] }, async (request, reply) => {
    const settings = await readBackupSettings(fastify.db)
    if (!serviceRunning(settings.serviceSeenAt)) throw new ServiceDown()
    await laneFree(fastify, 'backup')
    // Not while an update runs (0.9.18): it makes its own backup first, and recreates the backup service partway. The look
    // and the insert are one step, under the lock Update now takes too
    let job
    try {
      job = await createJob(fastify, { lane: 'backup', kind: 'backup-now', requestedBy: request.user!.id, exclusiveWith: { lane: 'host', kind: 'update' } })
    } catch (err) {
      if (err instanceof LaneExclusive) return reply.status(409).send({ error: request.t('Conflict'), code: 'UPDATE_RUNNING', message: request.t('Slandr is updating, and makes a backup of its own first. Back up once the update is done.') })
      throw err
    }
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'backup.requested', details: { jobId: job.id } })
    const view = await backupsView(fastify)
    return reply.status(202).send({ job: view.job, view })
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/backups/schedule { nightly, timeUtc, keep } → BackupsView
  // The nightly backup, its time (UTC; the page shows it in the viewer's
  // zone) and how many the machine keeps. Turning the nightly backup off, or
  // keeping fewer when that removes backups, asks for the password again (403
  // CONFIRM_FIRST) and emails the Creator: a stolen session shouldn't quietly
  // make the instance less recoverable. Lowering the number kept removes the
  // oldest beyond it now (a job, when the lane is free; a backup running takes
  // the new number when it ends).
  // ----------------------------------------------------------------
  fastify.put('/schedule', { preHandler: [requireCreator, rateLimit('backupNow')] }, async (request, reply) => {
    const parsed = BackupScheduleSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: parsed.error.issues[0] ? issueWords(parsed.error.issues[0], request.t) : request.t('Check the schedule.') })
    const input = parsed.data
    const current = await readBackupSettings(fastify.db)
    const turningOff = current.nightly && !input.nightly
    const removes = input.keep < current.keep ? await beyond(fastify.db, input.keep) : 0
    if (turningOff || removes > 0) {
      await confirmedRecently(request, reply)
      if (reply.sent) return reply
    }
    const before = await saveSchedule(fastify.db, input, fastify.redis)
    const changed = before.nightly !== input.nightly || before.timeUtc !== input.timeUtc || before.keep !== input.keep
    if (changed) {
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'backup.schedule',
        details: { nightly: input.nightly, timeUtc: input.timeUtc, keep: input.keep, before: { nightly: before.nightly, timeUtc: before.timeUtc, keep: before.keep } },
      })
    }
    if (turningOff) void tellCreators(fastify, { kind: 'nightly-off' }, request.user!.name)
    if (removes > 0) void tellCreators(fastify, { kind: 'fewer', keep: input.keep, removed: removes }, request.user!.name)
    let pruning = false
    if (removes > 0 && serviceRunning(current.serviceSeenAt)) {
      try {
        await createJob(fastify, { lane: 'backup', kind: 'prune', requestedBy: request.user!.id })
        pruning = true
      } catch { /* a backup holds the lane: it keeps the new number when it ends */ }
    }
    return reply.send({ ...(await backupsView(fastify)), pruning })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/backups/offsite/host-key { host, port, onMyNetwork }
  //   → { keys: [{ type, fingerprint }] }
  // What key an SSH server says it has, read by the container (the address
  // judged as it connects), for the Creator to check against the server's own
  // before it's pinned. Reads only, but asks for the password again (it
  // connects out); 422 with plain words when it can't.
  // ----------------------------------------------------------------
  fastify.post('/offsite/host-key', { preHandler: [requireCreator, rateLimit('backupOffsite')] }, async (request, reply) => {
    const parsed = OffsiteHostKeySchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Check the server and its port.') })
    const problem = addressProblem({ kind: 'sftp', host: parsed.data.host, onMyNetwork: parsed.data.onMyNetwork }, request.t)
    if (problem) return reply.status(400).send({ error: request.t('Validation failed'), code: 'ADDRESS', message: problem })
    offsiteServiceCheck(await readBackupSettings(fastify.db))
    // It connects out to an address the Creator names (a port, on a host): a stolen session shouldn't probe with it
    await confirmedRecently(request, reply)
    if (reply.sent) return reply
    await laneFree(fastify, 'backup')
    const job = await createJob(fastify, { lane: 'backup', kind: 'scan-host-key', requestedBy: request.user!.id, payload: parsed.data })
    const ended = await settle(fastify, job.id, SCAN_WAIT_MS)
    if (ended?.status !== 'done') return didntWork(request, reply, ended, 'key')
    const keys = (ended.result as { keys?: unknown[] } | null)?.keys ?? []
    // In the audit log (0.10.0 F9, W11-9): the server asked and each key's type and fingerprint, never a key itself
    await audit(fastify.db, {
      actorId: request.user!.id, category: 'access', action: 'backup.offsite.host-key',
      details: { host: parsed.data.host, port: parsed.data.port, keys: keys.flatMap((k) => (k && typeof k === 'object' && typeof (k as { fingerprint?: unknown }).fingerprint === 'string' ? [{ type: String((k as { type?: unknown }).type ?? ''), fingerprint: (k as { fingerprint: string }).fingerprint }] : [])) },
    })
    return reply.send({ keys })
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/backups/offsite { kind: 's3' | 'sftp', … } → { view, key, test }
  // Save and test where copies go. Asks for the password again (403
  // CONFIRM_FIRST). The container tests it (making the repository there when
  // there's none, writing a small file, reading it back, removing it) and
  // keeps it only when that passed; otherwise 422 with why, and what was
  // there before stays. `key` is the new repository's password, shown once:
  // it's in no table, sealed or not, once this answers.
  // ----------------------------------------------------------------
  fastify.put('/offsite', { preHandler: [requireCreator, rateLimit('backupOffsite')] }, async (request, reply) => {
    const parsed = OffsiteSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Check where copies go.') })
    const { secret, existingKey, ...input } = parsed.data as typeof parsed.data & { secret?: string; existingKey?: string }
    const problem = addressProblem(input, request.t)
    if (problem) return reply.status(400).send({ error: request.t('Validation failed'), code: 'ADDRESS', message: problem })
    const settings = await readBackupSettings(fastify.db)
    offsiteServiceCheck(settings)
    if (input.kind === 's3' && !secret && settings.offsiteKind !== 's3') return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Enter the secret key.') })
    await confirmedRecently(request, reply)
    if (reply.sent) return reply
    await laneFree(fastify, 'backup')
    const once = oneTimeKeyPair()
    // Sealed to the key the service signed (servicePublicKey checks it), for this job alone
    const id = randomUUID()
    const secrets = { ...(secret && { secret }), ...(existingKey?.trim() && { existingKey: existingKey.trim() }) }
    const job = await createJob(fastify, {
      id, lane: 'backup', kind: 'set-offsite', requestedBy: request.user!.id,
      payload: { settings: input, ...(Object.keys(secrets).length && { sealed: seal(servicePublicKey(settings)!, JSON.stringify(secrets), id) }), replyKey: once.publicRaw },
    })
    const ended = await settle(fastify, job.id, TEST_WAIT_MS)
    // The sealed secret out of the jobs table however it ended (the container takes it out as it reads it; a job it
    // never took keeps it until here)
    await fastify.db.execute(sql`update ${instanceJobs} set payload = payload - 'sealed' where id = ${job.id}`)
    if (ended?.status !== 'done') return didntWork(request, reply, ended, 'test')
    const result = (ended.result ?? {}) as { sealedKey?: string; ms?: number; noDelete?: boolean; label?: string }
    let key: string | null = null
    if (result.sealedKey) {
      key = open(once.privateKey, result.sealedKey, job.id)
      await fastify.db.execute(sql`update ${instanceJobs} set result = result - 'sealedKey' where id = ${job.id}`)
    }
    const label = result.label ?? input.kind
    await audit(fastify.db, {
      actorId: request.user!.id, category: 'access', action: 'backup.offsite',
      details: { kind: input.kind, label, keepDays: input.keepDays, onMyNetwork: input.onMyNetwork, newKey: !!key, ownKey: !!existingKey?.trim(), before: settings.offsiteKind ? settings.offsiteLabel : null },
    })
    void tellCreators(fastify, { kind: 'offsite-set', label, before: settings.offsiteKind ? settings.offsiteLabel : null }, request.user!.name)
    return reply.send({ view: await backupsView(fastify), key, test: { ms: result.ms ?? null, noDelete: !!result.noDelete } })
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/backups/offsite → { view }
  // Stop copying backups off the machine. Asks for the password again, and
  // emails the Creators. The copies already there are left as they are.
  // ----------------------------------------------------------------
  fastify.delete('/offsite', { preHandler: [requireCreator, rateLimit('backupOffsite')] }, async (request, reply) => {
    const settings = await readBackupSettings(fastify.db)
    if (!settings.offsiteKind) return reply.send({ view: await backupsView(fastify) })
    offsiteServiceCheck(settings)
    await confirmedRecently(request, reply)
    if (reply.sent) return reply
    await laneFree(fastify, 'backup')
    const job = await createJob(fastify, { lane: 'backup', kind: 'stop-offsite', requestedBy: request.user!.id })
    const ended = await settle(fastify, job.id, SCAN_WAIT_MS)
    if (ended?.status !== 'done') return didntWork(request, reply, ended, 'off')
    const label = settings.offsiteLabel ?? settings.offsiteKind
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'backup.offsite.off', details: { label } })
    void tellCreators(fastify, { kind: 'offsite-off', label }, request.user!.name)
    return reply.send({ view: await backupsView(fastify) })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/backups/offsite/test → { view, test }
  // Test where copies go now (after a failed copy, say), changing nothing.
  // ----------------------------------------------------------------
  fastify.post('/offsite/test', { preHandler: [requireCreator, rateLimit('backupOffsite')] }, async (request, reply) => {
    const settings = await readBackupSettings(fastify.db)
    if (!settings.offsiteKind) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Copies off the machine aren’t set up.') })
    offsiteServiceCheck(settings)
    await laneFree(fastify, 'backup')
    const job = await createJob(fastify, { lane: 'backup', kind: 'test-offsite', requestedBy: request.user!.id })
    const ended = await settle(fastify, job.id, TEST_WAIT_MS)
    if (ended?.status !== 'done') return didntWork(request, reply, ended, 'test')
    const result = (ended.result ?? {}) as { ms?: number; noDelete?: boolean }
    return reply.send({ view: await backupsView(fastify), test: { ms: result.ms ?? null, noDelete: !!result.noDelete } })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/backups/offsite/key-kept → { view }
  // The key dialog's Done: the Creator kept the key shown. Until it comes
  // (the answer lost, the tab closed), the page warns, and offers a new key.
  // No password asked: Done can come long after the save (finding a password
  // manager), and all a stolen session gains by it is hiding that warning.
  // ----------------------------------------------------------------
  fastify.post('/offsite/key-kept', { preHandler: [requireCreator] }, async (request, reply) => {
    await markKeyKept(fastify.db)
    // In the audit log (0.10.0 F9, W11-9): that the Creator said they kept it, and where the copies go; never the key
    const settings = await readBackupSettings(fastify.db)
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'backup.offsite.key-kept', details: { label: settings.offsiteLabel ?? settings.offsiteKind ?? null } })
    return reply.send({ view: await backupsView(fastify) })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/backups/offsite/new-key → { view, key }
  // Make a new key for the copies (the Creator lost the one shown, or never
  // saw it): restic adds it, the service saves it, then removes the old one,
  // which opens nothing after (oldKeyRemoved false: it couldn't be removed,
  // and still opens them). Asks for the password again, emails the
  // Creators; the new key is shown once, as a setup's is.
  // ----------------------------------------------------------------
  fastify.post('/offsite/new-key', { preHandler: [requireCreator, rateLimit('backupOffsite')] }, async (request, reply) => {
    const settings = await readBackupSettings(fastify.db)
    if (!settings.offsiteKind) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Copies off the machine aren’t set up.') })
    offsiteServiceCheck(settings)
    await confirmedRecently(request, reply)
    if (reply.sent) return reply
    await laneFree(fastify, 'backup')
    const once = oneTimeKeyPair()
    const job = await createJob(fastify, { lane: 'backup', kind: 'new-offsite-key', requestedBy: request.user!.id, payload: { replyKey: once.publicRaw } })
    const ended = await settle(fastify, job.id, TEST_WAIT_MS)
    if (ended?.status !== 'done') return didntWork(request, reply, ended, 'newKey')
    const sealedKey = (ended.result as { sealedKey?: string } | null)?.sealedKey
    if (!sealedKey) return didntWork(request, reply, ended, 'newKey')
    const key = open(once.privateKey, sealedKey, job.id)
    await fastify.db.execute(sql`update ${instanceJobs} set result = result - 'sealedKey' where id = ${job.id}`)
    // The old key is removed after the new one is saved: its word comes a moment after the job ends
    let oldKeyRemoved: boolean | null = null
    for (let t = 0; t < 75 && oldKeyRemoved === null; t++) {
      const [row] = await fastify.db.select({ result: instanceJobs.result }).from(instanceJobs).where(eq(instanceJobs.id, job.id)).limit(1)
      const said = (row?.result as { oldKeyRemoved?: boolean } | null)?.oldKeyRemoved
      if (typeof said === 'boolean') oldKeyRemoved = said
      else await new Promise((r) => setTimeout(r, 400))
    }
    const label = settings.offsiteLabel ?? settings.offsiteKind
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'backup.offsite.key', details: { label, oldKeyRemoved } })
    void tellCreators(fastify, { kind: 'new-key', label, oldKeyRemoved }, request.user!.name)
    return reply.send({ view: await backupsView(fastify), key, oldKeyRemoved })
  })
}

export default instanceBackupRoutes
