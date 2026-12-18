// Health's figure for the server's memory, and what its warning says would help (0.10.2).
// The figure: memory.current counts every file the container read or wrote lately, so a 768 MiB container that
// wrote and read one 600 MB file read 100% of its limit with 180 MiB held. serverMemoryUsed takes the file cache out
// (memory.stat's file less shmem, file_dirty and file_writeback: read S3). The fixtures are a real container's two files
// (docker run -m 768m, Docker 28 on Linux 6.18, cgroup v2): after the file was written and read twice; with 50 MiB then
// written to tmpfs; with 500 MiB of filled Buffers held as well; and, in another container with no swap, while dd
// wrote a 600 MB file (dirty: the most dirty pages one run saw).
// The advice: the next size up and how it is set here when the machine has room for it, or the machine's own memory
// when it hasn't (lib/hostHealth.ts's serverMemoryProblem; the sizes are @slandr/shared's nextServerMemory).
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Only read (config.ts), never connected to
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-tests-only-not-a-secret-at-all-0000'
const { serverMemoryUsed, serverMemoryProblem, memoryRaiseHow, problemsOf } = await import('../../src/lib/hostHealth.ts')
const { nextServerMemory, SERVER_MEMORY_SIZES } = await import('@slandr/shared')

const MiB = 1024 ** 2, GiB = 1024 ** 3
const LIMIT = 768 * MiB
const captured = (name) => [readFileSync(new URL(`./fixtures/cgroup-768m/${name}.current`, import.meta.url), 'utf8'), readFileSync(new URL(`./fixtures/cgroup-768m/${name}.stat`, import.meta.url), 'utf8')]
const view = (used, limit, machine) => ({ helper: 'platform', answeredAt: null, services: [], certificate: null, memory: { machine, server: { used, limit } } })
const roomy = { total: 4 * GiB, available: 2 * GiB }

test('a file written and read twice is not the server’s memory: 200 MiB of 768, where memory.current reads 100%', () => {
  const [current, stat] = captured('cache')
  // What Health read before: memory.current over the limit
  assert.equal(Number(current), 805261312)
  assert.ok(Number(current) / LIMIT > 0.9, 'the base’s figure is over 90%: it warned')
  const used = serverMemoryUsed(current, stat)
  assert.equal(used, 805261312 - 595599360)
  assert.equal(Math.round(used / LIMIT * 100), 26)
  assert.equal(serverMemoryProblem({ machine: roomy, server: { used, limit: LIMIT } }, 'deploy'), null)
  assert.deepEqual(problemsOf(view(used, LIMIT, roomy), [], new Set(), 0, null, false, 'deploy'), [])
})

test('tmpfs is counted: the kernel calls it file, and can’t drop it', () => {
  const [current, stat] = captured('tmpfs')
  const [, before] = captured('cache')
  // 50 MiB written to /dev/shm since the capture above
  assert.equal(serverMemoryUsed(current, stat), 805306368 - (595599360 - 52428800))
  assert.ok(serverMemoryUsed(current, stat) - serverMemoryUsed(captured('cache')[0], before) >= 50 * MiB)
})

test('a file still being written is held until it reaches the disk: its dirty and writeback pages count (read S3)', () => {
  const [current, stat] = captured('dirty')
  // 500.5 MiB charged, 485 MiB of it file pages, 163 MiB of those dirty (not yet written to disk, so not given back)
  assert.equal(Number(current), 524845056)
  // Round 1's figure took all of file out: 2% of the limit, with 163 MiB the kernel couldn't drop
  assert.equal(Math.round((524845056 - 508567552) / LIMIT * 100), 2)
  const used = serverMemoryUsed(current, stat)
  assert.equal(used, 524845056 - (508567552 - 170917888))
  assert.equal(Math.round(used / LIMIT * 100), 23)
  // More dirty and under writeback than file less shmem (counters read at different instants): nothing taken out
  assert.equal(serverMemoryUsed('300\n', 'file 100\nshmem 50\nfile_dirty 40\nfile_writeback 40\n'), 300)
  assert.equal(serverMemoryUsed('300\n', 'file 100\nshmem 10\nfile_dirty 20\nfile_writeback 30\n'), 260)
})

