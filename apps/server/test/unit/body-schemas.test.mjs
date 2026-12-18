// Mass assignment, read from the source (0.10.0, K3 A4): a request's body never reaches a table whole. Three rules over
// apps/server/src/routes and socket/ (where bodies arrive) and packages/shared/src/schemas (the request schemas):
//  1. every `request.body` is read through a zod schema (`X.safeParse(request.body…)`, `.parse(…)`), one field at a time
//     (`request.body?.code`, `(request.body as { code?: unknown })?.code`), or as a cast to the few fields it names; any
//     other use is listed below with why (a raw signed string, a whole body handed to its own parser);
//  2. no request schema keeps keys it doesn't name: no `.passthrough()`, `.catchall(`, `.loose()`, and `z.unknown()` /
//     `z.any()` only where listed (a lock's value, checked by its key next);
//  3. what a zod parse gives back (`x.data`, a name bound to it or to the rest of it, and names built by spreading those)
//     reaches `.set(` or `.values(` whole only where listed, each with why its keys are all the asker's to write.
// A new one fails, naming it. The live half: test/integration/mass-assignment.test.mjs (the sensitive writes with every
// extra field, Better Auth's two, message:send). What a reading can't see: a body copied field by field into a write it
// shouldn't reach (a route's own logic), a parser in lib/ that's handed a body (listed in rule 1 by its route), a
// parse's result handed back by a helper (instanceSafety's cleaned()), and a spread three names away. No server here: CI's test:unit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { UpdateProfileSchema } from '@slandr/shared'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '../../src')
const SHARED = path.resolve(here, '../../../../packages/shared/src/schemas')
const filesUnder = (dir) => readdirSync(dir).flatMap((f) => {
  const full = path.join(dir, f)
  return statSync(full).isDirectory() ? filesUnder(full) : /\.ts$/.test(f) && !/\.test\.ts$/.test(f) ? [full] : []
})
const read = (dir, sub) => filesUnder(path.join(dir, sub)).map((full) => ({ file: `${sub}/${path.relative(path.join(dir, sub), full).split(path.sep).join('/')}`, text: readFileSync(full, 'utf8') }))
const lineOf = (text, at) => text.slice(0, at).split('\n').length

/** From just past a `(`, the index of its `)` (strings and comments skipped). */
function closing(text, from) {
  let depth = 1
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i) + 1; continue }
    if (c === '\'' || c === '"' || c === '`') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return -1
}

// ------------------------------------------------------------ rule 1: how a body is read
/**
 * Uses of `request.body` that read it through something other than a schema, a field, or a cast read at once for one
 * field (fix 1: a cast assigned to a name is the body whole, as raw as `request.body` itself).
 */
