import type { FastifyInstance } from 'fastify'
import { promises as dns } from 'node:dns'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { DOMAIN_AFTER, domainGoBack, domainProblem, SocketEvents, temporaryAddressIp, type HostDnsAnswer, type HostDomainCheck, type HostDomainResult, type HostDomainView } from '@slandr/shared'
import { config } from '../config.js'
import { instanceJobs, type InstanceJob } from '../db/index.js'
import { readJob } from './jobs.js'
import { audit } from './audit.js'
import { remarkAfterMove } from './bucketOwner.js'
import { composeEmail, EmailOffError, sendEmail } from './mailer.js'
import { creators } from './mailServer.js'
import { instanceName } from './instance.js'
import { CREATOR_ROOM } from '../socket/handlers/presence.js'
import { languageOf, emailDateLocale, tFor } from './i18n.js'

/**
 * A domain of your own (0.9.18, Instance admin → Health's Slandr here): the one-click image (deploy/templates/digitalocean)
 * starts on a temporary address made from the machine's IP, https://203-0-113-7.sslip.io, with Caddy getting its
 * certificate. Once the Creator's domain points at the machine, the host helper's `set-domain` moves Slandr to it:
 * deploy/.env's PUBLIC_URL, DOMAIN and TURN_DOMAIN, Compose started again, and back to the temporary address by itself
 * if the new one doesn't answer over HTTPS in five minutes. Only from the temporary address: once a domain of its own is
 * set, changing it is the command line's (a mistake would take down the page that could undo it).
 *
 * Sessions are tied to the address they were made on, so everyone signs in again at the new one. The instance's name
 * follows (it's its domain: lib/instance.ts).
 */

/** The temporary address this instance runs on, from Caddy's name (DOMAIN, the caddy profile), or null. */
export function temporaryAddress(): { domain: string; ip: string } | null {
  const domain = (process.env.DOMAIN ?? '').trim()
  const profiles = (process.env.COMPOSE_PROFILES ?? '').split(',').map((p) => p.trim())
  const ip = profiles.includes('caddy') ? temporaryAddressIp(domain) : null
  return ip ? { domain, ip } : null
}

/** Why the server won't ask for this domain (the helper checks again), or null. */
export const domainRefusal = (domain: string) => domainProblem(domain, config.DOMAIN_TEST_SUFFIX)

const withTimeout = <T>(work: Promise<T>, ms: number, fallback: T) =>
  Promise.race([work.catch(() => fallback), new Promise<T>((ok) => setTimeout(() => ok(fallback), ms).unref())])

/**
 * A name's A and AAAA records against this machine: every A record its IPv4 address (the temporary address's). Its AAAA
 * records are listed apart: this server can't see the machine's own IPv6 addresses, so the helper, which can, checks
 * them as it makes the change. Five seconds at most.
 */
async function dnsOf(name: string, ip: string): Promise<HostDnsAnswer> {
  const [v4, v6] = await Promise.all([withTimeout(dns.resolve4(name), 5000, [] as string[]), withTimeout(dns.resolve6(name), 5000, [] as string[])])
  const found = [...new Set(v4)].sort()
  return { name, found, aaaa: [...new Set(v6)].sort(), ok: found.length > 0 && found.every((a) => a === ip) }
}

/** TURN on 443, as the helper reads it (TURN=true in deploy/.env): a move needs turn.<domain> too. */
const turnOn = () => config.TURN === 'true'

/** POST /api/instance/host/domain/check: the domain's DNS, and turn.<domain>'s when calls go through 443 (TURN). */
export async function checkDomain(domain: string, at: { ip: string }): Promise<HostDomainCheck> {
  const names = [domain, ...(turnOn() ? [`turn.${domain}`] : [])]
  const answers = await Promise.all(names.map((n) => dnsOf(n, at.ip)))
  return { domain, ip: at.ip, names: answers, ok: answers.every((a) => a.ok) }
}