test('memory really held still warns: 500 MiB of Buffers beside the cache reads 92%', () => {
  const [current, stat] = captured('held')
  const used = serverMemoryUsed(current, stat)
  assert.equal(used, 781844480 - (94388224 - 52428800))
  const problem = serverMemoryProblem({ machine: roomy, server: { used, limit: LIMIT } }, 'deploy')
  assert.deepEqual(problem, { kind: 'memory', of: 'server', percent: 92, limit: LIMIT, raise: { how: 'deploy', to: '1g' } })
})

test('the figure from written texts: cache only, anonymous only, never below 0, and what can’t be read', () => {
  const stat = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join('\n') + '\n'
  // The planner’s capture: 623 MiB charged, 600 of it one file’s cache, read 81% before
  const used = serverMemoryUsed(`${623 * MiB}\n`, stat({ anon: 0, file: 603 * MiB, kernel: 12 * MiB, shmem: 0, file_mapped: 0, inactive_file: MiB, active_file: 602 * MiB }))
  assert.equal(used, 20 * MiB)
  assert.ok(used / LIMIT < 0.05)
  assert.equal(Math.round(623 * MiB / LIMIT * 100), 81)
  // 720 MiB anonymous: 94%
  const held = serverMemoryUsed(`${722 * MiB}`, stat({ anon: 720 * MiB, file: 0, shmem: 0 }))
  assert.equal(Math.round(held / LIMIT * 100), 94)
  assert.equal(serverMemoryProblem({ machine: roomy, server: { used: held, limit: LIMIT } }, 'deploy')?.percent, 94)
  // `file_mapped`, `inactive_file` and the like are not `file`: only the two whole lines are read
  assert.equal(serverMemoryUsed('1000', 'file_mapped 900\ninactive_file 900\nshmem_thp 900\n'), 1000)
  // shmem above file (never seen; the two are read at different instants): nothing taken off, and never below 0
  assert.equal(serverMemoryUsed('1000', 'file 100\nshmem 300\n'), 1000)
  assert.equal(serverMemoryUsed('100', 'file 900\nshmem 0\n'), 0)
  // memory.stat unreadable: memory.current as it is; memory.current unreadable (or "max"): null, and Health falls back
  assert.equal(serverMemoryUsed('1000\n', ''), 1000)
  assert.equal(serverMemoryUsed('', 'file 5\n'), null)
  assert.equal(serverMemoryUsed('max\n', 'file 5\n'), null)
})

test('the next size up: 768m to 1g, 1g to 1536m, an odd limit to the first above it, none from 16g', () => {
  assert.deepEqual(SERVER_MEMORY_SIZES, ['1g', '1536m', '2g', '3g', '4g', '6g', '8g', '12g', '16g'])
  assert.deepEqual(nextServerMemory(768 * MiB), { size: '1g', bytes: GiB })
  assert.deepEqual(nextServerMemory(GiB), { size: '1536m', bytes: 1536 * MiB })
  assert.deepEqual(nextServerMemory(1536 * MiB), { size: '2g', bytes: 2 * GiB })
  // docker run -m 1000m, and a decimal 1000 MB: 1g is above both
  assert.equal(nextServerMemory(1000 * MiB).size, '1g')
  assert.equal(nextServerMemory(1_000_000_000).size, '1g')
  assert.equal(nextServerMemory(GiB + 1).size, '1536m')
  assert.equal(nextServerMemory(5 * GiB).size, '6g')
  assert.equal(nextServerMemory(12 * GiB).size, '16g')
  assert.equal(nextServerMemory(16 * GiB), null)
  assert.equal(nextServerMemory(64 * GiB), null)
  assert.equal(nextServerMemory(512 * MiB).size, '1g')
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) assert.equal(nextServerMemory(bad), null)
  // Every size is one deploy/lib.sh's check takes: a whole number with m or g, 512m at least
  for (const size of SERVER_MEMORY_SIZES) assert.match(size, /^[1-9]\d*[mg]$/)
})