export function bodyReads(file, text) {
  const out = []
  /** One use of the body (or a name bound to it): read through a parse, a field, or a cast read at once, or else raw. */
  const judge = (at, len) => {
    const before = text.slice(Math.max(0, at - 80), at)
    const after = text.slice(at + len, at + len + 160)
    const parsed = /(\.safeParse|\.parse)\(\s*\(?$/.test(before.replace(/\s+/g, ''))
    const field = /^\??\.[A-Za-z_]\w*/.test(after) && !/^\??\.(\w+)\s*\(/.test(after)
    const castThenField = /^\s*(\?\?\s*\{\}\s*\)?)?\s*\)?\s*as\s*\{[^}]*\}\s*(\|\s*(undefined|null))?\s*\)?\s*\??\.[A-Za-z_]/.test(after)
    if (parsed || field || castThenField) return
    out.push({ file, line: lineOf(text, at), text: text.split('\n')[lineOf(text, at) - 1].trim() })
  }
  // `request.body`, `req.body`, `request["body"]` (fix 2: the other spellings too)
  for (const m of text.matchAll(/\b(?:request|req)\s*(?:\.\s*body\b|\[\s*['"`]body['"`]\s*\])/g)) judge(m.index, m[0].length)
  // (fix 2) `body` taken out of the request (`const { body } = request`, `{ body: b, … } = req`) or out of a handler's first
  // parameter (`async ({ body }) =>`, `function x({ body })`): each use of the name it's bound to is judged as the body is
  const bound = []
  const names = (inner) => [...inner.matchAll(/(?:^|,)\s*body\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?=,|$)/g)].map((x) => x[1] ?? 'body')
  for (const m of text.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:request|req)\b/g)) for (const n of names(m[1])) bound.push([n, m.index + m[0].length])
  for (const m of text.matchAll(/function\s*[\w$]*\s*\(\s*\{([^}]*)\}/g)) for (const n of names(m[1])) bound.push([n, m.index + m[0].length])
  for (const m of text.matchAll(/\(\s*\{([^}]*)\}\s*(?::[^,)]*)?(?:,[^)]*)?\)\s*(?::[^=\n{]*)?=>/g)) for (const n of names(m[1])) bound.push([n, m.index + m[0].length])
  for (const [n, from] of bound) {
    const scope = text.slice(from, from + 1500)
    for (const u of scope.matchAll(new RegExp(`(?<![\\w$])(?<![^.]\\.)${n.replace(/\$/g, '\\$')}\\b(?!\\s*:)`, 'g'))) judge(from + u.index, n.length)
  }
  return out
}
/** Each read rule 1 lets stand, by its file and the text of its line, with how many such lines and why. */
const BODY_READS = [
  { file: 'routes/auth/index.ts', text: "request.method !== 'GET' && request.body", count: 1, why: "Better Auth's proxy: the body forwarded as it came to Better Auth's handler, which parses it with its own schemas; lib/auth.ts' `input: false` keeps its columns (mass-assignment.test.mjs asks /update-user and /sign-up/email with each)" },
  { file: 'routes/auth/index.ts', text: '? JSON.stringify(request.body)', count: 1, why: 'as above: the forwarded copy' },
  { file: 'routes/events/index.ts', text: "const raw = typeof request.body === 'string' ? request.body : ''", count: 2, why: 'the signed-event receiver: the raw string whose HMAC is checked, parsed by its envelope schema after' },
  { file: 'routes/voice/index.ts', text: "if (typeof request.body !== 'string') return reply.status(415).send({ error: request.t('Unsupported media type') })", count: 1, why: "LiveKit's webhook: the raw string LiveKit signed" },
  { file: 'routes/voice/index.ts', text: 'event = await receiver.receive(request.body, request.headers.authorization)', count: 1, why: "LiveKit's webhook, handed to its WebhookReceiver" },
  { file: 'routes/voice/meter.ts', text: "if (typeof request.body !== 'string' || !(await meterSigned(fastify, request.headers, request.body))) {", count: 2, why: "the video meter's request (0.10.0, K11): the raw string whose HMAC is checked, parsed by the Ask schema only once it's signed" },
  { file: 'routes/users/index.ts', text: 'const raw = JSON.stringify(request.body ?? null)', count: 1, why: 'a theme file (PUT /api/users/me/theme): stringified to measure it, then parsed by the theme schema' },
  { file: 'routes/users/index.ts', text: 'const newer = newerThemeFormat(request.body)', count: 1, why: 'a theme file: its format read, then parsed by the theme schema' },
  { file: 'routes/signIn/index.ts', text: 'const body = request.body as { kind?: unknown; name?: unknown } | undefined', count: 1, why: 'two fields read (which kind of provider, its name)' },
  { file: 'routes/signIn/index.ts', text: "return save(request, reply, request.user!.id, oidcProviderId(typeof body.name === 'string' ? body.name : ''), request.body, true)", count: 1, why: 'a sign-in provider handed whole to save(), which parses it with the provider\'s schema first' },
  { file: 'routes/signIn/index.ts', text: 'const body = request.body as { kind?: unknown } | undefined', count: 1, why: 'one field read (which kind of provider)' },
  { file: 'routes/signIn/index.ts', text: 'return save(request, reply, request.user!.id, providerId, request.body, false)', count: 1, why: 'as above: save() parses it first' },
  { file: 'routes/safety/index.ts', text: 'const f = await cleaned(serverId, request.body, reply)', count: 2, why: 'a filter handed whole to cleaned(), which parses it with FilterSchema first' },
  { file: 'routes/instanceSafety/index.ts', text: 'const b = body(request.body)', count: 2, why: 'an instance filter handed whole to body(), which parses it with its schema first' },
  { file: 'routes/instanceStorage/index.ts', text: 'const parsed = parse(request.body)', count: 1, why: "a clean-up handed to parse(), the route's own wrapper of the storage schema's safeParse" },
  { file: 'routes/instanceStorage/index.ts', text: 'const parsed = parse(run.success ? { what: run.data.what, olderThan: run.data.olderThan, serverIds: run.data.serverIds } : request.body)', count: 1, why: 'a clean-up handed to parse(), the storage schema, when the run schema didn\'t take it' },
  { file: 'routes/reports/index.ts', text: 'const body = request.body as { ids?: unknown; all?: unknown } | undefined', count: 1, why: 'two fields read (which reports, or all)' },
  { file: 'routes/linkPreviews/index.ts', text: 'const body = (request.body ?? {}) as { clientId?: unknown; clientSecret?: unknown }', count: 1, why: 'two fields read (a preview service\'s keys), each checked as a string' },
  { file: 'routes/gifs/index.ts', text: 'const body = (request.body ?? {}) as { url?: unknown; attachmentId?: unknown }', count: 1, why: 'two fields read (a GIF\'s address or an upload of the asker\'s)' },
]
const readKey = (r) => `${r.file} ${r.text}`

