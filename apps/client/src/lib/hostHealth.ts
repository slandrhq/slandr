import type { HostProblem, HostServiceId, HostServiceState } from '@slandr/shared'
import i18n from 'i18next'
import { REDIS_FULL_PERCENT, tk } from '@slandr/shared'
import { known } from './known'
import { storageSize } from './bytes'

// Instance admin → Health's words (0.9.18), shared with Home's Instance health card: each service's name and what it
// does, and each problem as a headline and a line saying what to do.
//
// Outside React (0.9.20): the tables' words are marked for the catalog (tk) and translated by the functions that read
// them, with the app's i18next itself (i18n.t), when they're called; the components that draw them use the hook, so
// they're drawn again when the language changes. A service's short name stands in a sentence as a value ("{{service}}
// is stopped"): one message per state, not per service and state.

export const SERVICE_NAMES: Record<HostServiceId, string> = {
  server: tk('Slandr’s server'),
  web: tk('Web server (nginx)'),
  postgres: tk('Database (Postgres 16)'),
  redis: tk('Redis'),
  livekit: tk('Voice (LiveKit)'),
  meter: tk('Video meter'),
  caddy: tk('HTTPS (Caddy)'),
  cloudflared: tk('Tunnel (cloudflared)'),
  backup: tk('Backups'),
}

/** The short name, inside a sentence ("Voice was stopped…", "Restart the database?") */
export const SERVICE_SHORT: Record<HostServiceId, string> = {
  server: tk('the server'),
  web: tk('the web server'),
  postgres: tk('the database'),
  redis: tk('Redis'),
  livekit: tk('Voice'),
  meter: tk('the video meter'),
  caddy: tk('Caddy'),
  cloudflared: tk('the tunnel'),
  backup: tk('the backup service'),
}

/** The short name at the start of a sentence ("The database is stopped"): its own phrase, never a translation capitalized */
export const SERVICE_SUBJECT: Record<HostServiceId, string> = {
  server: tk('The server'),
  web: tk('The web server'),
  postgres: tk('The database'),
  redis: tk('Redis'),
  livekit: tk('Voice'),
  meter: tk('The video meter'),
  caddy: tk('Caddy'),
  cloudflared: tk('The tunnel'),
  backup: tk('The backup service'),
}

/** The bare name, on a button ("Restart database"): its own phrase, never a translation with its article cut */
export const SERVICE_BARE: Record<HostServiceId, string> = {
  server: tk('server'),
  web: tk('web server'),
  postgres: tk('database'),
  redis: tk('Redis'),
  livekit: tk('Voice'),
  meter: tk('video meter'),
  caddy: tk('Caddy'),
  cloudflared: tk('tunnel'),
  backup: tk('backup service'),
}

