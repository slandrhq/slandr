import type { FastifyPluginAsync } from 'fastify'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { AccessToken, TrackSource } from 'livekit-server-sdk'
import { HostDomainSchema, HostLogsSchema, HostReportSchema, HostRestartSchema, HostServiceIds, HostUpdateSchema, VoiceCheckSchema, isNewerVersion, type HostReportMachine, type VoiceTestToken, issueWords, tk } from '@slandr/shared'
import { config } from '../../config.js'
import { instanceJobs } from '../../db/index.js'
import { confirmationNeeded, confirmedRecently, requireCreator } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { audit } from '../../lib/audit.js'
import { LaneExclusive, laneFree, readJob } from '../../lib/jobs.js'
import { restartSoon } from '../../lib/restart.js'
import { askHelper, availability, canReport, canSetDomain, canUpdate, checkOnUpdate, HelperUnavailable, hostView, newestKnown, pingedRecently, tellCreatorsRestart, tellCreatorsUpdate } from '../../lib/hostHelper.js'
import { checkDomain, domainRefusal, domainView, tellCreatorsDomain, temporaryAddress } from '../../lib/hostDomain.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { checkForNewerVersion, releaseSource } from '../../lib/versionCheck.js'
import { VERSION } from '../../lib/version.js'
import { errorsView, forgetHealth, hostHealth, HealthTooSlow } from '../../lib/hostHealth.js'
import { errorWords } from '../../lib/i18n.js'
import { roomService } from '../../lib/voice.js'
import { appReport, keepVoiceCheck, machinePartsFrom } from '../../lib/supportReport.js'