/** GET /api/instance/host/domain */
export async function domainView(fastify: FastifyInstance, helper: HostDomainView['helper'], canChange: boolean, confirm: HostDomainView['confirm']): Promise<HostDomainView> {
  const at = temporaryAddress()
  // The change going on now, or the last one for a day (so the page can say how it ended, and the new address can)
  const [open] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'set-domain'), sql`(${instanceJobs.status} in ('queued', 'running') or ${instanceJobs.finishedAt} > now() - interval '1 day')`))
    .orderBy(sql`${instanceJobs.createdAt} desc`).limit(1)
  return {
    temporary: !!at,
    address: at ? `https://${at.domain}` : config.CLIENT_URL,
    ip: at?.ip ?? null,
    turn: turnOn(),
    helper,
    canChange,
    testSuffix: config.DOMAIN_TEST_SUFFIX ?? null,
    confirm,
    job: open ? (await readJob(fastify.db, open.id))?.view ?? null : null,
  }
}

/** Whether a change of domain is open now (the host lane's lock keeps it to one; the page asks before it shows the form). */
export async function domainChanging(fastify: FastifyInstance) {
  const [row] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'set-domain'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  return !!row
}

/** A change ended, however it did (on the server that came back with it): in the audit log, and the Creators emailed. */
export async function domainEnded(fastify: FastifyInstance, job: InstanceJob, status: 'done' | 'failed', result: Record<string, unknown> | null, error: string | null) {
  const r = (result ?? {}) as Partial<HostDomainResult>
  const from = r.from ?? (typeof job.payload.from === 'string' ? job.payload.from : null)
  const to = r.to ?? (typeof job.payload.domain === 'string' ? job.payload.domain : null)
  const outcome = status === 'done' ? 'changed' : r.outcome ?? 'unknown'
  try {
    await audit(fastify.db, { actorId: job.requestedBy, category: 'access', action: status === 'done' ? 'host.domain.changed' : 'host.domain.failed', details: { from, to, outcome, jobId: job.id } })
  } catch (err) {
    fastify.log.warn({ err }, 'writing a domain change’s end in the audit log failed')
  }
  // The storage's marker follows the instance to its new address (lib/bucketOwner.ts), or cleaning up would stop
  if (status === 'done' && to) await remarkAfterMove(fastify, from, to)
  fastify.io.to(CREATOR_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
  await tellCreatorsDomain(fastify, { phase: 'end', from, to, outcome, error, by: null, warning: r.warning ?? null, backup: r.backup ?? null })
}

/**
 * Tell the Creators about a change of domain asked for in Instance admin (0.9.18): as it starts, and how it ended.
 * Someone with a stolen session could start one, and the email is how the Creator hears. Quiet when there's no email.
 */
export async function tellCreatorsDomain(fastify: FastifyInstance, u: { phase: 'start' | 'end'; from: string | null; to: string | null; outcome?: string; error?: string | null; by: string | null; warning?: string | null; backup?: string | null }) {
  try {
    const instance = instanceName()
    // Each Creator in their own language (0.9.20); the helper's own words (error, warning) as it wrote them
    for (const c of await creators(fastify.db)) {
      const language = languageOf(c)
      const t = tFor(language)
      const time = t('{{time}} UTC', { time: new Intl.DateTimeFormat(emailDateLocale(language), { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date()) })
      const from = u.from ?? t('the temporary address')
      const to = u.to ?? t('a domain of its own')
      const v = { instance, time, from, to, name: u.by }
      let heading: string, subject: string, paragraphs: string[], url: string
      // Health at an address, or at the one this server knows when it isn't known
      const healthAt = (domain: string | null) => (domain ? `https://${domain}/admin/health` : `${config.CLIENT_URL.replace(/\/$/, '')}/admin/health`)
      if (u.phase === 'start') {
        heading = t('A move to {{to}} was asked for', { to: v.to })
        subject = t('{{instance}}: a move to {{to}} was asked for', { instance: v.instance, to: v.to })
        paragraphs = [
          u.by
            ? t('{{name}} asked to move this instance from https://{{from}} to https://{{to}} from the Control panel on {{time}}. Slandr restarts on the new address, and everyone signs in again there. If it doesn’t answer within five minutes, it goes back to https://{{from}} by itself.', { name: v.name, from: v.from, to: v.to, time: v.time })
            : t('Someone asked to move this instance from https://{{from}} to https://{{to}} from the Control panel on {{time}}. Slandr restarts on the new address, and everyone signs in again there. If it doesn’t answer within five minutes, it goes back to https://{{from}} by itself.', { from: v.from, to: v.to, time: v.time }),
          t('If that wasn’t you, someone else is using your account. Sign in, change your password, and look at the Audit log.'),
        ]
        url = `${config.CLIENT_URL.replace(/\/$/, '')}/admin/audit`
      } else if (u.outcome === 'changed') {
        heading = t('Slandr is at https://{{to}} now', { to: v.to })
        subject = t('{{instance}} moved to {{to}}', { instance: v.instance, to: v.to })
        paragraphs = [
          u.warning
            ? t('The move from https://{{from}} to https://{{to}} finished on {{time}}. Everyone signs in again at the new address; the old one is meant to forward visitors and old links to it, but:', { from: v.from, to: v.to, time: v.time })
            : t('The move from https://{{from}} to https://{{to}} finished on {{time}}. Everyone signs in again at the new address; the old one forwards visitors and old links to it.', { from: v.from, to: v.to, time: v.time }),
          ...(u.warning ? [u.warning] : []),
          ...DOMAIN_AFTER.map((line) => t(line)),
        ]
        url = healthAt(u.to)
      } else if (u.outcome === 'rolled-back') {
        heading = t('The move to {{to}} went back by itself', { to: v.to })
        subject = t('{{instance}}: the move to {{to}} went back to {{from}}', { instance: v.instance, to: v.to, from: v.from })
        paragraphs = [u.error ?? t('https://{{to}} didn’t answer in time, so Slandr went back to https://{{from}} by itself.', { to: v.to, from: v.from }), t('Control panel → Health says what to look at before trying again.')]
        url = healthAt(u.from)
      } else if (u.outcome === 'stuck' || u.outcome === 'unknown') {
        // Neither address may answer: what to try, and the commands that put the settings before back
        const goBack = domainGoBack(u.backup)
        heading = u.outcome === 'stuck' ? t('The move to {{to}} is stuck', { to: v.to }) : t('The move to {{to}} was cut off', { to: v.to })
        subject = u.outcome === 'stuck' ? t('{{instance}}: the move to {{to}} is stuck', { instance: v.instance, to: v.to }) : t('{{instance}}: the move to {{to}} was cut off', { instance: v.instance, to: v.to })
        paragraphs = [
          u.error ?? t('The move didn’t finish, and which address Slandr is on isn’t known.'),
          // (the commands as they're typed)
          t('Try https://{{to}} and https://{{from}}. If neither answers, on the machine, in the Slandr folder: {{commands}}', { to: v.to, from: v.from, commands: goBack ?? 'deploy/slandr helper status' }),
        ]
        url = healthAt(u.from)
      } else {
        heading = t('Not moved to {{to}}', { to: v.to })
        subject = t('{{instance}}: not moved to {{to}}', { instance: v.instance, to: v.to })
        paragraphs = [u.error ?? t('The move didn’t happen. Nothing changed.')]
        url = healthAt(u.from)
      }
      const { text, html } = composeEmail({
        instanceName: instance, language, heading, paragraphs,
        action: { label: u.phase === 'start' ? t('Open the Audit log') : t('Open Health'), url },
        footnote: t('Sent to the Creator whenever a move to another domain is asked for in the Control panel, and when it ends.'),
      })
      await sendEmail(fastify.db, { to: c.email, subject, text, html })
    }
  } catch (err) {
    if (!(err instanceof EmailOffError)) fastify.log.warn({ err }, 'telling the Creator about a domain change failed')
  }
}
