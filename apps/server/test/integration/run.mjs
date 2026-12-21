// Runs the integration suites against the dev server.
//   node apps/server/test/integration/run.mjs              all suites, one after another (CI)
//   node apps/server/test/integration/run.mjs invites ...  just those (names by their start; a name ending .test or
//                 .test.mjs is that suite alone: browser-video-meter.test, not -takedown and -watch beside it)
//   node apps/server/test/integration/run.mjs -v           full output
// Faster, for a release (0.9.17, 0.9.18):
//   --release     the browser suites, each engine its own job, four at a time, the long ones in
//                 parts, failures tried again alone: what a release runs here (CI runs the API suites)
//   -j 8          up to 8 jobs at once; a suite that changes or counts what the whole instance shares
//                 runs alone afterwards, with nothing beside it (see PATTERNS below)
//   --bj 4        at most 4 browser jobs at once (default: the smaller of -j and 4; memory is the limit)
//   --engines     a browser suite once per engine (BROWSERS=chromium, firefox, webkit), each a job
//   --browser     only the browser suites (browser*.test.mjs); --api only the others
//   --retry       a job that failed beside others runs again alone at the end: passing then, it was
//                 the company (load, or a clash to put in ALONE), and the run counts the second answer
//   --build       every browser suite against a production build of the client at 4173, not Vite's dev server
//   --timeout 20  stop a job after 20 minutes and count it as failed
//   --plan        say what would run, in parts, alone or beside others, longest first; run nothing
//   --languages en-XA,es   (0.9.20) browser-languages once per language and width, and browser-display-clip and
//                 browser-fit-names once more per language (APP_LANG); RELEASE_LANGUAGES below with --release
// A batch check (0.9.21): about an hour of the browser suites instead of the whole run's four, every suite still run
// at least once every four batch checks. A full --release run stays before every release, and once in the middle of a
// long one.
//   --batch <ref>    --changed <ref>, the smoke set and --rotate together, each suite once, -j 4 and failures tried
//                    again alone as --release does; the summary says why each suite was chosen
//   --changed <ref>  the browser suites the change since <ref> touches (git diff and the files git doesn't keep), in
//                    every engine: a client or package file selects the suites that ran it, a file under
//                    apps/server/src/routes/<folder>/ the suites that called that folder's routes, a browser suite
//                    itself; a file most suites load (the app shell; WIDE_SHARE in select.mjs), the rest of the server,
//                    and helpers.mjs are wide: they select nothing and are listed, the smoke set and rotation cover
//                    them; words (locales) and scripts select nothing (CI checks them), nor do docs and deploy files
//   --rotate         the next of four fixed groups of the other browser suites (balanced by .run-times.json), in
//                    Chromium; the place is kept in .suite-rotation.json (not in git). Delete it to make new groups.
//   --record <dir>   the chosen suites with record.mjs loaded, each job's file in <dir>, then folded into
//                    .suite-map.json (not in git): each suite's and engine's client files and API routes, with when
//                    and at which commit, and in Chromium which of those files ran (JS coverage), which is what
//                    --changed goes by (what loaded, for a suite with no Chromium recording). What --changed reads: record the whole map now and then (`--record <dir>
//                    --engines -j 4 --browser`), and a suite again when it changes a lot
// SMOKE (below) runs in every batch check, in Chromium: signing up and in, a channel's chat, Home, Instance admin, a phone.
// With --plan, any of these says what it would run and why, and runs nothing.
// Each job's time is kept in .run-times.json (not in git): the slowest start first next time, and
// the ten slowest are listed at the end. With -j over 1, a long suite in SHARDS runs in parts, a
// suite in NEEDS gets what it needs first (a production build of the client, served at 4173), and
// what /api/instance says is compared before and after, so a suite that left a setting changed shows.
// Needs `pnpm dev:server` and the Docker services; for every suite, the server in a restart loop
// (browser-sign-in and sign-in-providers save a provider, which makes it exit): the runner waits
// a minute for /health before each job and stops the run, saying so, if it doesn't come back.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { choose, fold, oldest, routeTable, rotation, GROUPS } from './select.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(dir, '../../../..')
const API = process.env.API_URL ?? 'http://localhost:3000'
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : fallback
}
const text = (name) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith('-') ? args[i + 1] : undefined
}
for (const name of ['--batch', '--changed', '--record']) {
  if (flag(name) && !text(name)) {
    console.error(`${name} needs ${name === '--record' ? 'a folder for the recordings' : 'a commit or branch to compare with'}: ${name} ${name === '--record' ? '<dir>' : '<ref>'}`)
    process.exit(2)
  }
}
// A batch check's parts (0.9.21): what changed since a ref, the smoke set, a rotation group
const batchRef = text('--batch')
const changedRef = batchRef ?? text('--changed')
const rotate = batchRef !== undefined || flag('--rotate')
const selecting = changedRef !== undefined || rotate
const recordDir = text('--record') && path.resolve(text('--record'))
const release = flag('--release')
const verbose = flag('-v')
const plan = flag('--plan')
const jobs = Math.max(1, value('-j', release || selecting ? 4 : 1))
const browserJobs = Math.max(1, value('--bj', Math.min(jobs, 4)))
const engines = release || flag('--engines')
const onlyBrowser = release || selecting || flag('--browser')
const onlyApi = flag('--api')
const retry = release || selecting || flag('--retry')
// Every browser suite against the production build at 4173 (the dev server, unbundled, slowed four browsers to timeouts)
const build = flag('--build')
const timeoutMin = value('--timeout', 0)
const parallel = jobs > 1
// The app's languages (0.9.20): which ones the language jobs run in. --release runs RELEASE_LANGUAGES; until the
// phrases have moved (0.9.20's batches M1 to M9) the pseudo-language's run fails everywhere, so it joins the release
// run once they have, and each translated language once it's in.
const RELEASE_LANGUAGES = []
const languagesAt = args.indexOf('--languages')
const languages = languagesAt >= 0 ? (args[languagesAt + 1] ?? '').split(',').map((l) => l.trim()).filter(Boolean) : release ? RELEASE_LANGUAGES : []
const valued = new Set(['-j', '--bj', '--timeout', '--languages', '--batch', '--changed', '--record'])
const wanted = args.filter((a, i) => !a.startsWith('-') && !valued.has(args[i - 1]))
if (selecting && wanted.length) {
  console.error('--batch, --changed and --rotate choose the suites themselves: leave the names out (or run those names on their own)')
  process.exit(2)
}

