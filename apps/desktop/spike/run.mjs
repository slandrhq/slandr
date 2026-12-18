// Runs the spike: the app in self-test mode as one account and the Chromium
// peer as another, in the same voice channel, for N minutes. The report and
// screenshots land in the output directory.
//
//   pnpm --filter desktop spike -- --email A --password P --peer-email B --peer-password P \
//     --server ID --channel ID [--minutes 1] [--instance http://localhost:5173] [--out spike/out]
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => a.startsWith('--') ? [a.slice(2), all[i + 1]] : null).filter(Boolean))
for (const need of ['email', 'password', 'peer-email', 'peer-password', 'server', 'channel']) if (!args[need]) { console.error(`--${need} is required`); process.exit(2) }
const minutes = args.minutes ?? '1'
const instance = args.instance ?? 'http://localhost:5173'
const out = path.resolve(args.out ?? path.join(here, 'out', new Date().toISOString().replace(/[:.]/g, '-')))

const peer = spawn(process.execPath, [path.join(here, 'peer.mjs'), args['peer-email'], args['peer-password'], args.server, args.channel, String(Number(minutes) + 0.5), instance], { stdio: ['ignore', 'pipe', 'inherit'] })
peer.stdout.on('data', (d) => process.stdout.write(String(d).replace(/^/gm, 'peer  ')))

const electron = (await import('electron')).default
const appProcess = spawn(electron, [path.join(here, '..')], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, SLANDR_INSTANCE: instance, SLANDR_SPIKE_OUT: out, SLANDR_SPIKE_EMAIL: args.email, SLANDR_SPIKE_PASSWORD: args.password, SLANDR_SPIKE_SERVER: args.server, SLANDR_SPIKE_CHANNEL: args.channel, SLANDR_SPIKE_MINUTES: minutes },
})
appProcess.stdout.on('data', (d) => process.stdout.write(String(d).replace(/^/gm, 'app   ')))
appProcess.stderr.on('data', (d) => { const s = String(d); if (!/libEGL|MESA|VMware|dri2|GPU process|viz\.|gbm_wrapper|Fontconfig/.test(s)) process.stderr.write(s.replace(/^/gm, 'app!  ')) })
appProcess.on('exit', (code) => console.log(`app exited ${code}; report in ${out}`))
peer.on('exit', (code) => console.log(`peer exited ${code}`))