// ------------------------------------------------------------ rule 2: schemas that keep what they don't name
export function looseSchemas(file, text) {
  const out = []
  for (const m of text.matchAll(/\.passthrough\s*\(\s*\)|\.catchall\s*\(|\.loose\s*\(\s*\)|\bz\w*\.looseObject\s*\(|\bz\w*\.unknown\s*\(\s*\)|\bz\w*\.any\s*\(\s*\)|\bz\w*\.record\s*\(/g)) {
    const lineText = text.split('\n')[lineOf(text, m.index) - 1].trim()
    const what = m[0].replace(/\s+/g, '').replace(/^z\w*\./, 'z.')
    out.push({ file, line: lineOf(text, m.index), what, text: lineText })
  }
  return out
}
const LOOSE = [
  { file: 'routes/events/index.ts', what: '.passthrough()', why: "the signed event's envelope: a signature's, not a write's; its data is the module's own to read" },
  { file: 'routes/events/index.ts', what: 'z.unknown()', why: 'the signed event\'s data, the module\'s own (nothing of it is written by Slandr)' },
  { file: 'schemas/locks.ts', what: 'z.unknown()', why: "SetLockSchema's value, checked by its key's own schema next (LockValueSchemas[key], routes/instanceAdmin)" },
  // (fix 1) records: keys and values each a schema's, and none reaches a table whole
  { file: 'schemas/channel.ts', what: 'z.record(', why: "reordering channels: a channel id to its category's id (or null), each a uuid, each checked as the server's" },
  { file: 'schemas/message.ts', what: 'z.record(', why: "a message's alt text: an upload's id to its text, kept only for the asker's own uploads" },
  { file: 'schemas/showcase.ts', what: 'z.record(', why: "the showcase overlay's file (a script's input, scripts/showcase.ts), no request's body" },
]

// ------------------------------------------------------------ rule 3: a parse's result reaching a write whole
/**
 * Names bound to a parse's result, in one file: `x.data` (or a ternary over it), the rest of it, `{ data }` taken
 * from a safeParse, `X.parse(…)`'s return; and names built by spreading those (fix 1: `.parse(`, `{ data }`, ternaries).
 */
function dataNames(text) {
  const names = new Set()
  // (the names a safeParse's result is bound to: `x.data` counts only of those, never a table's `data` column)
  const parses = new Set([...text.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\.safeParse\s*\(/g)].map((m) => m[1]))
  const ofParse = (rhs) => [...rhs.matchAll(/\b([A-Za-z_$][\w$]*)\.data\b(?!\s*\.)/g)].some((x) => parses.has(x[1]))
  for (const m of text.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*)/g)) {
    const rhs = m[2]
    if (ofParse(rhs)) names.add(m[1])
    else if (/\.parse\s*\(/.test(rhs) && !/\.safeParse\s*\(/.test(rhs) && /request\.body|body\b/.test(rhs)) names.add(m[1])
  }
  for (const m of text.matchAll(/(?:const|let)\s+\{([^}]*)\}\s*=\s*([^;\n]*)/g)) {
    const fromData = /\.data\b/.test(m[2]), fromSafe = /\.safeParse\s*\(/.test(m[2])
    for (const r of m[1].matchAll(/\.\.\.([A-Za-z_$][\w$]*)/g)) if (fromData) names.add(r[1])
    if (fromSafe && /(^|[\s,])data(\s*[,:}]|\s*$)/.test(m[1])) names.add(/data\s*:\s*([A-Za-z_$][\w$]*)/.exec(m[1])?.[1] ?? 'data')
  }
  for (let grew = true; grew;) {
    grew = false
    for (const m of text.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)(?:\s*:[^=]+)?\s*=\s*\{([^;]*?)\}/g)) {
      if (names.has(m[1])) continue
      if ([...m[2].matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)/g)].some((s) => names.has(s[1]))) { names.add(m[1]); grew = true }
    }
  }
  return names
}
export function wholeWrites(file, text) {
  const names = dataNames(text)
  const out = []
  // `.set(…)`, `.values(…)`, and `set:` in onConflictDoUpdate({ … set: … })
  const sinks = [...[...text.matchAll(/\.(set|values)\(/g)].map((m) => [m.index, m.index + m[0].length, 'paren']),
    ...[...text.matchAll(/onConflictDoUpdate\(\{[^]*?\bset:\s*/g)].map((m) => [m.index, m.index + m[0].length, 'key'])]
  for (const [at, start, kind] of sinks) {
    const arg = kind === 'paren' ? text.slice(start, closing(text, start)) : /^[^,}\n]*/.exec(text.slice(start))[0]
    const hits = [
      ...[...arg.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)\.data\b(?!\.)/g)].map((x) => `...${x[1]}.data`),
      ...(/^\s*([A-Za-z_$][\w$]*)\.data\s*$/.test(arg) ? [arg.trim()] : []),
      ...[...arg.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)\b(?![.(\w])/g)].filter((x) => names.has(x[1])).map((x) => `...${x[1]}`),
      ...(/^\s*([A-Za-z_$][\w$]*)\s*$/.test(arg) && names.has(arg.trim()) ? [arg.trim()] : []),
      ...(/request\.body/.test(arg) ? ['request.body'] : []),
    ]
    for (const h of new Set(hits)) out.push({ file, line: lineOf(text, at), what: h })
  }
  return out
}
const WHOLE = [
  { file: 'routes/forums/index.ts', what: 'body.data', why: "a forum tag's edit: UpdateForumTagSchema (strict object: name, emoji, moderated) straight into forum_tags, where the row is tied to the path's channel; nothing else on the row is the body's" },
  { file: 'routes/instance/index.ts', what: '...result.data', why: "the instance's settings (PATCH /api/instance, Manage instance): UpdateInstanceSchema's every key is an instance_settings column an Admin with that permission sets; the routes refuse the mail and sign-in ones without their own permission first" },
  { file: 'routes/safety/index.ts', what: '...f', why: "a server's filter: FilterSchema's keys (name, words, action, scope, channelIds…) into filters, with serverId and createdBy set after from the path and the session" },
  { file: 'routes/onboarding/index.ts', what: '...fields', why: "onboarding's settings (Manage server): OnboardingSchema's rest (welcome, rules, rulesRequired, pickQuestion) are server columns of onboarding, the others taken out by name first" },
  { file: 'routes/safety/index.ts', what: 'changes', why: "a server's safety settings (PATCH …/safety, Manage server for these): the schema's rest after lockdown, raid alert, spam, raid and links (the newcomer settings) are servers columns, the rules built apart" },
  { file: 'routes/roles/index.ts', what: 'changes', why: "a role's edit (Manage roles): UpdateRoleSchema's keys are name, color, permissions, pickable and mentionable, each the editor's (permissions held to canChangeBits, pickable to canBePicked first); never position (moving is its own route)" },
  { file: 'routes/channels/index.ts', what: '...fields', why: "a channel's edit (Manage channels): UpdateChannelSchema's rest after isPrivate, parentId and syncPermissions (name, topic, position, limits, slow mode, a forum's settings, 18+) are channels columns the editor sets, each checked by the channel's kind first" },
]