const isBrowser = (file) => file.startsWith('browser')
// A name picks the suites it starts, or one alone when it ends .test or .test.mjs (read round 4: browser-video-meter
// also picked browser-video-meter-watch, which fails by design under VIDEO_METER=on)
const picks = (file, name) => (name.endsWith('.test.mjs') ? file === name : name.endsWith('.test') ? file === `${name}.mjs` : file.startsWith(name))
// The suites that run once more per language (APP_LANG), and the one that runs only in them (browser-languages: in
// English it has nothing to find), unless named
const IN_LANGUAGES = new Set(['browser-languages.test.mjs', 'browser-display-clip.test.mjs', 'browser-fit-names.test.mjs'])
const ONLY_IN_LANGUAGES = 'browser-languages.test.mjs'
// Encrypted messages' browser suites, parked until encryption returns (1.0.0 ships without it): a checkout that still
// holds them (they're local files) never runs them, and the run says so once. Kept in history beside the code.
const PARKED = new Set([
  'browser-e2ee.test.mjs', 'browser-e2ee-files.test.mjs', 'browser-e2ee-format.test.mjs', 'browser-e2ee-group.test.mjs',
  'browser-e2ee-off.test.mjs', 'browser-e2ee-attacker-devices.test.mjs', 'browser-e2ee-attacker-messages.test.mjs',
  'browser-e2ee-attacker-protocol.test.mjs', 'browser-dm-calls-e2ee.test.mjs', 'browser-devices.test.mjs',
])
const parkedHere = readdirSync(dir).filter((f) => PARKED.has(f))
if (parkedHere.length) console.log(`(parked until encryption returns, not run: ${parkedHere.map((f) => f.replace('.test.mjs', '')).join(', ')})`)
const everySuite = readdirSync(dir).filter((f) => f.endsWith('.test.mjs') && !PARKED.has(f)).sort()
let suites = everySuite
  .filter((f) => wanted.length === 0 || wanted.some((w) => picks(f, w)))
  .filter((f) => f !== ONLY_IN_LANGUAGES || languages.length > 0 || wanted.some((w) => picks(f, w)))
  .filter((f) => (onlyBrowser ? isBrowser(f) : onlyApi ? !isBrowser(f) : true))
  .sort()
const source = (file) => readFileSync(path.join(dir, file), 'utf8')