test('how the limit is raised here, from what the container was started with', () => {
  assert.equal(memoryRaiseHow({ helperDir: '/helper', profiles: 'caddy,voice', install: '' }), 'deploy')
  // deploy/templates/compose.yml (SLANDR_INSTALL empty), Coolify, Dokploy
  assert.equal(memoryRaiseHow({ profiles: 'voice', install: '' }), 'platform')
  assert.equal(memoryRaiseHow({ profiles: 'voice', install: 'coolify' }), 'platform')
  assert.equal(memoryRaiseHow({ profiles: 'voice', install: 'dokploy' }), 'platform')
  assert.equal(memoryRaiseHow({ profiles: '' }), 'platform')
  // CasaOS (768m written in its file) and umbrelOS (no settings of the app's): not a setting there
  assert.equal(memoryRaiseHow({ profiles: 'voice', install: 'casaos' }), 'elsewhere')
  assert.equal(memoryRaiseHow({ profiles: '', install: 'umbrel' }), 'elsewhere')
  // A container somebody started by hand, with a limit of their own
  assert.equal(memoryRaiseHow({}), 'elsewhere')
  assert.equal(memoryRaiseHow({ install: 'coolify' }), 'elsewhere')
})

test('…and each Compose file starts the server with what tells them apart', () => {
  const file = (name) => readFileSync(new URL(`../../../../deploy/${name}`, import.meta.url), 'utf8')
  // What the file gives the server's container: HELPER_DIR, COMPOSE_PROFILES and SLANDR_INSTALL, as written
  const env = (text) => {
    const of = (key) => new RegExp(`^ +${key}: *(.*)$`, 'm').exec(text)?.[1].replace(/^'(.*)'$/, '$1')
    return { helperDir: of('HELPER_DIR'), profiles: of('COMPOSE_PROFILES'), install: of('SLANDR_INSTALL') }
  }
  assert.equal(memoryRaiseHow(env(file('compose.yml'))), 'deploy')
  for (const [name, how] of [['templates/compose.yml', 'platform'], ['templates/coolify/docker-compose.yml', 'platform'], ['templates/dokploy/docker-compose.yml', 'platform'], ['templates/casaos/docker-compose.yml', 'elsewhere'], ['templates/umbrel/docker-compose.yml', 'elsewhere']]) {
    const e = env(file(name))
    assert.equal(e.helperDir, undefined, `${name} has no helper`)
    assert.notEqual(e.profiles, undefined, `${name} sets COMPOSE_PROFILES`)
    assert.equal(memoryRaiseHow(e), how, name)
  }
  // The files where the warning names the setting are the ones that read it
  for (const name of ['compose.yml', 'templates/compose.yml', 'templates/coolify/docker-compose.yml', 'templates/dokploy/docker-compose.yml']) assert.match(file(name), /^ +mem_limit: \$\{SERVER_MEMORY:-768m\}$/m, name)
})