const routes = [...read(SRC, 'routes'), ...read(SRC, 'socket')]
const schemas = read(path.dirname(SHARED), 'schemas')
const unlisted = (found, list, k) => found.filter((f) => !list.some((l) => l.file === f.file && (k ? l[k] === f[k] : true)))

test('rule 1: every request.body is read through a schema or one field at a time, or listed by its line with why', () => {
  const found = routes.flatMap(({ file, text }) => bodyReads(file, text))
  console.log(`# rule 1: ${routes.reduce((n, { text }) => n + [...text.matchAll(/request\.body\b/g)].length, 0)} reads of request.body in ${routes.length} files, ${found.length} other than a schema or one field (listed by line)`)
  const listed = new Map(BODY_READS.map((r) => [readKey(r), r]))
  const counts = new Map()
  for (const f of found) counts.set(readKey(f), (counts.get(readKey(f)) ?? 0) + 1)
  assert.deepEqual(found.filter((f) => !listed.has(readKey(f))).map((f) => `${f.file}:${f.line} ${f.text}`), [],
    'read the body through a zod schema (safeParse), or one field at a time (a cast assigned to a name is the body whole); or list the line in BODY_READS with why')
  assert.deepEqual(BODY_READS.filter((r) => (counts.get(readKey(r)) ?? 0) !== r.count).map((r) => `${r.file} ${r.text}: ${r.count} listed, ${counts.get(readKey(r)) ?? 0} found`), [],
    'a listed read moved, went or came again: read it, then fix its count or take it off')
})