// ------------------------------------------------------------------
// Alone: a suite that changes what every suite shares (the instance's settings, email, sign-in
// providers, its About, themes for everyone, the mail and reset limits, LiveKit's container) or
// counts a list every suite adds to (Instance admin's users and servers, the audit log, Find a
// server) can't run beside others. Found in each suite's own code, so a new suite is placed without
// anyone remembering to; ALONE and BESIDE correct what the patterns get wrong.
// ------------------------------------------------------------------
/** helpers.mjs' functions that name the restart channel, as a pattern for a call to one (none today). */
function restartsVia() {
  const text = source('helpers.mjs')
  const names = [...text.matchAll(/^export (?:async )?function (\w+)[^]*?(?=^export |(?![^]))/gm)].filter((m) => /\bRESTART_CHANNEL\b/.test(m[0])).map((m) => m[1])
  return names.length ? [[new RegExp(`\\b(${names.join('|')})\\(`), 'restarts the API under test (through a helper)']] : []
}
const PATTERNS = [
  // The instance's own tables, written straight to the database
  [/\b(update|insert\s+into|delete\s+from|truncate)\s+"?(instance_settings|instance_themes|sign_in\w*|oidc\w*|mail_server\w*|auth_provider\w*)/i, 'writes an instance table'],
  // The instance's settings changed through the API: its root, About, email, sign-in, safety, themes, Find a server,
  // and (0.9.18) its storage, backups and host; (0.9.19) the instance's badges, which every card and the Users page show;
  // (0.9.20) how the Host role spreads, which every sign-up reads.
  // (One account, one server, a role or an invite of the suite's own, under /api/instance/users/<id> and the like, is its own.)
  [/['"`](PUT|PATCH|POST|DELETE)['"`]\s*,\s*[`'"]\/api\/instance(\/(about|email|sign-in|safety|themes|public-servers|version|storage|backups|host|badges|hosting)\b[^`'"]*)?[`'"?]/, 'changes instance settings'],
  // Lists of the whole instance, read and counted (one item of them by its id is the suite's own)
  [/\/api\/instance\/(users|servers|audit|reports|call-reports|public-servers)(\?[^`'"]*)?[`'"]/, 'reads an instance-wide list'],
  [/\/api\/public-servers/, 'reads Find a server'],
  // The same lists in a browser: Instance admin's Users (its Search people box) and Servers pages, where every
  // job's people and servers show (browser-phones' engines found each other's Milo Member there)
  [/Search people|\/admin\/(users|servers)\b/, "reads the Control panel's people or servers"],
  // Shared helpers that take over email, sign-in or the limits for everyone
  [/\b(takeOverEmail|restoreEmail|emailOn|emailOff|startMailTrap|startMockOidc|clearResetLimits|clearMailLimits)\(/, 'takes over email, sign-in or limits'],
  // A Creator of the suite's own (0.9.18): the instance has one, and backups, the host and the Creator's room are theirs
  [/set\s+role\s*=\s*'creator'/i, 'makes a Creator'],
  // The disk's free space faked, or a write made to run out of room (lib/storage.ts): every upload on the instance hears it
  [/slandr:test:storage-/, 'fakes a full disk'],
  // A container restarted, stopped or slowed (LiveKit's, the calls harness's), or the harness's fixed ports
  [/docker\s+(compose\s+)?(restart|stop|kill|pause)\b|LIVEKIT_CONTAINER|netem|calls\/harness/, 'restarts or slows a container'],
  // The API under test restarted on purpose (0.10.0, K3 fix 1: video-queue and stored-secrets did it beside others, and
  // every suite asking at that moment crashed on a refused connection): a suite naming the restart channel, or calling
  // a helper of helpers.mjs that names it (restartsVia, above)
  [/\bRESTART_CHANNEL\b/, 'restarts the API under test'],
  ...restartsVia(),
]
// Alone whatever the patterns say (with why)
const ALONE = {
  // (1.0.1) deletions take turns on the whole instance, so beside another suite's big one a deletion is answered 202 and goes on
  'channel-deletion-races.test.mjs': 'counts what its deletions left as soon as they answer',
  'first-run.test.mjs': 'the first-run setup',
  'server-import.test.mjs': 'counts every account on the instance ("no accounts were made")',
  'redis-instances.test.mjs': 'restarts the API under test (and starts a second one beside it)',
  'plugins.test.mjs': 'restarts the API under test (the test plugin’s lifecycle.onClose)',
  'bot-reconnect.test.mjs': 'restarts the API under test (a bot comes back by itself)',
  // (0.10.0, K3) its cast makes a Creator of its own (cast.mjs, not the suite's text, so the patterns miss it)
  'access-matrix.test.mjs': 'asks every instance route as every member of its cast, a Creator of its own among them; a missing guard would change what other suites share',
  'mass-assignment.test.mjs': 'its cast makes a Creator and an instance role, and it counts every instance role before and after each write',
  // (1.0.1) the instance's slow mode locked for every server for a moment, and other requests timed while a failure is logged
  'odd-requests.test.mjs': 'locks a setting on every server, and times how long other requests wait',
  // (0.10.0, S123) the limits' counts cleared, and this machine's live connections counted to their most
  'trust-proxy.test.mjs': 'clears every limit\'s counts and fills this address\'s live connections for the minute',
}
// Beside others whatever the patterns say (with why)
const BESIDE = {
  'safety.test.mjs': 'finds its own reports in the queue by id',
}

// Never split by engine (one job, its engines one after another in one process), with why
const ONE_PROCESS = {
  'browser-calls-net.test.mjs': 'starts and stops its own call harness; WebKit split off alone never gets the call controls',
  'browser-calls-reconnect.test.mjs': 'the same harness',
}

// A suite that runs alone whose own jobs (engines, parts) may still run side by side in the alone phase, each
// making the same change and none putting it back while the others run (with why)
const TOGETHER = {
  'browser-display-clip.test.mjs': 'every part turns Find a server on, and none turns it off when run with a RUN_TAG',
}

// The long suites in parts, side by side (with -j over 1): each part's settings, and SHARD_KEY. The part
// is in its RUN_TAG, so each part's accounts are its own.
const SHARDS = {
  // Each theme at phone widths and at wide ones: an engine's whole run was 45 to 96 minutes in one job
  'browser-fit-names.test.mjs': ['light', 'vice', 'greenbar'].flatMap((t) => [
    { key: `${t}-phone`, env: { THEMES: t, WIDTHS: '360,390,430' } },
    { key: `${t}-wide`, env: { THEMES: t, WIDTHS: '1440,1080' } },
  ]),
  // a prefix of its own too: it ends by counting every account under its prefix, to prove it left none
  // About 22 places × its themes × two views at ~9 s each: an engine's whole run is near 40 minutes
  'browser-display-clip.test.mjs': [['vice', 'arcade'], ['grid', 'midnight'], ['light', 'dark']].map((t) => ({ key: t.join('-'), env: { THEMES: t.join(',') } })),
  'browser-a11y.test.mjs': ['light', 'dark', 'midnight'].map((t) => ({ key: t, env: { THEMES: t, A11Y_PREFIX: `it-a11y-${t}` } })),
  // (0.9.20) About 70 places in a language: a phone's width, and a tall portrait screen with a computer's
  'browser-languages.test.mjs': [{ key: 'phone', env: { SIZES: 'phone' } }, { key: 'wide', env: { SIZES: 'portrait,desktop' } }],
}

// What a suite needs before it runs (with -j over 1; one after another, set it up by hand as its file says)
const PREVIEW_PORT = 4173
const NEEDS = {
  // A production build, served at 4173 with the dev server's proxies, presenting the dev origin to the API
  // (as a real deployment's one address does), so its service worker is the build's
  'browser-installed-app.test.mjs': 'build',
}

function placement(file) {
  if (ALONE[file]) return { alone: true, why: ALONE[file] }
  if (BESIDE[file]) return { alone: false, why: BESIDE[file] }
  const src = source(file)
  for (const [re, why] of PATTERNS) if (re.test(src)) return { alone: true, why }
  return { alone: false, why: '' }
}
// A browser suite honours BROWSERS when it reads it; one that doesn't (Chromium only) runs once.
// A browser suite that opens the app where APP_URL says (the calls suites open their own harness's proxy instead)
const takesAppUrl = (file) => isBrowser(file) && source(file).includes('process.env.APP_URL')
const takesEngines = (file) => isBrowser(file) && !ONE_PROCESS[file] && source(file).includes('process.env.BROWSERS')
// One that reads BROWSERS, split or not (a ONE_PROCESS suite in Chromium alone is one job with BROWSERS=chromium)
const readsBrowsers = (file) => isBrowser(file) && source(file).includes('process.env.BROWSERS')

const timesFile = path.join(dir, '.run-times.json')
let times = {}
try { times = JSON.parse(readFileSync(timesFile, 'utf8')) } catch { /* none yet */ }

// ------------------------------------------------------------------
// A batch check's choice (0.9.21): what changed since a ref, the smoke set and a rotation group, each suite once
// (see the top of this file; the choosing itself is in select.mjs)
// ------------------------------------------------------------------
// In every batch check, in Chromium: the app's main ways through, short ones (with what each covers)
const SMOKE = {
  'browser.test.mjs': "signing up from invite links, a server made, joined, a channel's chat live between two people, a reload",
  'browser-sign-in.test.mjs': 'signing in: two-factor, a backup code, a sign-in provider',
  'browser-format.test.mjs': 'writing in a channel and a direct message: the composer and what messages show',
  'browser-home-cards.test.mjs': "Home's cards, the dashboard",
  'browser-admin.test.mjs': 'Control panel: Users, Roles, the Audit log, Servers',
  'browser-phones.test.mjs': 'a phone: Server settings, the Control panel and Home',
}
const mapFile = path.join(dir, '.suite-map.json')
const rotationFile = path.join(dir, '.suite-rotation.json')
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' })
const lines = (out) => (out ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
// Where this folder sits in the repo, as git names its files
const HERE = 'apps/server/test/integration'
// What changed since `ref`: git's difference to it (committed or not), the files git hasn't been told about, and the
// browser suites (not in git) written since its commit
function changedSince(ref) {
  const diff = git('diff', '--name-only', '--no-renames', ref)
  if (diff.status !== 0) {
    console.error(`git couldn't compare with ${ref}: ${(diff.stderr ?? '').trim()}`)
    process.exit(2)
  }
  const since = Number(git('log', '-1', '--format=%ct', ref).stdout.trim()) * 1000
  const written = since ? everySuite.filter(isBrowser).filter((f) => { try { return statSync(path.join(dir, f)).mtimeMs > since } catch { return false } }) : []
  return [...new Set([...lines(diff.stdout), ...lines(git('ls-files', '--others', '--exclude-standard').stdout), ...written.map((f) => `${HERE}/${f}`)])]
}
// A suite's time in Chromium, what the rotation balances: its parts' together, else its Chromium job's, else its one
// job's (a third of it for a suite that runs every engine there), else the middle of the others'
const knownTimes = Object.entries(times).filter(([k]) => /:chromium$/.test(k)).map(([, ms]) => ms).sort((a, b) => a - b)
const middleTime = knownTimes[Math.floor(knownTimes.length / 2)] ?? 30000
function chromiumTime(file) {
  const parts = (SHARDS[file] ?? []).reduce((t, s) => t + (times[`${file}:chromium:${s.key}`] ?? times[`${file}:${s.key}`] ?? 0), 0)
  return parts || times[`${file}:chromium`] || (times[file] ?? 0) / (takesEngines(file) ? 3 : 1) || middleTime
}
// file → { all (every engine, else Chromium alone), why }
let picked = null
let choice = null
let turn = null
if (selecting) {
  picked = new Map()
  const add = (file, why, all = false) => {
    const p = picked.get(file) ?? picked.set(file, { all: false, why: [] }).get(file)
    p.all ||= all
    p.why.push(why)
  }
  const browserSuites = everySuite.filter(isBrowser)
  if (changedRef !== undefined) {
    const map = readJson(mapFile)
    choice = { ...choose({ map, changed: changedSince(changedRef), suites: browserSuites, routes: routeTable(repo) }), map }
    for (const [file, why] of choice.picked) add(file, `changed (${why[0]}${why.length > 1 ? `, and ${why.length - 1} more` : ''})`, true)
  }
  if (batchRef !== undefined) for (const file of Object.keys(SMOKE)) if (browserSuites.includes(file)) add(file, 'smoke')
  if (rotate) {
    turn = rotation(browserSuites.filter((f) => !SMOKE[f] && f !== ONLY_IN_LANGUAGES), chromiumTime, readJson(rotationFile))
    for (const file of turn.groups[turn.next]) add(file, `rotation group ${turn.next + 1} of ${GROUPS}`)
  }
  // (browser-languages has nothing to find in English)
  if (!languages.length) picked.delete(ONLY_IN_LANGUAGES)
  suites = [...picked.keys()].sort()
}
const shortList = (files, most = 6) => `${files.slice(0, most).join(', ')}${files.length > most ? `, and ${files.length - most} more` : ''}`
function tellChoice() {
  if (!picked) return
  console.log(`Chosen${changedRef !== undefined ? ` (changes since ${changedRef})` : ''}: ${suites.length} suites`)
  for (const file of suites) {
    const p = picked.get(file)
    console.log(`  ${file.replace('.test.mjs', '').padEnd(34)} ${(p.all ? 'every engine' : 'Chromium').padEnd(13)} ${p.why.join('; ')}`)
  }
  if (choice) {
    const old = oldest(choice.map)
    if (!choice.mapSuites) console.log(`\nNo suite map yet (.suite-map.json): every change counts as wide. Make one with --record <dir> (see the top of this file).`)
    else console.log(`\nThe map: ${choice.mapSuites} suites, the oldest recorded ${old?.recorded?.slice(0, 10) ?? 'on an unknown day'} at ${old?.commit?.slice(0, 8) ?? 'an unknown commit'}`)
    if (choice.unknown.length) console.log(`The map is older than the change: it doesn't know ${choice.unknown.length} of its files (${shortList(choice.unknown, 4)}); record again (--record) when that matters`)
    if (choice.wide.length) {
      console.log(`Wide, covered by the smoke set and the rotation (${choice.wide.length}):`)
      for (const [file, why] of choice.wide.slice(0, 15)) console.log(`  ${file}  (${why})`)
      if (choice.wide.length > 15) console.log(`  and ${choice.wide.length - 15} more`)
    }
    if (choice.quiet.length) console.log(`No browser suite runs, loads or calls these (${choice.quiet.length}): ${shortList(choice.quiet.map(([f]) => f), 4)}`)
    if (choice.ignored.length) console.log(`Not what the browser suites run (${choice.ignored.length}: docs, locales, scripts, deploy, the API suites): ${shortList(choice.ignored.map(([f]) => f), 4)}`)
  }
  if (turn) console.log(`Rotation: group ${turn.next + 1} of ${GROUPS} (${turn.groups[turn.next].length} suites, about ${clock(turn.load[turn.next])} in Chromium); group ${((turn.next + 1) % GROUPS) + 1} next time`)
  console.log('')
}

const ALL_ENGINES = ['chromium', 'firefox', 'webkit']
const list = []
for (const file of suites) {
  const where = placement(file)
  // Chosen for a batch check: what changed in every engine, the smoke set and the rotation in Chromium (--engines: all
  // of them in every engine)
  const pick = picked?.get(file)
  const engineList = pick && !engines
    ? (pick.all ? (takesEngines(file) ? ALL_ENGINES : [null]) : (readsBrowsers(file) ? ['chromium'] : [null]))
    : engines && takesEngines(file) ? ALL_ENGINES : [null]
  const shards = parallel && SHARDS[file] ? SHARDS[file] : [null]
  // Once in English (browser-languages never), and once per language asked for, each its own part (APP_LANG in the key,
  // so in RUN_TAG: each language's accounts its own)
  const inLanguages = IN_LANGUAGES.has(file) ? languages : []
  const parts = [
    ...(file === ONLY_IN_LANGUAGES && languages.length ? [] : shards),
    ...inLanguages.flatMap((lang) => shards.map((s) => ({ key: [lang.toLowerCase(), s?.key].filter(Boolean).join('-'), env: { ...s?.env, APP_LANG: lang } }))),
  ]
  for (const engine of engineList) {
    for (const shard of parts) {
      const key = [file, engine, shard?.key].filter(Boolean).join(':')
      const guess = (times[[file, engine].filter(Boolean).join(':')] ?? (engine ? (times[file] ?? 0) / 3 : 0)) / (shard ? parts.length : 1)
      const need = parallel ? (NEEDS[file] ?? (build && takesAppUrl(file) ? 'build' : undefined)) : undefined
      list.push({ file, engine, shard, key, browser: isBrowser(file), need, ...where, last: times[key] ?? guess })
    }
  }
}
// The slowest first: a long job started last keeps the whole run waiting
const byLength = (a, b) => b.last - a.last || a.key.localeCompare(b.key)
const together = parallel ? list.filter((j) => !j.alone).sort(byLength) : list
// (a TOGETHER suite's jobs next to each other, at the place of its longest)
const longest = (file) => Math.max(...list.filter((j) => j.file === file).map((j) => j.last))
const apart = parallel ? list.filter((j) => j.alone).sort((a, b) => longest(b.file) - longest(a.file) || a.file.localeCompare(b.file) || byLength(a, b)) : []
const label = (j) => `${j.file.replace('.test.mjs', '')}${j.engine || j.shard ? ` [${[j.engine, j.shard?.key].filter(Boolean).join(' ')}]` : ''}`
const clock = (ms) => {
  const s = Math.round(ms / 1000)
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

if (plan) {
  tellChoice()
  console.log(`${list.length} jobs from ${suites.length} suites; ${jobs} at once (${browserJobs} browser), then ${apart.length} alone${retry ? ', failures again alone' : ''}`)
  if (parallel) {
    console.log(`\nBeside others (${together.length}):`)
    for (const j of together) console.log(`  ${label(j).padEnd(40)} ${(j.last ? clock(j.last) : '?').padEnd(7)} ${j.need ? `needs a ${j.need}` : ''}`)
    console.log(`\nAlone (${apart.length}):`)
    for (const j of apart) console.log(`  ${label(j).padEnd(40)} ${(j.last ? clock(j.last) : '?').padEnd(7)} ${j.why}`)
  } else {
    for (const j of list) console.log(`  ${label(j)}`)
  }
  process.exit(0)
}

if (recordDir && build) {
  console.error("--record reads the files Vite's dev server serves; a production build's bundles name none: leave --build out")
  process.exit(2)
}
// The commit the recordings are of
const head = recordDir ? git('rev-parse', 'HEAD').stdout?.trim() || null : null

const healthy = async () => {
  try { return (await fetch(`${API}/health`)).ok } catch { return false }
}
if (!(await healthy())) {
  console.error('The API server is not responding. Start it with `pnpm dev:server`.')
  process.exit(1)
}

// What the instance says about itself, before and after (with -j over 1)
const instanceNow = async () => {
  try { return (await (await fetch(`${API}/api/instance`)).json()).instance ?? null } catch { return null }
}
const instanceBefore = parallel ? await instanceNow() : null
tellChoice()

// A production build at 4173 for the suites that need one: set up once, every job that needs it waiting on the same start
let preview = null
let providing = null
const provide = (need) => (need === 'build' ? (providing ??= startPreview()) : Promise.resolve())
async function startPreview() {
  console.log('(building the client and serving it at 4173 for the suites that need a production build)')
  // A production build whatever the lane runs under (0.10.0): NODE_ENV=test made Vite's import.meta.env.DEV true, and the
  // build's sign-in client then went to the dev API at 3000; and no VITE_API_URL from the shell, so it asks the page's own
  // origin, which this preview proxies to the API under test
  const { VITE_API_URL: _, ...buildEnv } = process.env
  const built = spawnSync('pnpm', ['--filter', '@slandr/client', 'build'], { cwd: repo, encoding: 'utf8', env: { ...buildEnv, NODE_ENV: 'production' } })
  if (built.status !== 0) throw new Error(`the client build failed:\n${(built.stdout + built.stderr).trim().split('\n').slice(-10).join('\n')}`)
  const client = path.join(repo, 'apps/client')
  const { preview: vitePreview } = await import(createRequire(path.join(client, 'package.json')).resolve('vite'))
  // (the instance's own address and its LiveKit, as the API under test has them, 0.10.0: a lane's build doesn't send to the dev ones)
  const origin = process.env.CLIENT_URL ?? 'http://localhost:5173'
  const to = (target, more = {}) => ({ target, headers: { origin }, ...more })
  preview = await vitePreview({
    root: client, configFile: path.join(client, 'vite.config.ts'), logLevel: 'warn',
    preview: { port: PREVIEW_PORT, strictPort: true, host: '127.0.0.1', proxy: {
      '/auth': to(API), '/api': to(API), '/media': to(API), '/socket.io': to(API, { ws: true }),
      '/livekit': to(process.env.LIVEKIT_HOST ?? 'http://localhost:7880', { ws: true, rewrite: (p) => p.replace(/^\/livekit/, '') }),
    } },
  })
}
const envFor = (job) => ({
  ...process.env,
  // Its accounts its own (helpers.mjs): a cleanup never takes another job's
  ...(parallel && { RUN_TAG: [job.engine, job.shard?.key].filter(Boolean).join('-') || 'api' }),
  ...(job.engine && { BROWSERS: job.engine }),
  ...(job.shard && { SHARD_KEY: job.shard.key, ...job.shard.env }),
  ...(job.need === 'build' && { APP_URL: `http://localhost:${PREVIEW_PORT}` }),
  // What the recorder needs (record.mjs)
  ...(recordDir && { SUITE_RECORD_DIR: recordDir, ...(head && { SUITE_RECORD_COMMIT: head }) }),
})
// The suite, with the recorder ahead of it for --record
const recorder = pathToFileURL(path.join(dir, 'record.mjs')).href
const argsFor = (job) => [...(recordDir ? ['--import', recorder] : []), path.join(dir, job.file)]

// Each job's answer; a retry replaces it
const results = new Map()
const took = []
let stopped = false
async function run(job, { again = false } = {}) {
  // The API down (a suite made it exit, outside a restart loop): wait a minute, then stop saying why
  if (!(await healthy())) {
    for (let i = 0; i < 60 && !(await healthy()); i++) await new Promise((r) => setTimeout(r, 1000))
    if (!(await healthy())) {
      if (!stopped) console.log(`\nThe API stopped answering at ${API} before ${label(job)}, and didn't come back in a minute: the run stops here. Start the server in a restart loop for every suite (see the top of this file).`)
      stopped = true
    }
  }
  if (stopped) return
  if (job.need) {
    try {
      await provide(job.need)
    } catch (err) {
      results.set(job.key, { job, passed: 0, failed: 0, broken: true })
      console.log(`${label(job).padEnd(18)} NOT RUN: what it needs couldn't be set up: ${String(err?.message ?? err).split('\n').slice(0, 6).join('\n')}`)
      return
    }
  }
  await new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(process.execPath, argsFor(job), { env: envFor(job) })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    let timedOut = false
    const timer = timeoutMin ? setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMin * 60000) : null
    child.on('close', () => {
      if (timer) clearTimeout(timer)
      const ms = Date.now() - started
      if (!again) { times[job.key] = ms; took.push({ job, ms }) }
      const name = `${label(job)}${again ? ' (again, alone)' : ''}`.padEnd(18)
      const spent = parallel || engines ? `  (${clock(ms)})` : ''
      const summary = out.match(/(\d+) passed, (\d+) failed/)
      if (!summary || timedOut) {
        results.set(job.key, { job, passed: 0, failed: 0, broken: true })
        console.log(`${name} ${timedOut ? `TIMED OUT after ${timeoutMin} min` : 'CRASHED'}${spent}\n${out.trim().split('\n').slice(-15).join('\n')}`)
        return resolve()
      }
      results.set(job.key, { job, passed: Number(summary[1]), failed: Number(summary[2]), broken: false })
      console.log(`${name} ${summary[1]} passed, ${summary[2]} failed${spent}`)
      // Skipped browsers always show, so a missing engine can't hide behind a green total.
      for (const l of out.split('\n').filter((l) => l.startsWith('SKIP'))) console.log(`  ${l}`)
      if (verbose || summary[2] !== '0') {
        const lines = out.split('\n').filter((l) => verbose ? l.trim() : l.startsWith('FAIL'))
        for (const l of lines) console.log(`  ${l}`)
      }
      resolve()
    })
  })
}

// Beside others: up to `jobs` at once, at most `browserJobs` of them browser jobs
async function pool(queue) {
  const running = new Set()
  let browsers = 0
  await new Promise((done) => {
    const next = () => {
      if (stopped) queue.length = 0
      if (queue.length === 0 && running.size === 0) return done()
      while (running.size < jobs) {
        const i = queue.findIndex((j) => !j.browser || browsers < browserJobs)
        if (i < 0) break
        const [job] = queue.splice(i, 1)
        if (job.browser) browsers++
        const p = run(job).then(() => { running.delete(p); if (job.browser) browsers--; next() })
        running.add(p)
      }
    }
    next()
  })
}

const failing = () => [...results.values()].filter((r) => r.failed || r.broken)
const startedAll = Date.now()
let firstRound = null
try {
  await pool([...together])
  // Alone: one suite at a time; a TOGETHER suite's own jobs side by side
  const groups = []
  for (const job of apart) {
    const last = groups[groups.length - 1]
    if (TOGETHER[job.file] && last?.[0].file === job.file) last.push(job)
    else groups.push([job])
  }
  for (const group of groups) {
    if (stopped) break
    if (group.length > 1) await pool([...group])
    else await run(group[0])
  }
  // Failures again, one at a time with nothing beside them
  if (retry && parallel && !stopped && failing().length) {
    firstRound = failing().map((r) => r.job)
    console.log(`\nAgain, alone (${firstRound.length}):`)
    for (const job of firstRound) await run(job, { again: true })
  }
} finally {
  if (preview) await new Promise((r) => preview.httpServer.close(r))
}
try { writeFileSync(timesFile, JSON.stringify(times, null, 1)) } catch { /* a read-only checkout (CI) */ }
// The rotation's next group for next time (a run stopped short takes the same group again)
if (turn && !stopped) {
  try { writeFileSync(rotationFile, JSON.stringify({ groups: turn.groups, next: (turn.next + 1) % GROUPS, last: new Date().toISOString() }, null, 1)) } catch { /* the same */ }
}
// The recordings folded into the map
if (recordDir) {
  const before = readJson(mapFile) ?? { suites: {} }
  const { map, folded } = fold(before, recordDir, { commit: head })
  map.recorded = new Date().toISOString()
  map.commit = head
  // The client's and the packages' files now, so a file new since tells itself from one no suite loads
  map.known = lines(git('ls-files', '--cached', '--others', '--exclude-standard', 'apps/client', 'packages').stdout)
  try {
    writeFileSync(mapFile, JSON.stringify(map, null, 1))
    console.log(`\nThe suite map (.suite-map.json): ${folded.length} recording(s) from ${path.relative(process.cwd(), recordDir) || '.'} folded in, ${Object.keys(map.suites).length} suites in it`)
    const rec = (k) => { const [s, e] = k.split(':'); return map.suites[s][e] }
    const bare = folded.filter((k) => !rec(k).loaded.length)
    if (bare.length) console.log(`  No client files seen for ${shortList(bare, 4)}: one that opens its own page (a harness) or a build`)
    // Chromium's coverage: what ran of what loaded, and the suites it couldn't cover (they fall back to what loaded)
    const chromium = folded.filter((k) => k.endsWith(':chromium') && rec(k).loaded.length)
    if (chromium.length) console.log(`  Ran of loaded, in Chromium: ${chromium.map((k) => `${k.split(':')[0].replace('.test.mjs', '')} ${rec(k).ran ? `${rec(k).ran.length}/${rec(k).loaded.length}` : 'not covered'}`).join(', ')}`)
    const missing = list.filter((j) => j.browser && !folded.some((k) => k.startsWith(`${j.file}:`)))
    if (missing.length) console.log(`  Nothing recorded for ${shortList([...new Set(missing.map((j) => j.file))], 4)} (it crashed, or launched no browser)`)
  } catch (err) { console.log(`\nThe suite map couldn't be written: ${err?.message ?? err}`) }
}

if (parallel || engines) {
  console.log(`\nSlowest:`)
  for (const { job, ms } of took.sort((a, b) => b.ms - a.ms).slice(0, 10)) console.log(`  ${label(job).padEnd(40)} ${clock(ms)}${job.alone ? '  (alone)' : ''}`)
  console.log(`Whole run: ${clock(Date.now() - startedAll)}`)
}
if (firstRound) {
  const company = firstRound.filter((j) => { const r = results.get(j.key); return !r.failed && !r.broken })
  if (company.length) console.log(`\nPassed alone after failing beside others (load, or a clash for ALONE): ${company.map(label).join(', ')}`)
}
if (instanceBefore) {
  const after = await instanceNow()
  const changed = after ? Object.keys({ ...instanceBefore, ...after }).filter((k) => JSON.stringify(instanceBefore[k]) !== JSON.stringify(after[k])) : []
  if (changed.length) console.log(`\nThe instance changed during the run (a suite that didn't put it back?): ${changed.map((k) => `${k} ${JSON.stringify(instanceBefore[k])} → ${JSON.stringify(after[k])}`).join('; ')}`)
}
if (picked) {
  const count = (start) => suites.filter((f) => picked.get(f).why.some((w) => w.startsWith(start))).length
  console.log(`\nChosen: ${count('changed')} for the change${choice?.wide.length ? ` (${choice.wide.length} wide file(s) left to the rest)` : ''}, ${count('smoke')} smoke, ${turn ? `rotation group ${turn.next + 1} of ${GROUPS} (${count('rotation')})` : 'no rotation'}`)
}
let passed = 0, failed = 0, broken = 0
for (const r of results.values()) { passed += r.passed; failed += r.failed; if (r.broken) broken++ }
const notRun = stopped ? list.length - results.size : 0
console.log(`---\n${passed} passed, ${failed} failed${broken ? `, ${broken} suite(s) crashed` : ''}${notRun ? `, ${notRun} not run (the API stopped)` : ''}`)
process.exit(failed || broken || notRun ? 1 : 0)