test('the warning says what would help: the next size where the machine has room, the machine where it hasn’t', () => {
  const at94 = Math.round(0.94 * LIMIT)
  const of = (machine, how = 'deploy', used = at94, limit = LIMIT) => serverMemoryProblem({ machine, server: { used, limit } }, how)
  // 2 GB available of 4: raise it, to 1g, each way
  assert.deepEqual(of(roomy), { kind: 'memory', of: 'server', percent: 94, limit: LIMIT, raise: { how: 'deploy', to: '1g' } })
  assert.deepEqual(of(roomy, 'platform').raise, { how: 'platform', to: '1g' })
  assert.deepEqual(of(roomy, 'elsewhere').raise, { how: 'elsewhere', to: '1g' })
  // 150 MB available of 1 GB: the machine's, and no raise
  const short = { total: GiB, available: 150 * MiB }
  assert.deepEqual(of(short), { kind: 'memory', of: 'server', percent: 94, limit: LIMIT, machine: short })
  assert.equal('raise' in of(short, 'platform'), false)
  // The edge, on 4 GiB: the raise is 256 MiB, and a tenth of the machine (409.6 MiB) must be left after it
  const edge = 256 * MiB + Math.ceil(0.1 * 4 * GiB)
  assert.ok(of({ total: 4 * GiB, available: edge }).raise)
  assert.ok(of({ total: 4 * GiB, available: edge - 1 }).machine)
  // …and on 1 GiB, where a tenth is under 256 MiB: 256 MiB must be left after it
  assert.ok(of({ total: GiB, available: 512 * MiB }).raise)
  assert.ok(of({ total: GiB, available: 512 * MiB - 1 }).machine)
  // From 1g the raise is 512 MiB: a machine with room for 768m to 1g may be short for 1g to 1536m
  const some = { total: 2 * GiB, available: 600 * MiB }
  assert.ok(of(some).raise)
  assert.ok(of(some, 'deploy', Math.round(0.94 * GiB), GiB).machine)
  // The machine's memory not known (no /proc/meminfo): the raise, since nothing says it's short
  assert.deepEqual(of(null).raise, { how: 'deploy', to: '1g' })
  // At 16g there is no size to name: how, without one
  assert.deepEqual(of({ total: 64 * GiB, available: 30 * GiB }, 'deploy', Math.round(0.95 * 16 * GiB), 16 * GiB), { kind: 'memory', of: 'server', percent: 95, limit: 16 * GiB, raise: { how: 'deploy' } })
  // 90% exactly is not over it; no limit (outside a container, a Pi without memory limits): nothing
  assert.equal(of(roomy, 'deploy', 0.9 * LIMIT), null)
  assert.ok(of(roomy, 'deploy', 0.9 * LIMIT + MiB))
  assert.equal(of(roomy, 'deploy', 5 * GiB, null), null)
  // Never over 100
  assert.equal(of(roomy, 'deploy', LIMIT + 50 * MiB).percent, 100)
})

test('problemsOf carries it, beside the machine’s own warning, and leaves the machine’s and Redis’s as they were', () => {
  const short = { total: GiB, available: 60 * MiB }
  const v = view(Math.round(0.94 * LIMIT), LIMIT, short)
  v.services = [{ id: 'redis', state: 'answers', bytes: 90, maxBytes: 100 }]
  assert.deepEqual(problemsOf(v, [], new Set(), 0, null, false, 'deploy'), [
    { kind: 'memory', of: 'machine', percent: 94 },
    { kind: 'memory', of: 'server', percent: 94, limit: LIMIT, machine: short },
    { kind: 'memory', of: 'redis', percent: 90 },
  ])
  // doctor's ✗ for a SERVER_MEMORY it can't take (deploy/lib.sh's sentence, area machine) comes before the warning:
  // the setting has to be right before raising it helps
  const typo = 'SERVER_MEMORY in deploy/.env isn’t a size Slandr takes: write a number with m or g, at least 512m (for example 768m or 1g).'
  assert.deepEqual(problemsOf(view(Math.round(0.94 * LIMIT), LIMIT, roomy), [{ level: 'bad', area: 'machine', text: typo }], new Set(), 0, null, false, 'deploy'), [
    { kind: 'check', text: typo },
    { kind: 'memory', of: 'server', percent: 94, limit: LIMIT, raise: { how: 'deploy', to: '1g' } },
  ])
  // The environment's own answer when none is given: this process has no HELPER_DIR
  const own = problemsOf(view(Math.round(0.94 * LIMIT), LIMIT, roomy), []).find((p) => p.of === 'server')
  assert.equal(own.raise.how, memoryRaiseHow())
})