test('rule 2: no request schema keeps keys it doesn\'t name, and z.unknown()/z.any() only where listed', () => {
  const found = [...schemas, ...routes].flatMap(({ file, text }) => looseSchemas(file, text))
  assert.deepEqual(unlisted(found, LOOSE, 'what').map((f) => `${f.file}:${f.line} ${f.what}: ${f.text.slice(0, 120)}`), [],
    'a request schema with .passthrough(), .catchall() or .loose() keeps whatever is sent; z.unknown() and z.any() take anything: name the keys, or list it in LOOSE with why')
  for (const l of LOOSE) assert.ok(found.some((f) => f.file === l.file && f.what === l.what), `${l.file} ${l.what} is gone: take it off LOOSE`)
})

test('rule 3: a parse\'s result reaches .set( or .values( whole only where listed, with why its keys are the asker\'s to write', () => {
  const found = routes.flatMap(({ file, text }) => wholeWrites(file, text))
  console.log(`# rule 3: ${found.length} write(s) taking a parse's result whole: ${found.map((f) => `${f.file}:${f.line} ${f.what}`).join('; ')}`)
  assert.deepEqual(unlisted(found, WHOLE, 'what').map((f) => `${f.file}:${f.line} ${f.what}`), [],
    'a body parsed and written whole: copy the fields the asker may set one by one, or list it in WHOLE with why every key of its schema is theirs to write')
  for (const l of WHOLE) assert.ok(found.some((f) => f.file === l.file && f.what === l.what), `${l.file} ${l.what} is gone: take it off WHOLE`)
})