/** The name a tab of Recent errors goes by */
export const SERVICE_TABS: Record<HostServiceId, string> = {
  server: tk('Slandr’s server'),
  web: tk('Web server'),
  postgres: tk('Postgres'),
  redis: tk('Redis'),
  livekit: tk('LiveKit'),
  meter: tk('Video meter'),
  caddy: tk('Caddy'),
  cloudflared: tk('Tunnel'),
  backup: tk('Backups'),
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// A service newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20) goes by its id
export const serviceName = (id: string) => i18n.t(known(SERVICE_NAMES, id, id))
export const serviceShort = (id: string) => i18n.t(known(SERVICE_SHORT, id, id))
export const serviceTab = (id: string) => i18n.t(known(SERVICE_TABS, id, id))
export const serviceSubject = (id: string) => i18n.t(known(SERVICE_SUBJECT, id, cap(id)))
export const serviceBare = (id: string) => i18n.t(known(SERVICE_BARE, id, id))

/** A service's state in a word, and its tone */
export const STATE_WORDS: Record<HostServiceState, [string, 'ok' | 'warn' | 'danger' | 'plain']> = {
  running: [tk('Running'), 'ok'], answers: [tk('Answers'), 'ok'], slow: [tk('Slow'), 'warn'], unhealthy: [tk('Not answering'), 'warn'],
  oom: [tk('Out of memory'), 'danger'], stopped: [tk('Stopped'), 'danger'], 'no-answer': [tk('No answer'), 'danger'],
}
/** …and a state newer than this app, in its own word, plainly (0.9.20) */
export const stateWords = (state: string): [string, 'ok' | 'warn' | 'danger' | 'plain'] => {
  const [word, tone] = known(STATE_WORDS, state, [cap(state.replace(/-/g, ' ')), 'plain'])
  return [i18n.t(word), tone]
}

// The server's memory in the docs (0.10.2): what the limit is, raising it, and when raising it doesn't help
const MEMORY_DOCS = 'https://docs.slandr.dev/self-hosting/troubleshooting#the-servers-memory'

/**
 * What to do about the server near its memory limit (0.10.2). The server says what would help: how the limit is
 * raised where it runs, with the next size up, or that the machine itself is short. A server before 0.10.2 says
 * neither (this app can be newer than its server: the desktop app carries its own), and keeps the sentence it had,
 * which names what its compose file reads; SERVER_MEMORY would do nothing there.
 */
function serverMemoryLine(p: Extract<HostProblem, { kind: 'memory' }>): string | null {
  const t = i18n.t.bind(i18n)
  if (typeof p.limit !== 'number') return null
  const limit = storageSize(p.limit)
  if (p.machine) {
    return t('Docker stops it at its limit, {{limit}}. Restarting the server frees what it holds for now. A higher limit wouldn’t help yet: the machine has only {{free}} of its {{total}} available, so give the machine more memory first.', { limit, free: storageSize(p.machine.available), total: storageSize(p.machine.total) })
  }
  if (!p.raise) return null
  // (a size is the setting's own text, "1g": never translated)
  const size = p.raise.to
  if (p.raise.how === 'deploy' && size) return t('Docker stops it at its limit, {{limit}}. Restarting the server frees what it holds for now. To give it more, set SERVER_MEMORY={{size}} in deploy/.env, then run deploy/update.sh --no-pull on the machine.', { limit, size })
  if (p.raise.how === 'platform' && size) return t('Docker stops it at its limit, {{limit}}. Restarting the server frees what it holds for now. To give it more, set SERVER_MEMORY={{size}} in your platform’s environment settings and deploy again.', { limit, size })
  // Elsewhere, a way of raising it newer than this app, or no size above it to name
  return t('Docker stops it at its limit, {{limit}}. Restarting the server frees what it holds for now. To give it more, raise the server container’s memory limit where it was set.', { limit })
}

/** A problem as Health's summary and Home say it: a headline, what to do, and for some a page of the docs to link after it. */
export function problemWords(p: HostProblem): { title: string; line: string; tone: 'danger' | 'warn'; link?: { label: string; url: string } } {
  const t = i18n.t.bind(i18n)
  switch (p.kind) {
    case 'service': {
      const who = serviceSubject(p.service)
      const voice = p.service === 'livekit'
      switch (p.state) {
        case 'oom':
          return { tone: 'danger', title: t('{{service}} was stopped for using too much memory', { service: who }), line: voice ? t('Calls dropped. Raise its limit in deploy/.env (LIVEKIT_MEMORY), or lower the call sizes in Voice and video.')
            // The server's limit is SERVER_MEMORY since 0.10.2 (read N5), as deploy/slandr doctor's line says
            : p.service === 'server' ? t('Docker stopped it at its limit. Recent errors may say what it was doing; its limit is SERVER_MEMORY in deploy/.env.')
              : t('Docker stopped it at its limit. Recent errors may say what it was doing; its limit is mem_limit in deploy/compose.yml.') }
        case 'stopped':
          return { tone: 'danger', title: t('{{service}} is stopped', { service: who }), line: voice ? t('Nobody can start or join a call. Restart it below; if it stops again, Recent errors says why.') : t('Restart it below; if it stops again, Recent errors says why.') }
        case 'no-answer':
          return { tone: 'danger', title: t('{{service}} isn’t answering', { service: who }), line: p.service === 'backup' ? t('Nothing backs up until it’s back. On the machine: deploy/slandr status.') : t('The server can’t reach it. A restart usually brings it back; Recent errors may say why.') }
        case 'unhealthy':
          return { tone: 'warn', title: t('{{service}} isn’t answering its health check', { service: who }), line: voice ? t('Calls may fail to start. A restart usually brings it back; Recent errors may say why.') : t('Docker says it’s running but failing its own check. A restart usually brings it back.') }
        case 'slow':
          return { tone: 'warn', title: t('{{service}} is slow to answer', { service: who }), line: t('It answered the server, but took over a second and a half. The machine may be short of memory or busy.') }
      }
      break
    }
    case 'certificate': {
      // Caddy's (Let's Encrypt, renewed by itself) or whatever is in front of Slandr (your proxy, your tunnel)
      const caddy = p.by === 'caddy'
      const domain = p.domain
      const fix = caddy ? t('Recent errors for Caddy says why Let’s Encrypt didn’t give it one.') : t('It’s the proxy or tunnel in front of Slandr that hands it out: look there.')
      // (sentences that ran on into the fix are whole messages, the fix's words in them)
      if (p.missing) return { tone: 'danger', title: t('No certificate for {{domain}} yet', { domain }), line: caddy ? t('Caddy answers but has none to hand out. Check that {{domain}} points to this machine and that ports 80 and 443 reach it; Recent errors for Caddy says why Let’s Encrypt didn’t give it one.', { domain }) : fix }
      if (p.untrusted) {
        // Why, as a sentence of its own, then the fix's
        const why = /SELF_SIGNED/.test(p.untrusted) ? t('It’s self-signed.')
          : /ALTNAME|HOSTNAME/.test(p.untrusted) ? t('It’s for another name than {{domain}}.', { domain })
            : /EXPIRED/.test(p.untrusted) ? t('It has run out.')
              : t('Its issuer isn’t one browsers know (Let’s Encrypt’s staging, say) or its chain is broken.')
        return { tone: 'danger', title: t('Browsers won’t trust the certificate for {{domain}}', { domain }), line: `${why} ${fix}` }
      }
      if (p.daysLeft !== null && p.daysLeft < 0) return { tone: 'danger', title: t('The certificate for {{domain}} has run out', { domain }), line: caddy ? t('Browsers refuse the site. Caddy renews it by itself when it can reach Let’s Encrypt: Recent errors for Caddy says why Let’s Encrypt didn’t give it one.') : t('Browsers refuse the site. It’s the proxy or tunnel in front of Slandr that hands it out: look there.') }
      return { tone: 'warn', title: t('The certificate for {{domain}} ends in {{count}} days', { domain, count: p.daysLeft ?? 0, defaultValue_one: 'The certificate for {{domain}} ends in {{count}} day' }), line: caddy ? t('Caddy renews it 30 days before it ends, so it’s been failing to. Recent errors for Caddy says why.') : t('Renewing it is for the proxy or tunnel in front of Slandr: look there.') }
    }
    case 'memory':
      // Redis near its maxmemory (0.10.0, F7): full, it refuses what it would store, and each server process counts the rate limits itself
      if (p.of === 'redis') {
        return p.percent >= REDIS_FULL_PERCENT
          ? { tone: 'danger', title: t('Redis is full'), line: t('It refuses anything new: each server process counts the rate limits itself meanwhile, sign-ups, password and 2FA checks are refused for now, and new webhook calls may not be sent. Most of what it holds runs out by itself within a day; REDIS_MAXMEMORY in deploy/.env raises its limit.') }
          : { tone: 'warn', title: t('Redis is {{percent}}% full', { percent: p.percent }), line: t('At its limit it refuses anything new, and sign-ups, password and 2FA checks are refused until it has room. Most of what it holds runs out by itself within a day; REDIS_MAXMEMORY in deploy/.env raises its limit.') }
      }
      if (p.of === 'machine') return { tone: 'warn', title: t('The machine’s memory is {{percent}}% used', { percent: p.percent }), line: t('Services may be stopped for want of it. Lower the call sizes in Voice and video, or give the machine more.') }
      {
        const line = serverMemoryLine(p)
        const title = t('Slandr’s server is at {{percent}}% of its memory limit', { percent: p.percent })
        return line
          ? { tone: 'warn', title, line, link: { label: t('More about the server’s memory'), url: MEMORY_DOCS } }
          : { tone: 'warn', title, line: t('Docker stops it at its limit. Restarting it frees what it holds; mem_limit in deploy/compose.yml raises it.') }
      }
    case 'database-role':
      return p.step === 'superuser'
        ? { tone: 'danger', title: t('Slandr’s server connects to Postgres as its superuser'), line: t('Slandr’s own database role couldn’t be made at the last start. On the machine, deploy/update.sh --no-pull tries again and says why.') }
        : { tone: 'warn', title: t('Slandr’s own database role couldn’t be checked at the last start'), line: t('The server connects as it with the password it had. On the machine, deploy/update.sh --no-pull tries again and says why.') }
    case 'helper':
      return { tone: 'warn', title: t('The helper on the machine stopped answering'), line: t('Restarting services, their logs and the checks wait for it. On the machine: deploy/slandr helper status.') }
    case 'check':
      return { tone: 'danger', title: t('deploy/slandr doctor found a problem'), line: p.text }
    case 'video-meter':
      return { tone: 'warn', title: t('The video meter isn’t answering'), line: t('What calls’ video really sends isn’t being checked; what each camera claims still is. On the machine, deploy/slandr status says whether it runs; Restart on its row in Health starts it again.') }
    case 'video-service':
      return { tone: 'danger', title: t('The video service isn’t answering'), line: t('Videos are refused until it does: ffmpeg runs there, as a user of its own with no network. On the machine, deploy/slandr status says whether it’s running, and deploy/update.sh --no-pull starts it again.') }
    case 'earlier-secret':
      return { tone: 'warn', title: t('Values still under an earlier secret: {{count}}', { count: p.count }), line: t('The server writes them again under BETTER_AUTH_SECRET as it starts, and couldn’t for these. Restart the server to try again; Recent errors says why. deploy/slandr rotate-secret --finish waits until this is 0.') }
  }
  return { tone: 'warn', title: t('Something needs a look'), line: t('Control panel → Health') }
}