// ------------------------------------------------------------------
// /api/instance/host — the host helper (0.9.18, lib/hostHelper.ts,
// deploy/helper.sh), the Creator's alone: what Instance admin asks of the
// machine that needs Docker. Each request is a job in the `host` lane (one at
// a time, 409 LANE_BUSY otherwise), followed through /api/instance/jobs/:id
// and job:updated. 409 HELPER_UNAVAILABLE when there's no helper to ask (a
// one-click platform, turned off, or not installed), with which. Instance
// admin → Health (0.9.18, lib/hostHealth.ts) reads /health, /errors and the
// voice check's token, which need no helper. Updating (0.9.18, later):
// /check-release and /update, from Health's Slandr here.
// ------------------------------------------------------------------
const instanceHostRoutes: FastifyPluginAsync = async (fastify) => {
  // A backup job queued or running (the backup lane), which an update mustn't start beside: the update makes its own
  // backup first, and recreating the backup service would cut one off halfway
  const backupRunning = async () => {
    const [busy] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
      .where(and(eq(instanceJobs.lane, 'backup'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
    return !!busy
  }
  const BACKUP_RUNNING = tk('A backup is running. Update once it’s done: Control panel → Backups shows how far it is.')

  // GET /api/instance/host → HostView
  fastify.get('/', { preHandler: [requireCreator] }, async (_request, reply) => {
    return reply.send(await hostView(fastify))
  })

  // GET /api/instance/host/health[?fresh=1] → HostHealthView: every service as the server reaches it, and doctor's last
  // word on each container through the helper; kept 15 seconds, unless fresh (Check now)
  fastify.get<{ Querystring: { fresh?: string } }>('/health', { preHandler: [requireCreator] }, async (request, reply) => {
    try {
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await hostHealth(fastify, { fresh: request.query.fresh === '1' }))
    } catch (err) {
      // 503 HEALTH_TOO_SLOW: the look outlasted its deadline (the database or Redis hanging)
      if (err instanceof HealthTooSlow) return reply.status(503).send({ error: request.t('Unavailable'), code: 'HEALTH_TOO_SLOW', message: errorWords(err, request.t) })
      throw err
    }
  })

  // GET /api/instance/host/test-error (HEALTH_TEST_ENDPOINTS=on, outside production): fails on purpose, with what the
  // request carried in its words, so the suites can see an error the server logs reach Recent errors, cleaned
  if (config.HEALTH_TEST_ENDPOINTS === 'on') {
    fastify.get<{ Querystring: { unhandled?: string; query?: string; email?: string; token?: string } }>('/test-error', { preHandler: [requireCreator] }, async (request, reply) => {
      // ?query=1&email=…&token=… (0.10.0, F7, S99): a query that fails, given the two (a key already taken, which
      // Postgres's answer quotes back), so the suites see what the server's log keeps of what a failed query was given
      if (request.query.query) {
        const email = String(request.query.email ?? 'planted@example.com'), token = String(request.query.token ?? 'planted-token')
        await fastify.db.execute(sql`insert into verification (id, identifier, value, expires_at) values (${token}, ${email}, 'planted', now()), (${token}, ${email}, 'planted', now())`)
      }
      // ?unhandled=1 (0.10.0, S79): a promise that fails with nothing to catch it, which the process logs and lives through
      if (request.query.unhandled) {
        void Promise.reject(new Error('a planted failure nobody catches'))
        return reply.status(202).send({ planted: true })
      }
      throw new Error(`a planted failure: authorization ${request.headers.authorization ?? 'none'}; cookie ${request.headers.cookie ?? 'none'}`)
    })
  }

  // GET /api/instance/host/errors?service= → HostErrorsView: a service's errors and warnings in the last day, cleaned.
  // The server's own from its list in Redis (no helper needed); another's from the helper's last reading of its log
  // (POST /logs reads it again)
  fastify.get<{ Querystring: { service?: string } }>('/errors', { preHandler: [requireCreator] }, async (request, reply) => {
    const service = HostServiceIds.find((s) => s === (request.query.service ?? 'server'))
    if (!service) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Choose a service.') })
    return reply.send(await errorsView(fastify, service))
  })

  // POST /api/instance/host/voice-test-token → VoiceTestToken: a token of two minutes for a room of its own on this
  // LiveKit (made here for one, closing as the check leaves), for the voice check from the Creator's browser (it
  // connects, sends a tone over UDP, then through TURN). The room's name isn't a channel's, so the webhooks pass it by
  // and no call counts it. 409 VOICE_OFF when voice isn't set up, 503 VOICE_DOWN when LiveKit doesn't answer.
  fastify.post('/voice-test-token', { preHandler: [requireCreator, rateLimit('voiceTest')] }, async (request, reply) => {
    if (!config.VOICE) return reply.status(409).send({ error: request.t('Conflict'), code: 'VOICE_OFF', message: request.t('Voice isn’t set up on this instance.') })
    // The room made first, for one, closing as the check leaves it (or 30 seconds on if it never comes); the token for
    // it publishes a microphone's sound and nothing else, sees nobody, and is seen by nobody
    const room = `voice-check-${randomUUID()}`
    try {
      await roomService()!.createRoom({ name: room, maxParticipants: 1, emptyTimeout: 30, departureTimeout: 1 })
    } catch (err) {
      request.log.warn({ err }, 'making the voice check’s room failed')
      return reply.status(503).send({ error: request.t('Unavailable'), code: 'VOICE_DOWN', message: request.t('Voice (LiveKit) didn’t answer the server. Health says more.') })
    }
    const token = new AccessToken(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, { identity: `voice-check-${request.user!.id}`, name: 'Voice check', ttl: 120 }) // i18n-english: a hidden participant's name, never shown
    token.addGrant({ room, roomJoin: true, canPublish: true, canPublishSources: [TrackSource.MICROPHONE], canSubscribe: false, canPublishData: false, hidden: true })
    // The UDP ports to open, where LiveKit runs beside Slandr (deploy/compose.yml's defaults)
    const profiles = (process.env.COMPOSE_PROFILES ?? '').split(',').map((p) => p.trim())
    const single = process.env.LIVEKIT_UDP_PORT ?? '7882'
    const range = `${process.env.LIVEKIT_PORT_RANGE_START || '40000'}–${process.env.LIVEKIT_PORT_RANGE_END || '49999'}`
    const udp = profiles.includes('voice') ? (single ? `${single}, and ${range}` : range) : null
    const answer: VoiceTestToken = { url: config.LIVEKIT_URL, token: await token.toJwt(), turn: !!config.TURN_DOMAIN, udp }
    return reply.send(answer)
  })

  // PUT /api/instance/host/voice-check { outcome } → 204: how Health's voice check from this browser ended (0.10.0, K9),
  // kept 30 days for a support report with where it ran from (read from the request, never from the body)
  fastify.put('/voice-check', { preHandler: [requireCreator, rateLimit('voiceCheck')] }, async (request, reply) => {
    const parsed = VoiceCheckSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That isn’t a voice check’s outcome.') })
    await keepVoiceCheck(fastify.redis, parsed.data.outcome, request.headers['user-agent'])
    return reply.status(204).send()
  })

  // POST /api/instance/host/report { machine? } → 202 { job } | 200 { report: HostReportView } (0.10.0, K9): a support
  // report. With a helper that makes them, the machine's part is a job in the host lane (followed as doctor's is), and
  // GET /report/:id puts the report together once it's done; otherwise (a platform, no helper, an older one, or
  // machine: false) the server's part at once, with what's missing and where to get it. Nothing is sent anywhere: the
  // browser shows the file, then saves it.
  fastify.post('/report', { preHandler: [requireCreator, rateLimit('hostJob')] }, async (request, reply) => {
    const parsed = HostReportSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That isn’t a report’s request.') })
    const { state, status } = await availability()
    const machine: HostReportMachine = !parsed.data.machine ? 'not-asked' : state === 'installed' ? (canReport(status) ? 'included' : 'older') : state
    if (machine === 'included') {
      const job = await askHelper(fastify, 'report', {}, request.user!.id)
      return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
    }
    return reply.send({ report: await appReport(fastify, { parts: null, machine, helper: state }) })
  })

  // GET /api/instance/host/report/:id → { report: HostReportView }: the report from a report job that's done. 409
  // REPORT_NOT_READY while it runs, 409 REPORT_FAILED (its words) when it didn't finish; 404 for any other id.
  fastify.get<{ Params: { id: string } }>('/report/:id', { preHandler: [requireCreator] }, async (request, reply) => {
    const notFound = () => reply.status(404).send({ error: request.t('Not found'), message: request.t('That report isn’t here.') })
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(request.params.id)) return notFound()
    const [row] = await fastify.db.select({ status: instanceJobs.status, result: instanceJobs.result, error: instanceJobs.error }).from(instanceJobs)
      .where(and(eq(instanceJobs.id, request.params.id), eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'report'))).limit(1)
    if (!row) return notFound()
    if (row.status === 'queued' || row.status === 'running') return reply.status(409).send({ error: request.t('Conflict'), code: 'REPORT_NOT_READY', message: request.t('The machine is still making its part.') })
    const parts = row.status === 'done' ? machinePartsFrom((row.result as { machine?: unknown } | null)?.machine) : null
    if (!parts) return reply.status(409).send({ error: request.t('Conflict'), code: 'REPORT_FAILED', message: row.error ?? request.t('The machine’s part wasn’t made.') })
    return reply.send({ report: await appReport(fastify, { parts, machine: 'included', helper: 'installed' }) })
  })

  // POST /api/instance/host/ping → 202 { job }: that the helper is there, and what it knows of the checkout
  fastify.post('/ping', { preHandler: [requireCreator, rateLimit('hostJob')] }, async (request, reply) => {
    const job = await askHelper(fastify, 'ping', {}, request.user!.id)
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })

  // POST /api/instance/host/doctor → 202 { job }: deploy/slandr doctor's checks, kept for Health and Home
  fastify.post('/doctor', { preHandler: [requireCreator, rateLimit('hostJob')] }, async (request, reply) => {
    const job = await askHelper(fastify, 'doctor', {}, request.user!.id)
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })

  // POST /api/instance/host/logs { service, lines? } → 202 { job }: a service's last errors and warnings (its result's
  // `lines`), with secrets, emails and addresses taken out by the helper and again here
  fastify.post('/logs', { preHandler: [requireCreator, rateLimit('hostJob')] }, async (request, reply) => {
    const parsed = HostLogsSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Choose a service.') })
    const job = await askHelper(fastify, 'logs', parsed.data, request.user!.id)
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/host/restart { service } → 202 { job } | 202 { restarting: true }
  // Asks for the password again (403 CONFIRM_FIRST) before it counts toward
  // the ten an hour (hostRestart: a stolen session that can't confirm can't
  // spend them), and emails the Creators. The server restarts itself, every node, with no helper
  // (restartSoon, as saving a sign-in provider does); `all` is every other
  // running service through the helper, then the server. Not the backup
  // service, Postgres or all while a backup runs (409 BACKUP_RUNNING).
  // ----------------------------------------------------------------
  fastify.post('/restart', { preHandler: [requireCreator, confirmedRecently, rateLimit('hostRestart')] }, async (request, reply) => {
    const parsed = HostRestartSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Choose a service.') })
    const { service } = parsed.data
    // Not the backup service, its database or everything while a backup runs: it would cut the backup off halfway
    if (service === 'backup' || service === 'postgres' || service === 'all') {
      const [busy] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
        .where(and(eq(instanceJobs.lane, 'backup'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
      if (busy) return reply.status(409).send({ error: request.t('Conflict'), code: 'BACKUP_RUNNING', message: request.t('A backup is running. Restart once it’s done: Control panel → Backups shows how far it is.') })
    }
    forgetHealth()
    if (service === 'server') {
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'host.restart.requested', details: { service } })
      await tellCreatorsRestart(fastify, service, request.user!.name)
      restartSoon(fastify, 'the Control panel’s restart') // i18n-english: the log's reason
      return reply.status(202).send({ restarting: true })
    }
    const job = await askHelper(fastify, 'restart', { service }, request.user!.id, { alsoServer: service === 'all' })
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'host.restart.requested', details: { service, jobId: job.id } })
    void tellCreatorsRestart(fastify, service, request.user!.name)
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/host/check-release → 202 { job } | 200 { latest }
  // Check for a release now (Slandr here, the Creator's): through the helper
  // (git ls-remote against the copy's origin; its answer is kept as the check's), or,
  // where this build names an address, that address at once. Only while the
  // check is on (409 VERSION_CHECK_OFF): nothing is asked while it's off.
  // ----------------------------------------------------------------
  fastify.post('/check-release', { preHandler: [requireCreator, rateLimit('hostJob')] }, async (request, reply) => {
    const s = await getInstanceSettings(fastify.db)
    if (!s.versionCheck) return reply.status(409).send({ error: request.t('Conflict'), code: 'VERSION_CHECK_OFF', message: request.t('Turn on Check for a newer Slandr first: nothing is asked while it’s off.') })
    const source = await releaseSource(fastify)
    if (!source) {
      const { state } = await availability()
      throw new HelperUnavailable(state === 'installed' ? 'not-installed' : state)
    }
    if (source.kind === 'url') return reply.send({ latest: await checkForNewerVersion(fastify) })
    const job = await askHelper(fastify, 'check-release', {}, request.user!.id)
    return reply.status(202).send({ job: (await readJob(fastify.db, job.id))!.view })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/host/update { version } → 202 { job }
  // Update now (Slandr here, the Creator's): asks for the password again
  // (403 CONFIRM_FIRST) before it counts toward the five a day. Only to the
  // newest release this instance knows of, later than the one it runs
  // (409 NOT_NEWEST); with a helper that can update (409 HELPER_UNAVAILABLE)
  // and answered a ping in the last ten minutes (409 HELPER_QUIET: ping it
  // first); never beside another host job (409 LANE_BUSY) or a backup
  // (409 BACKUP_RUNNING), which one lane's lock can't keep apart, so it's
  // asked here before and after the job takes the host lane. The helper checks
  // the version again against the newest release tag it fetches. In the audit
  // log as asked for (and as it ends: lib/hostHelper.ts), and emailed to the
  // Creators as it starts and as it ends.
  // ----------------------------------------------------------------
  fastify.post('/update', { preHandler: [requireCreator, confirmedRecently, rateLimit('hostUpdate')] }, async (request, reply) => {
    const parsed = HostUpdateSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Name a release.') })
    const { version } = parsed.data
    const { state, status } = await availability()
    if (state !== 'installed') throw new HelperUnavailable(state)
    if (!canUpdate(status)) throw new HelperUnavailable('not-installed')
    const newest = await newestKnown(fastify)
    if (!newest || version !== newest || !isNewerVersion(version, VERSION)) {
      return reply.status(409).send({ error: request.t('Conflict'), code: 'NOT_NEWEST', latest: newest && isNewerVersion(newest, VERSION) ? newest : null,
        message: newest && isNewerVersion(newest, VERSION) ? request.t('That isn’t the newest release this instance knows of: {{newest}} is.', { newest }) : request.t('There’s no newer release to update to. Check for a release first.') })
    }
    if (!(await pingedRecently(fastify))) {
      return reply.status(409).send({ error: request.t('Conflict'), code: 'HELPER_QUIET', message: request.t('The helper hasn’t answered in the last ten minutes. Ask it again (ping), then update.') })
    }
    await laneFree(fastify, 'host')
    if (await backupRunning()) return reply.status(409).send({ error: request.t('Conflict'), code: 'BACKUP_RUNNING', message: request.t(BACKUP_RUNNING) })
    let job
    try {
      // A backup asked for meanwhile: the look and the job's insert are one step, under the lock Back up now takes too
      job = await askHelper(fastify, 'update', { version }, request.user!.id, { payload: { from: VERSION }, exclusiveWith: { lane: 'backup' } })
    } catch (err) {
      if (err instanceof LaneExclusive) return reply.status(409).send({ error: request.t('Conflict'), code: 'BACKUP_RUNNING', message: request.t(BACKUP_RUNNING) })
      throw err
    }
    const view = (await readJob(fastify.db, job.id))!.view
    // Ended already (its request couldn't be written): nothing was asked, so nothing is audited or emailed
    if (view.status === 'failed') return reply.status(202).send({ job: view })
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'host.update.requested', details: { from: VERSION, to: version, jobId: job.id } })
    void tellCreatorsUpdate(fastify, { phase: 'start', from: VERSION, to: version, by: request.user!.name })
    return reply.status(202).send({ job: view })
  })

  // ----------------------------------------------------------------
  // POST /api/instance/host/update/check → 202 { sent } (0.10.0, K1f)
  // Check on the update (the Creator's): an update with no word from the machine for ten minutes may be one whose run
  // was cut off partway (the machine restarted), and its job holds the host lane for up to two hours. This sends the
  // helper a ping outside that lane (lib/hostHelper.ts's checkOnUpdate): the helper ends a run that's gone as cut off,
  // and a run still going answers it after it ends, changing nothing. It never ends the update here. 409 NOT_QUIET
  // before the ten minutes, 404 with no update open; `sent: false` while a check already waits for the helper.
  // ----------------------------------------------------------------
  fastify.post('/update/check', { preHandler: [requireCreator, rateLimit('hostJob')] }, async (request, reply) => {
    const said = await checkOnUpdate(fastify, { by: request.user!.id })
    if (said === 'no-helper') throw new HelperUnavailable((await availability()).state)
    if (said === 'none') return reply.status(404).send({ error: request.t('Not found'), code: 'NO_UPDATE', message: request.t('No update is going on.') })
    if (said === 'not-quiet') return reply.status(409).send({ error: request.t('Conflict'), code: 'NOT_QUIET', message: request.t('The update had word from the machine in the last ten minutes. Check on it once it has been quiet that long.') })
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'host.update.checked', details: { sent: said === 'sent' } })
    return reply.status(202).send({ sent: said === 'sent' })
  })

  // ----------------------------------------------------------------
  // A domain of your own (0.9.18, lib/hostDomain.ts): from the one-click
  // image's temporary address (<ip>.sslip.io) to the Creator's domain, once.
  // GET /domain → HostDomainView. POST /domain/check { domain } →
  // HostDomainCheck: its DNS against this machine, before anything is asked
  // (no helper needed). POST /domain { domain } → 202 { job }: asks for the
  // password again (403 CONFIRM_FIRST) before it counts toward the five a
  // day; 400 with why for a name it won't move to (an IP address, sslip.io or
  // nip.io, a special-use name); 409 ALREADY_SET once a domain of its own is
  // set (the command line's then); 409 HELPER_UNAVAILABLE without a helper
  // that knows set-domain; 409 LANE_BUSY beside another host job. The helper
  // checks the name and its DNS again, restarts Slandr on it, and goes back
  // by itself if it doesn't answer over HTTPS. In the audit log as asked for
  // and as it ends, and emailed to the Creators at both.
  // ----------------------------------------------------------------
  const ALREADY_SET = tk('This instance isn’t on its temporary address, so its domain is changed on the command line (docs/self-hosting/changing-the-domain.md).')
  fastify.get('/domain', { preHandler: [requireCreator] }, async (request, reply) => {
    const { state, status } = await availability()
    return reply.send(await domainView(fastify, state, state === 'installed' && canSetDomain(status), await confirmationNeeded(request)))
  })

  fastify.post('/domain/check', { preHandler: [requireCreator, rateLimit('hostDomainCheck')] }, async (request, reply) => {
    const parsed = HostDomainSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Enter a domain, like chat.example.com.') })
    const at = temporaryAddress()
    if (!at) return reply.status(409).send({ error: request.t('Conflict'), code: 'ALREADY_SET', message: request.t(ALREADY_SET) })
    const problem = domainRefusal(parsed.data.domain)
    if (problem) return reply.status(400).send({ error: request.t('Validation failed'), code: 'BAD_DOMAIN', message: request.t(problem) })
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
    return reply.send(await checkDomain(parsed.data.domain, at))
  })

  fastify.post('/domain', { preHandler: [requireCreator, confirmedRecently, rateLimit('hostDomain')] }, async (request, reply) => {
    const parsed = HostDomainSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Enter a domain, like chat.example.com.') })
    const { domain } = parsed.data
    const problem = domainRefusal(domain)
    if (problem) return reply.status(400).send({ error: request.t('Validation failed'), code: 'BAD_DOMAIN', message: request.t(problem) })
    const at = temporaryAddress()
    if (!at) return reply.status(409).send({ error: request.t('Conflict'), code: 'ALREADY_SET', message: request.t(ALREADY_SET) })
    const { state, status } = await availability()
    if (state !== 'installed') throw new HelperUnavailable(state)
    if (!canSetDomain(status)) throw new HelperUnavailable('not-installed')
    const job = await askHelper(fastify, 'set-domain', { domain }, request.user!.id, { payload: { from: at.domain } })
    const view = (await readJob(fastify.db, job.id))!.view
    if (view.status === 'failed') return reply.status(202).send({ job: view })
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'host.domain.requested', details: { from: at.domain, to: domain, jobId: job.id } })
    void tellCreatorsDomain(fastify, { phase: 'start', from: at.domain, to: domain, by: request.user!.name })
    return reply.status(202).send({ job: view })
  })
}

export default instanceHostRoutes