test('each rule catches a made-up breach', () => {
  // (fix 2) the body under its other names: `request["body"]`, `req.body`, destructured from the request or a handler's
  // parameter (as is and renamed); and a destructured body that's parsed passes
  for (const t of ['await db.update(t).set(request["body"])', 'await db.update(t).set(req.body)', 'const { body } = request\nawait db.update(t).set(body)',
    'const { body: b, params } = request\nawait db.update(t).set({ ...b, id: params.id })', 'export async function x({ body }: any, db: any, t: any) { await db.update(t).set(body) }',
    'const handler = async ({ body }: any) => { await db.insert(t).values(body) }']) assert.equal(bodyReads('routes/x/index.ts', t).length, 1, t)
  assert.equal(bodyReads('routes/x/index.ts', 'const { body } = request\nconst p = S.safeParse(body)\nif (body.x) {}').length, 0)
  // (fix 1) the reader's plants: a cast assigned and written whole, .parse(, { data }, a ternary, onConflictDoUpdate's set,
  // a record, `.passthrough ()`
  assert.equal(bodyReads('routes/x/index.ts', 'const b = request.body as { nickname?: string }\nawait db.update(t).set(b)').length, 1)
  assert.equal(bodyReads('routes/users/index.ts', 'const b = request.body as Record<string, unknown>; await db.update(t).set(b)').length, 1)
  assert.deepEqual(wholeWrites('routes/x/index.ts', 'const b = S.parse(request.body); await db.update(t).set(b)').map((f) => f.what), ['b'])
  assert.deepEqual(wholeWrites('routes/x/index.ts', 'const { data } = S.safeParse(request.body); await db.update(t).set(data)').map((f) => f.what), ['data'])
  assert.deepEqual(wholeWrites('routes/x/index.ts', 'const p = S.safeParse(request.body); const v = p.success ? p.data : {}; await db.update(t).set(v)').map((f) => f.what), ['v'])
  assert.deepEqual(wholeWrites('routes/x/index.ts', 'const p = S.safeParse(request.body); await db.insert(t).values({ id: 1 }).onConflictDoUpdate({ target: t.id, set: p.data })').map((f) => f.what), ['p.data'])
  assert.deepEqual(looseSchemas('routes/x/index.ts', 'export const Loose = zz.record(zz.string(), zz.string())').map((f) => f.what), ['z.record('])
  assert.deepEqual(looseSchemas('routes/x/index.ts', 'export const L2 = zy.object({}).passthrough ()').map((f) => f.what), ['.passthrough()'])
  assert.equal(bodyReads('routes/x/index.ts', 'await db.update(user).set(request.body as never)').length, 1)
  assert.equal(bodyReads('routes/x/index.ts', 'const p = RoleSchema.safeParse(request.body ?? {})').length, 0)
  assert.equal(bodyReads('routes/x/index.ts', "const on = (request.body as { on?: unknown } | null)?.on").length, 0)
  assert.equal(bodyReads('routes/x/index.ts', 'const code = request.body?.code').length, 0)
  assert.deepEqual(looseSchemas('schemas/role.ts', 'export const CreateRoleSchema = z.object({ name: z.string() }).passthrough()').map((f) => f.what), ['.passthrough()'])
  assert.deepEqual(wholeWrites('routes/roles/index.ts', 'const parsed = CreateRoleSchema.safeParse(request.body ?? {})\nawait tx.insert(roles).values({ serverId, ...parsed.data })').map((f) => f.what), ['...parsed.data'])
  assert.deepEqual(wholeWrites('routes/roles/index.ts', 'const { name, ...rest } = parsed.data\nconst row = { ...rest, serverId }\nawait tx.insert(roles).values(row)').map((f) => f.what), ['row'])
  assert.deepEqual(wholeWrites('routes/roles/index.ts', 'const changes = { name: parsed.data.name }\nawait db.update(roles).set(changes)').map((f) => f.what), [])
})

// ------------------------------------------------------------ Better Auth's own fields (fix 1)
/** The user's additionalFields in lib/auth.ts, each with its `input`, read from the text (no server, no Better Auth). */
export function additionalFields(text) {
  const at = text.indexOf('additionalFields: {')
  const start = text.indexOf('{', at) + 1
  let depth = 1, end = start
  for (; end < text.length && depth; end++) { if (text[end] === '{') depth++; else if (text[end] === '}') depth-- }
  const block = text.slice(start, end - 1)
  return [...block.matchAll(/^\s*([A-Za-z]\w*):\s*\{([^\n]*)\}/gm)].map((m) => ({ name: m[1], input: /\binput:\s*true\b/.test(m[2]) ? true : /\binput:\s*false\b/.test(m[2]) ? false : null, type: /type:\s*'(\w+)'/.exec(m[2])?.[1] }))
}

test('every field Better Auth adds to an account says whether it is input, and every input field is one UpdateProfileSchema checks', () => {
  const fields = additionalFields(readFileSync(path.join(SRC, 'lib/auth.ts'), 'utf8'))
  console.log(`# Better Auth's additional fields: ${fields.length}, ${fields.filter((f) => f.input).length} input, ${fields.filter((f) => f.input === false).length} not`)
  assert.ok(fields.length > 20, `${fields.length} fields read`)
  assert.deepEqual(fields.filter((f) => f.input === null).map((f) => f.name), [], 'a field with no `input:` takes Better Auth\'s default (input), unchecked: say `input: false`, or `input: true` with its profile schema field')
  const profile = new Set(Object.keys(UpdateProfileSchema.shape))
  assert.deepEqual(fields.filter((f) => f.input && !profile.has(f.name)).map((f) => f.name), [], 'an input field /update-user takes is checked by UpdateProfileSchema (lib/auth.ts\'s before hook): add it there')
  // a made-up field with no input, and an input one the schema doesn't know, are caught
  const made = additionalFields('additionalFields: {\n  role: { type: \'string\', required: false },\n  wingspan: { type: \'number\', input: true },\n}')
  assert.deepEqual([made.filter((f) => f.input === null).map((f) => f.name), made.filter((f) => f.input && !profile.has(f.name)).map((f) => f.name)], [['role'], ['wingspan']])
})
