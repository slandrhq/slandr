// The translating script's workings (0.9.20): what to send, the prompts, the Message Batches, what comes back, the
// checks before anything is written, and the pages for the people who review a language. translate.mjs is its command
// line; translate.test.mjs feeds it a made-up batch. Nothing here reads a key: the API client is handed in (`ctx.api`),
// and translate.mjs makes it from ANTHROPIC_API_KEY alone.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { catalogsOf, lib, pluralOf, written } from './shared.mjs'
import { englishOf, formsFor, glossaryFor, isOrdinal, phraseProblems, readGlossary } from './rules.mjs'
import { wherePhrases } from './where.mjs'

export const MODEL = 'claude-sonnet-5-5'
/** Dollars per million tokens, Claude Sonnet 5.5; a Message Batch costs half of all of it */
export const PRICES = { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 4 }
/** Messages in one request */
export const CHUNK = 300
/** Past this many phrases to repair, the run stops and asks (a wrong prompt, not a few slips) */
export const REPAIR_LIMIT = 500
/** The order a language's namespaces go in: the app's words first, so they set the tone */
export const ORDER = ['app', 'admin', 'shared', 'server']
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other']

export const TARGETS = () => lib.LANGUAGES.filter((l) => l.code !== lib.SOURCE_LANGUAGE).map((l) => l.code)
const hash = (value, n) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, n)
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback)
const writeJson = (file, value) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`) }

export function where(ctx, lang) {
  const { locales } = ctx
  return {
    work: path.join(locales, '.work', lang),
    job: path.join(locales, '.work', lang, 'job.json'),
    review: path.join(locales, 'review'),
    state: path.join(locales, 'review', `${lang}-state.json`),
  }
}

// ── The English, phrase by phrase ────────────────────────────────────────────────────────────────────────────────

/**
 * A namespace's phrases: a key without its plural form (and with its context, "Open_state") is one phrase, with its
 * English as one text or, for a count, its forms ({ one, other }).
 */
export function phrasesOf(catalog) {
  const out = new Map()
  for (const key of Object.keys(catalog).sort()) {
    const [base, cat] = pluralOf(key)
    if (cat && `${base}_other` in catalog) {
      const p = out.get(base) ?? { group: base, forms: {}, value: null, ordinal: isOrdinal(base) }
      p.forms[cat] = String(catalog[key])
      out.set(base, p)
    } else out.set(key, { group: key, forms: null, value: String(catalog[key]), ordinal: false })
  }
  for (const p of out.values()) p.source = hash(p.forms ?? p.value, 8)
  return out
}

/** A phrase's translation in a catalog: its text, or its forms when every one the language needs is there; else null */
export function translationOf(catalog, phrase, lang) {
  if (!phrase.forms) return catalog[phrase.group] ? String(catalog[phrase.group]) : null
  const forms = {}
  for (const c of formsFor(lang, phrase.group)) { if (!catalog[`${phrase.group}_${c}`]) return null; forms[c] = String(catalog[`${phrase.group}_${c}`]) }
  return forms
}
const keyId = (group) => hash(group, 12)

// ── What's been translated, from which English, read and approved (review/<lang>-state.json, tracked) ───────────────

/** { ns: { keyId: { s: English's hash, t: translation's, r: t when read, a: t when approved } } } */
export function readState(ctx, lang) {
  const raw = readJson(where(ctx, lang).state, { phrases: {} })
  const out = {}
  for (const [ns, entries] of Object.entries(raw.phrases ?? {})) {
    out[ns] = {}
    for (const [id, line] of Object.entries(entries)) { const [s, t, r, a] = String(line).split(' '); out[ns][id] = { s, t, r: r === '-' ? null : r, a: a === '-' ? null : a } }
  }
  return out
}
export function writeState(ctx, lang, state) {
  const phrases = {}
  for (const ns of Object.keys(state).sort()) {
    phrases[ns] = {}
    for (const id of Object.keys(state[ns]).sort()) { const e = state[ns][id]; phrases[ns][id] = `${e.s} ${e.t} ${e.r ?? '-'} ${e.a ?? '-'}` }
  }
  writeJson(where(ctx, lang).state, { language: lang, about: 'For each phrase (a hash of its key): the hash of the English it was translated from, of the translation, and of the translation when the second reader read it and when a reviewer approved it (- if not). pnpm i18n:translate keeps it; a phrase whose English changed is sent again.', phrases })
}

/** A phrase's standing in a language: missing, stale (its English changed), done; read and approved when they're current */
export function standing(phrase, catalog, entry, lang) {
  const tr = translationOf(catalog, phrase, lang)
  if (!tr) return { done: false, stale: false, read: false, approved: false, tr: null }
  const t = hash(tr, 8)
  const stale = Boolean(entry && entry.s !== phrase.source)
  return { done: !stale, stale, read: Boolean(entry && entry.r === t && !stale), approved: Boolean(entry && entry.a === t && !stale), tr, t }
}

// ── The glossary and the style, as the translator reads them ─────────────────────────────────────────────────────

export function styleFor(ctx, lang) {
  const file = path.join(ctx.locales, 'STYLE.md')
  if (!existsSync(file)) throw new Error('packages/shared/locales/STYLE.md is missing')
  const sections = readFileSync(file, 'utf8').split(/^## /m).slice(1)
  const every = sections.find((s) => s.startsWith('Every language'))
  const own = sections.find((s) => s.split('\n')[0].includes(`(${lang})`))
  if (!own) throw new Error(`STYLE.md has no section for ${lang} (a heading with “(${lang})” in it)`)
  return `## ${every ?? ''}\n## ${own}`.trim()
}

export function glossaryText(glossary, lang, { proposals = true } = {}) {
  const lines = []
  const kept = glossary.terms.filter((t) => t.kind === 'keep').map((t) => t.term)
  const names = glossary.terms.filter((t) => t.kind === 'name').map((t) => t.term)
  lines.push(`Never translated, written exactly so: ${kept.join(', ')}.`)
  lines.push(`Names that stay names (not translated): ${names.join(', ')}.`)
  lines.push('', 'Slandr’s terms: always the same word for the same thing.')
  for (const t of glossary.terms.filter((x) => x.kind === 'translate')) {
    const own = t[lang]
    const word = proposals && own?.word ? ` → ${own.word}${own.forms?.length ? ` (forms: ${own.forms.join(', ')})` : ''}` : ''
    lines.push(`- ${t.term}${word}: ${t.meaning}`)
  }
  return lines.join('\n')
}

export function glossaryStatus(glossary, lang) { return glossary?.languages?.[lang]?.status ?? 'empty' }

/** GLOSSARY.md, made from glossary.json */
export function glossaryMarkdown(glossary) {
  const langs = TARGETS()
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const out = [
    '# Slandr’s glossary',
    '',
    'Slandr’s own terms, what each means here, and the one word each language uses for it, so a person learns a word once',
    'and finds it the same everywhere. Made from [glossary.json](glossary.json) by `pnpm i18n:translate`: change the',
    'JSON, not this page. A language’s words are proposed by `pnpm i18n:translate --glossary <lang>` (with a reason for',
    'each, on `review/<lang>-glossary.md`), and the user approves them with `--approve-glossary <lang>` before the rest of',
    'that language is translated. The house style is [STYLE.md](STYLE.md).',
    '',
    '**The fixed-name rules.** Brand and company names are never translated. Theme and set names stay as names. A passkey',
    'is each platform’s own word for it. “Experimental” never gets stronger words. What people type (`@everyone`, `from:`)',
    'stays as typed.',
    '',
    '## Where each language is',
    '',
    ...langs.map((l) => `- **${lib.languageOf(l)?.english ?? l} (${l}):** ${({ empty: 'not proposed yet', proposed: 'proposed, waiting for the user', approved: `approved${glossary.languages?.[l]?.approvedAt ? ` ${glossary.languages[l].approvedAt}` : ''}` })[glossaryStatus(glossary, l)] ?? glossaryStatus(glossary, l)}`),
    '',
    '## Kept as they are',
    '',
    '| Name | What it is |',
    '|---|---|',
    ...glossary.terms.filter((t) => t.kind !== 'translate').map((t) => `| ${cell(t.term)} | ${cell(t.meaning)} |`),
    '',
    '## Slandr’s terms',
    '',
    `| Term | What it means in Slandr | ${langs.join(' | ')} |`,
    `|---|---|${langs.map(() => '---').join('|')}|`,
    ...glossary.terms.filter((t) => t.kind === 'translate').map((t) => `| ${cell(t.term)} | ${cell(t.meaning)} | ${langs.map((l) => cell(t[l]?.word)).join(' | ')} |`),
    '',
  ]
  return out.join('\n')
}
export const writeGlossary = (ctx, glossary) => {
  writeJson(path.join(ctx.locales, 'glossary.json'), glossary)
  writeFileSync(path.join(ctx.locales, 'GLOSSARY.md'), glossaryMarkdown(glossary))
}

// ── What to send ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The phrases a language still needs, namespace by namespace, in the order they're drawn (file, then line): missing
 * from its catalog, or translated from English that has changed since. A phrase written the same in two namespaces
 * goes once, and its translation is copied to the other.
 */
export function pending(ctx, lang, { only = null, english = catalogsOf('en', ctx.locales), places = null } = {}) {
  const catalogs = catalogsOf(lang, ctx.locales)
  const state = readState(ctx, lang)
  places ??= wherePhrases(ctx.root, english)
  const seen = new Map()
  const messages = []
  for (const ns of ORDER.filter((n) => n in english && (!only || only.includes(n)))) {
    const list = []
    for (const phrase of phrasesOf(english[ns]).values()) {
      const s = standing(phrase, catalogs[ns] ?? {}, state[ns]?.[keyId(phrase.group)], lang)
      if (s.done) continue
      const sig = `${phrase.group}\0${phrase.source}`
      if (seen.has(sig)) { seen.get(sig).aliases.push({ ns, group: phrase.group }); continue }
      const place = places[ns]?.get(phrase.group) ?? { text: phrase.group, context: null, places: [] }
      const m = { ns, group: phrase.group, phrase, text: place.text, context: place.context, place: place.places[0] ?? null, more: Math.max(0, place.places.length - 1), aliases: [] }
      seen.set(sig, m)
      list.push(m)
    }
    list.sort((a, b) => (a.place ? 0 : 1) - (b.place ? 0 : 1) || (a.place?.file ?? '').localeCompare(b.place?.file ?? '') || (a.place?.line ?? 0) - (b.place?.line ?? 0))
    messages.push(...list)
  }
  return messages
}

/**
 * Requests of about CHUNK messages, each one namespace's, cut between files where a file would spill over (a file
 * larger than a request is cut where it has to be).
 */
export function chunk(messages, size = CHUNK) {
  const chunks = []
  let current = [], ns = null, count = 0
  const flush = () => { if (current.length) chunks.push({ id: `${ns}-${String(++count).padStart(3, '0')}`, ns, messages: current }); current = [] }
  for (let i = 0; i < messages.length;) {
    const m = messages[i]
    if (m.ns !== ns) { flush(); ns = m.ns; count = 0 }
    // the file's run of messages
    let j = i
    while (j < messages.length && messages[j].ns === ns && (messages[j].place?.file ?? '') === (m.place?.file ?? '')) j++
    const run = messages.slice(i, j)
    if (current.length && current.length + run.length > size && current.length >= (size * 2) / 3) flush()
    for (const r of run) { current.push(r); if (current.length >= size) flush() }
    i = j
  }
  flush()
  return chunks
}

const NS_WORDS = { app: 'the app’s words', admin: 'the Control panel’s and Server settings’ words', shared: 'words shared by the app and the server (permissions, form checks)', server: 'the server’s words: errors, emails, notices, public pages' }

/** One message, as the translator reads it */
export function messageLine(m, lang, local, extra = {}) {
  const o = { id: local }
  if (m.phrase.forms) { o.forms = m.phrase.forms; o.need = formsFor(lang, m.group); if (m.phrase.ordinal) o.ordinal = true } else o.en = m.phrase.value
  if (m.context) o.context = m.context
  if (m.place) {
    const short = (o.en ?? o.forms.other).length <= 40 || m.context
    o.where = `L${m.place.line}${m.place.fn ? ` in ${m.place.fn}` : ''}${short ? `: ${m.place.snippet}` : ''}${m.more ? ` (and ${m.more} more place${m.more === 1 ? '' : 's'})` : ''}`
  }
  return JSON.stringify({ ...o, ...extra })
}

export function chunkText(c, lang, lines) {
  const out = [`Namespace: ${c.ns} (${NS_WORDS[c.ns] ?? c.ns})`, '']
  let file = null
  c.messages.forEach((m, i) => {
    const f = m.place?.file ?? '(not found in the code)'
    if (f !== file) { out.push('', `File: ${f}`); file = f }
    out.push(lines[i])
  })
  return out.join('\n').trim()
}

// ── The prompts ──────────────────────────────────────────────────────────────────────────────────────────────────

const PRODUCT = 'Slandr is free software for running a community chat of your own, like Discord: an instance (one installation at one address) holds servers, each with text and voice channels, forums, stages, roles and moderation, and people talk in messages and calls. Its words are short, plain and friendly.'

const FORMAT = `Each message is one line of JSON:
- "id": answer with it.
- "en": the English. A count has "forms" in its place (English's one and other) and "need": the forms your language has (CLDR's plural categories; an "ordinal" count's are ordinal categories, as in 1st, 2nd).
- "context": when present, the same English used in another sense (a "state", a "channel" name, a "kind"): translate it for that sense.
- "where": the file, line and function it's drawn in, and the line of code, for its meaning only. Never translate the code.

Rules:
- Keep every placeholder and tag exactly: {{name}}, {{count}}, {{count, number}}, {{when, datetime}}, $t(…), <1>…</1>, <strong>…</strong>, <br/>. The same ones, as many times. Move them where your sentence needs them; translate the words between a tag's two ends; never translate inside braces or a tag's name.
- For a count give "forms": exactly the "need" categories, each a whole phrase, each with {{count}} (or {{count, number}}) where the English has it, and "text" empty. Where "one" also covers 0 (French, Portuguese), it must read right for 0. "many" is for large round numbers such as 1,000,000.
- For any other message give "text", and "forms" empty.
- Answer every id once, in the language asked for, in its house style and with the glossary's words. Never leave English in a translation, but a name, a brand, or what people type stays as it is. When a short phrase is already right as it is in the language (a name, "OK"), give it unchanged.
- Keep line breaks (\\n) where the English has them.
- Nothing but the JSON the schema asks for.`

export function translatorSystem(ctx, lang, glossary) {
  const info = lib.languageOf(lang)
  return `You translate Slandr’s interface from English into ${info.english} (${info.name}, ${lang}).

${PRODUCT}

${FORMAT}

# House style

${styleFor(ctx, lang)}

# Glossary

${glossaryText(glossary, lang)}`
}

export function readerSystem(ctx, lang, glossary) {
  const info = lib.languageOf(lang)
  return `You are the second reader of Slandr’s interface in ${info.english} (${info.name}, ${lang}): someone fluent who checks a translation against its English.

${PRODUCT}

Each line is JSON: "id"; "en" (the English; a count has "forms" and "need", the categories the language has); "context" (the English used in another sense); "where" (where it's drawn, for meaning only); "tr" (the translation, or "trForms" for a count).

Read each translation for meaning (it says what the English says, nothing lost or added), the glossary's words, the house style and its tone, and the rules: placeholders and tags kept exactly ({{name}}, {{count}}, <1>…</1>, <strong>…</strong>, $t(…)), every "need" form given, no em dash, no English left. Fix only what is wrong; a translation that is right but worded differently from how you'd put it stays.

For each fix give "id", the whole corrected "text" (or "forms" for a count, every "need" category, and "text" empty), and "reason": one short line in English saying what was wrong. Give no entry for a translation that's fine. Nothing but the JSON the schema asks for.

# House style

${styleFor(ctx, lang)}

# Glossary

${glossaryText(glossary, lang)}`
}

const formsSchema = { type: 'array', items: { type: 'object', properties: { category: { type: 'string', enum: CATEGORIES }, text: { type: 'string' } }, required: ['category', 'text'], additionalProperties: false } }
export const TRANSLATION_SCHEMA = { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, forms: formsSchema }, required: ['id', 'text', 'forms'], additionalProperties: false } } }, required: ['items'], additionalProperties: false }
export const READER_SCHEMA = { type: 'object', properties: { fixes: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, forms: formsSchema, reason: { type: 'string' } }, required: ['id', 'text', 'forms', 'reason'], additionalProperties: false } } }, required: ['fixes'], additionalProperties: false }
export const GLOSSARY_SCHEMA = { type: 'object', properties: { terms: { type: 'array', items: { type: 'object', properties: { term: { type: 'string' }, word: { type: 'string' }, forms: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' } }, required: ['term', 'word', 'forms', 'reason'], additionalProperties: false } } }, required: ['terms'], additionalProperties: false }

/** A request's parameters: the system prompt cached (an hour: a batch's requests run over minutes to hours) */
export function params({ system, user, schema, effort = 'medium', maxTokens = 64000 }) {
  return {
    model: MODEL,
    max_tokens: maxTokens,
    thinking: { type: 'adaptive' },
    output_config: { effort, format: { type: 'json_schema', schema } },
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: user }],
  }
}

// ── The estimate (offline: no request counts tokens) ─────────────────────────────────────────────────────────────

/** About how many tokens a text is: English and code at about 3.6 characters a token, Japanese about one a character */
export function tokens(text) {
  const s = String(text)
  const cjk = (s.match(/[\u3000-\u9fff\uff00-\uffef]/g) ?? []).length
  return Math.ceil(cjk * 1.1 + (s.length - cjk) / 3.6)
}
/** How much longer a translation runs than its English, in tokens */
const GROWTH = { es: 1.3, 'pt-BR': 1.3, fr: 1.35, ja: 1.7 }
/** Thinking, as a share of the answer: a guess for adaptive thinking at medium effort */
const THINKING = 0.6

/** One kind of run's tokens and dollars: { requests, input, cacheWrite, cacheRead, output, thinking, standard, batch } */
export function cost({ system, users, outputs, batch = true, cached = true }) {
  const requests = users.length
  if (!requests) return { requests: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, thinking: 0, standard: 0, batch: 0 }
  const s = tokens(system)
  const input = users.reduce((n, u) => n + tokens(u), 0) + (cached ? 0 : s * requests)
  const output = outputs.reduce((n, o) => n + o, 0)
  const thinking = Math.round(output * THINKING)
  const cacheWrite = cached ? s : 0, cacheRead = cached ? s * (requests - 1) : 0
  const standard = (input * PRICES.input + cacheWrite * PRICES.cacheWrite + cacheRead * PRICES.cacheRead + (output + thinking) * PRICES.output) / 1e6
  return { requests, input, cacheWrite, cacheRead, output, thinking, standard, batch: batch ? standard / 2 : standard }
}

/** What a chunk's answer should run to */
const answerTokens = (messages, lang, reading = false) => messages.reduce((n, m) => {
  const english = m.phrase.forms ? formsFor(lang, m.group).map((c) => m.phrase.forms[c] ?? m.phrase.forms.other) : [m.phrase.value]
  const body = english.reduce((k, e) => k + tokens(e) * (GROWTH[lang] ?? 1.3), 0) + 12 + (m.phrase.forms ? english.length * 8 : 0)
  // A second reader answers only for what it fixes: about one line in eight, with its reason
  return n + (reading ? body / 8 + 4 : body)
}, 0)

export function planTranslate(ctx, lang, messages, glossary) {
  const system = translatorSystem(ctx, lang, glossary)
  const chunks = chunk(messages)
  const users = chunks.map((c) => chunkText(c, lang, c.messages.map((m, i) => messageLine(m, lang, `m${i + 1}`))))
  return { system, chunks, users, cost: cost({ system, users, outputs: chunks.map((c) => Math.round(answerTokens(c.messages, lang))) }) }
}

export function estimateText(label, c) {
  const k = (n) => `${Math.round(n).toLocaleString('en-US')}`
  return [
    `${label}: ${c.requests} request${c.requests === 1 ? '' : 's'}`,
    `  input ${k(c.input)} tokens${c.cacheWrite ? `, the cached system prompt written ${k(c.cacheWrite)} and read ${k(c.cacheRead)}` : ''}`,
    `  output ${k(c.output)} tokens, and about ${k(c.thinking)} of thinking (a guess)`,
    `  about $${c.standard.toFixed(2)} at full price${c.batch !== c.standard ? `, $${c.batch.toFixed(2)} as a Message Batch (half)` : ''}`,
  ].join('\n')
}

// ── The jobs: a Message Batch sent, waited for, its answers kept (.work/<lang>/, never tracked) ──────────────────────

const saveJob = (ctx, lang, job) => writeJson(where(ctx, lang).job, job)
export const loadJob = (ctx, lang) => readJson(where(ctx, lang).job, null)

async function submit(ctx, lang, job, requests) {
  const round = { n: job.rounds.length + 1, batchId: null, submitted: new Date().toISOString(), requests: Object.fromEntries(requests.map((r) => [r.custom_id, { local: r.local, kind: r.kind }])) }
  job.rounds.push(round)
  saveJob(ctx, lang, job)
  try {
    const batch = await ctx.api.createBatch(requests.map((r) => ({ custom_id: r.custom_id, params: r.params })))
    round.batchId = batch.id
    ctx.log(`Sent: Message Batch ${batch.id}, ${requests.length} request${requests.length === 1 ? '' : 's'}.`)
  } catch (e) {
    job.rounds.pop()
    saveJob(ctx, lang, job)
    throw e
  }
  saveJob(ctx, lang, job)
}

/** Waits for the newest round's batch and keeps its answers on disk; false when it's still running and we don't wait */
async function collect(ctx, lang, job) {
  const round = job.rounds.at(-1)
  const file = path.join(where(ctx, lang).work, `round-${round.n}.jsonl`)
  if (round.collected && existsSync(file)) return file
  for (;;) {
    const b = await ctx.api.retrieveBatch(round.batchId)
    if (b.processing_status === 'ended') break
    const c = b.request_counts ?? {}
    ctx.log(`Message Batch ${round.batchId}: ${b.processing_status}, ${c.processing ?? '?'} still being answered, ${c.succeeded ?? 0} answered.`)
    if (!ctx.wait) { ctx.log('Run the same command again to fetch it once it has ended (most end within an hour).'); return null }
    await new Promise((r) => setTimeout(r, ctx.interval ?? 60_000))
  }
  const lines = []
  for await (const r of ctx.api.results(round.batchId)) lines.push(JSON.stringify(r))
  writeFileSync(file, `${lines.join('\n')}\n`)
  round.collected = true
  saveJob(ctx, lang, job)
  return file
}

/** Each answer of a round: { custom_id, ok, json, why, usage } */
function answers(file) {
  const out = []
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line)
    const res = r.result ?? {}
    if (res.type !== 'succeeded') { out.push({ custom_id: r.custom_id, ok: false, why: `the request ${res.type ?? 'failed'}${res.error?.error?.message ? `: ${res.error.error.message}` : res.error?.type ? `: ${res.error.type}` : ''}` }); continue }
    const msg = res.message
    const usage = msg.usage ?? {}
    if (msg.stop_reason !== 'end_turn') { out.push({ custom_id: r.custom_id, ok: false, why: msg.stop_reason === 'refusal' ? 'the model declined it' : `the answer stopped early (${msg.stop_reason})`, usage }); continue }
    const text = (msg.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('')
    try { out.push({ custom_id: r.custom_id, ok: true, json: JSON.parse(text), usage }) } catch { out.push({ custom_id: r.custom_id, ok: false, why: 'the answer wasn’t JSON', usage }) }
  }
  return out
}

function addUsage(job, usage) {
  if (!usage) return
  job.usage ??= { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
  job.usage.input += usage.input_tokens ?? 0
  job.usage.cacheWrite += usage.cache_creation_input_tokens ?? 0
  job.usage.cacheRead += usage.cache_read_input_tokens ?? 0
  job.usage.output += usage.output_tokens ?? 0
}
export const spent = (u) => (u ? (u.input * PRICES.input + u.cacheWrite * PRICES.cacheWrite + u.cacheRead * PRICES.cacheRead + u.output * PRICES.output) / 1e6 / 2 : 0)

// ── One answer, checked ──────────────────────────────────────────────────────────────────────────────────────────

/** Short phrases ("Chat", "Total") may read the same as English on purpose; a sentence may not */
const shortPhrase = (s) => (s.replace(/\{\{[^}]*\}\}|<[^>]*>/g, ' ').match(/[A-Za-z]{2,}/g) ?? []).length <= 3

/**
 * An item the translator (or a fix the reader) gave for a message, as catalog keys and values, with what's wrong:
 * { values: { key: text }, errors, warnings, same }. `same`: a short phrase kept as English on purpose.
 */
export function checkItem(lang, m, item, glossary, glossaryTerms = glossaryFor(glossary, lang)) {
  const values = {}, errors = [], warnings = []
  let same = false
  if (m.phrase.forms) {
    const given = new Map((item.forms ?? []).map((f) => [f.category, f.text]))
    for (const c of formsFor(lang, m.group)) {
      const text = given.get(c)
      if (!text) errors.push(`no “${c}” form (${lang} has ${formsFor(lang, m.group).join(', ')})`)
      else values[`${m.group}_${c}`] = text
    }
  } else if (!item.text) errors.push('no translation')
  else values[m.group] = item.text
  const englishCatalog = m.phrase.forms ? Object.fromEntries(Object.entries(m.phrase.forms).map(([c, v]) => [`${m.group}_${c}`, v])) : { [m.group]: m.phrase.value }
  for (const [key, value] of Object.entries(values)) {
    const source = englishOf(englishCatalog, key)
    const found = phraseProblems({ lang, key, value, source, glossaryTerms, glossary })
    let errs = found.errors
    if (errs.length === 1 && errs[0] === 'the same as the English' && !m.phrase.forms && shortPhrase(source)) { errs = []; same = true }
    errors.push(...errs)
    warnings.push(...found.warnings)
  }
  return { values, errors, warnings, same }
}

// ── The main run: translate ──────────────────────────────────────────────────────────────────────────────────────

const describe = (m) => ({ ns: m.ns, group: m.group, phrase: m.phrase, text: m.text, context: m.context, place: m.place, more: m.more, aliases: m.aliases })

/** Refuses until the user has approved the language's glossary */
export function requireGlossary(ctx, lang) {
  const glossary = readGlossary(ctx.locales)
  if (!glossary) throw new Error('No glossary (packages/shared/locales/glossary.json).')
  const status = glossaryStatus(glossary, lang)
  if (status !== 'approved') {
    throw new Error(status === 'proposed'
      ? `${lang}'s glossary is proposed but not approved. Read packages/shared/locales/review/${lang}-glossary.md, change any word in glossary.json, then: pnpm i18n:translate --approve-glossary ${lang}`
      : `${lang} has no glossary yet. First: pnpm i18n:translate --glossary ${lang} --yes (one small request), then approve it.`)
  }
  return glossary
}

export async function translate(ctx, lang, opts = {}) {
  let job = loadJob(ctx, lang)
  if (job && job.kind !== 'translate') throw new Error(`${lang} has a ${job.kind} run in progress (.work/${lang}/job.json): finish it first (pnpm i18n:translate --${job.kind} ${lang}).`)
  const glossary = requireGlossary(ctx, lang)
  if (!job) {
    const messages = pending(ctx, lang, { only: opts.only })
    if (!messages.length) { ctx.log(`${lang}: nothing to translate.`); return { done: true, nothing: true } }
    const plan = planTranslate(ctx, lang, messages, glossary)
    const chunks = opts.limit ? plan.chunks.slice(0, opts.limit) : plan.chunks
    const users = opts.limit ? plan.users.slice(0, opts.limit) : plan.users
    const shown = opts.limit ? cost({ system: plan.system, users, outputs: chunks.map((c) => Math.round(answerTokens(c.messages, lang))) }) : plan.cost
    ctx.log(`${lang}: ${chunks.reduce((n, c) => n + c.messages.length, 0)} phrases to translate${opts.limit ? ` (the first ${chunks.length} of ${plan.chunks.length} requests)` : ''}.`)
    ctx.log(estimateText('Translating', shown))
    if (!opts.yes) { ctx.log('Nothing sent. Add --yes to send it.'); return { done: false, estimate: shown } }
    job = { kind: 'translate', lang, model: MODEL, created: new Date().toISOString(), messages: {}, rounds: [], good: {}, warnings: {}, failures: {}, same: [] }
    const requests = chunks.map((c, k) => {
      const local = {}
      const lines = c.messages.map((m, i) => { const mid = `${c.id}:${i + 1}`; local[`m${i + 1}`] = mid; job.messages[mid] = describe(m); return messageLine(m, lang, `m${i + 1}`) })
      return { custom_id: `t1-${c.id}`, local, kind: 'chunk', params: params({ system: plan.system, user: users[k] ?? chunkText(c, lang, lines), schema: TRANSLATION_SCHEMA, effort: opts.effort ?? 'medium' }) }
    })
    await submit(ctx, lang, job, requests)
  }
  return finishTranslate(ctx, lang, job, glossary, opts)
}

async function finishTranslate(ctx, lang, job, glossary, opts) {
  const glossaryTerms = glossaryFor(glossary, lang)
  for (;;) {
    const round = job.rounds.at(-1)
    if (!round.processed) {
      const file = await collect(ctx, lang, job)
      if (!file) return { done: false, waiting: round.batchId }
      for (const a of answers(file)) {
        const req = round.requests[a.custom_id]
        if (!req) continue
        addUsage(job, a.usage)
        const mids = Object.values(req.local)
        if (!a.ok) { for (const mid of mids) job.failures[mid] = { why: a.why, whole: true }; continue }
        const items = new Map((a.json.items ?? []).map((it) => [it.id, it]))
        for (const [local, mid] of Object.entries(req.local)) {
          const item = items.get(local)
          if (!item) { job.failures[mid] = { why: 'not in the answer', whole: true }; continue }
          const m = job.messages[mid]
          const got = checkItem(lang, m, item, glossary, glossaryTerms)
          if (got.errors.length) { job.failures[mid] = { why: got.errors.join('; '), item }; continue }
          delete job.failures[mid]
          job.good[mid] = got.values
          if (got.warnings.length) job.warnings[mid] = got.warnings
          if (got.same) job.same.push(m.phrase.value)
        }
      }
      round.processed = true
      saveJob(ctx, lang, job)
    }
    const failed = Object.keys(job.failures)
    // One repair round: each phrase that broke a rule asked again alone, with what was wrong; a request that failed
    // whole sent again in smaller pieces
    if (failed.length && job.rounds.length === 1 && !opts.noRepair) {
      if (failed.length > REPAIR_LIMIT && !opts.repair) {
        ctx.log(`${failed.length} phrases came back wrong, more than ${REPAIR_LIMIT}: likely a problem with the prompt, not a few slips. Some of what went wrong:`)
        for (const mid of failed.slice(0, 10)) ctx.log(`  ${job.messages[mid].group}: ${job.failures[mid].why}`)
        ctx.log('Nothing was written. Run again with --repair to ask for them again anyway, or --no-repair to write what came back right.')
        return { done: false, tooMany: failed.length }
      }
      const system = translatorSystem(ctx, lang, glossary)
      const requests = []
      const whole = failed.filter((mid) => job.failures[mid].whole)
      const byNs = Object.groupBy(whole, (mid) => job.messages[mid].ns)
      for (const part of Object.values(byNs).flatMap((list) => Array.from({ length: Math.ceil(list.length / 40) }, (_, i) => list.slice(i * 40, i * 40 + 40)))) {
        const local = Object.fromEntries(part.map((mid, k) => [`m${k + 1}`, mid]))
        const ms = part.map((mid) => job.messages[mid])
        const fake = { ns: ms[0].ns, messages: ms }
        requests.push({ custom_id: `t2-whole-${requests.length + 1}`, local, kind: 'retry', params: params({ system, user: chunkText(fake, lang, ms.map((m, k) => messageLine(m, lang, `m${k + 1}`))), schema: TRANSLATION_SCHEMA, effort: opts.effort ?? 'medium' }) })
      }
      for (const mid of failed.filter((x) => !job.failures[x].whole)) {
        const m = job.messages[mid], f = job.failures[mid]
        const user = `This message’s translation broke a rule: ${f.why}.\nYour answer was: ${JSON.stringify({ text: f.item?.text ?? '', forms: f.item?.forms ?? [] })}\nTranslate it again, keeping every rule.\n\nNamespace: ${m.ns}\n${m.place ? `File: ${m.place.file}\n` : ''}${messageLine(m, lang, 'm1')}`
        requests.push({ custom_id: `t2-${requests.length + 1}`, local: { m1: mid }, kind: 'repair', params: params({ system, user, schema: TRANSLATION_SCHEMA, effort: 'low', maxTokens: 16000 }) })
      }
      const c = cost({ system, users: requests.map((r) => r.params.messages[0].content), outputs: requests.map((r) => Math.round(answerTokens(Object.values(r.local).map((mid) => job.messages[mid]), lang))) })
      ctx.log(`${failed.length} phrase${failed.length === 1 ? '' : 's'} came back wrong: asking again (${requests.length} request${requests.length === 1 ? '' : 's'}, about $${c.batch.toFixed(2)}).`)
      await submit(ctx, lang, job, requests)
      continue
    }
    return applyTranslate(ctx, lang, job, glossary)
  }
}

/** Writes what came back right into the language's catalogs, after the same checks check.mjs makes */
export function applyTranslate(ctx, lang, job, glossary) {
  const english = catalogsOf('en', ctx.locales)
  const catalogs = catalogsOf(lang, ctx.locales)
  const state = readState(ctx, lang)
  const leftOut = Object.entries(job.failures).map(([mid, f]) => ({ ...job.messages[mid], why: f.why }))
  let count = 0
  const now = new Map(ORDER.filter((ns) => ns in english).map((ns) => [ns, phrasesOf(english[ns])]))
  const put = (ns, group, values) => {
    const phrase = now.get(ns)?.get(group)
    if (!phrase) return false
    const catalog = (catalogs[ns] ??= {})
    for (const k of Object.keys(catalog)) if (k === group || pluralOf(k)[0] === group) delete catalog[k]
    Object.assign(catalog, values)
    const tr = translationOf(catalog, phrase, lang)
    ;((state[ns] ??= {})[keyId(group)] = { s: phrase.source, t: hash(tr, 8), r: null, a: null })
    return true
  }
  for (const [mid, values] of Object.entries(job.good)) {
    const m = job.messages[mid]
    const phrase = now.get(m.ns)?.get(m.group)
    if (!phrase || phrase.source !== m.phrase.source) { leftOut.push({ ...m, why: 'its English changed while it was being translated: the next run sends it again' }); continue }
    put(m.ns, m.group, values)
    count++
    for (const a of m.aliases ?? []) {
      const ap = now.get(a.ns)?.get(a.group)
      if (ap && ap.source === m.phrase.source) put(a.ns, a.group, Object.fromEntries(Object.entries(values).map(([k, v]) => [a.group + k.slice(m.group.length), v])))
    }
  }
  // Phrases English no longer has go
  for (const [ns, catalog] of Object.entries(catalogs)) {
    const phrases = now.get(ns)
    if (!phrases) continue
    for (const k of Object.keys(catalog)) if (!phrases.has(k) && !phrases.has(pluralOf(k)[0])) delete catalog[k]
  }
  // The short phrases kept as English on purpose, for the glossary's list (the user reads them on the sheet)
  if (job.same?.length) {
    glossary.sameAsEnglish ??= {}
    glossary.sameAsEnglish[lang] = [...new Set([...(glossary.sameAsEnglish[lang] ?? []), ...job.same])].sort()
    writeGlossary(ctx, glossary)
  }
  for (const [ns, catalog] of Object.entries(catalogs)) {
    if (!Object.keys(catalog).length) continue
    mkdirSync(path.join(ctx.locales, lang), { recursive: true })
    writeFileSync(path.join(ctx.locales, lang, `${ns}.json`), written(catalog))
  }
  writeState(ctx, lang, state)
  writeLeftOut(ctx, lang, leftOut)
  const warned = Object.entries(job.warnings ?? {}).map(([mid, w]) => ({ ...job.messages[mid], why: w.join('; ') }))
  writeList(ctx, `${lang}-warnings.md`, `${lib.languageOf(lang).english}: warnings from the last run`, 'Written, but worth a look (check.mjs prints the same as warnings).', warned)
  archive(ctx, lang, job)
  ctx.log(`${lang}: ${count} phrase${count === 1 ? '' : 's'} written${leftOut.length ? `, ${leftOut.length} left out (English shows; review/${lang}-left-out.md)` : ''}${warned.length ? `, ${warned.length} with warnings (review/${lang}-warnings.md)` : ''}. Spent about $${spent(job.usage).toFixed(2)}.`)
  const gate = runCheck(ctx, lang)
  return { done: true, written: count, leftOut: leftOut.length, warned: warned.length, check: gate }
}

/** check.mjs on the language, as CI runs it */
export function runCheck(ctx, lang) {
  const run = spawnSync(process.execPath, [path.join(ctx.root, 'scripts/i18n/check.mjs'), lang], { encoding: 'utf8', env: { ...process.env, I18N_LOCALES: ctx.locales }, maxBuffer: 64 * 1024 * 1024 })
  const last = (run.stdout ?? '').trim().split('\n').at(-1) ?? ''
  ctx.log(`check.mjs ${lang}: ${last}`)
  if (run.status !== 0) for (const line of (run.stdout ?? '').split('\n').filter((l) => l.startsWith('error')).slice(0, 20)) ctx.log(`  ${line}`)
  return run.status
}

function archive(ctx, lang, job) {
  const w = where(ctx, lang)
  const done = path.join(w.work, 'done', `${job.kind}-${job.created.replace(/[:.]/g, '-')}`)
  mkdirSync(done, { recursive: true })
  for (const r of job.rounds) { const f = path.join(w.work, `round-${r.n}.jsonl`); if (existsSync(f)) renameSync(f, path.join(done, `round-${r.n}.jsonl`)) }
  renameSync(w.job, path.join(done, 'job.json'))
}

const placeOf = (m) => (m.place ? `${m.place.file}:${m.place.line}` : 'not found in the code')
const mdCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>')
const englishCell = (p) => (p.forms ? Object.entries(p.forms).map(([c, v]) => `${c}: ${v}`).join('\n') : p.value)

function writeList(ctx, name, title, lead, list) {
  const file = path.join(ctx.locales, 'review', name)
  if (!list.length) { if (existsSync(file)) rmSync(file); return }
  const lines = [`# ${title}`, '', `${today()}. ${lead}`, '', '| Where | English | Why |', '|---|---|---|', ...list.map((m) => `| ${mdCell(`${m.ns} · ${placeOf(m)}`)} | ${mdCell(englishCell(m.phrase))} | ${mdCell(m.why)} |`), '']
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, lines.join('\n'))
}
const writeLeftOut = (ctx, lang, list) => writeList(ctx, `${lang}-left-out.md`, `${lib.languageOf(lang).english}: phrases left out`, 'These came back wrong twice, so they show in English. The next run asks for them again.', list)

// ── The second reader ────────────────────────────────────────────────────────────────────────────────────────────

/** The translations a second reader hasn't read as they are now */
function readList(ctx, lang, english, catalogs, state, only) {
  const places = wherePhrases(ctx.root, english)
  const out = []
  for (const ns of ORDER.filter((n) => n in english && (!only || only.includes(n)))) {
    const list = []
    for (const phrase of phrasesOf(english[ns]).values()) {
      const s = standing(phrase, catalogs[ns] ?? {}, state[ns]?.[keyId(phrase.group)], lang)
      if (!s.done || s.read) continue
      const place = places[ns]?.get(phrase.group) ?? { text: phrase.group, context: null, places: [] }
      list.push({ ns, group: phrase.group, phrase, text: place.text, context: place.context, place: place.places[0] ?? null, more: Math.max(0, place.places.length - 1), aliases: [], tr: s.tr })
    }
    list.sort((a, b) => (a.place ? 0 : 1) - (b.place ? 0 : 1) || (a.place?.file ?? '').localeCompare(b.place?.file ?? '') || (a.place?.line ?? 0) - (b.place?.line ?? 0))
    out.push(...list)
  }
  return out
}
const readerLine = (m, lang, local) => messageLine(m, lang, local, typeof m.tr === 'string' ? { tr: m.tr } : { trForms: m.tr })

export function planRead(ctx, lang, messages, glossary) {
  const system = readerSystem(ctx, lang, glossary)
  const chunks = chunk(messages)
  const users = chunks.map((c) => chunkText(c, lang, c.messages.map((m, i) => readerLine(m, lang, `m${i + 1}`))))
  return { system, chunks, users, cost: cost({ system, users, outputs: chunks.map((c) => Math.round(answerTokens(c.messages, lang, true))) }) }
}

export async function read(ctx, lang, opts = {}) {
  let job = loadJob(ctx, lang)
  if (job && job.kind !== 'read') throw new Error(`${lang} has a ${job.kind} run in progress (.work/${lang}/job.json): finish it first (pnpm i18n:translate ${lang}).`)
  const glossary = requireGlossary(ctx, lang)
  if (!job) {
    const messages = readList(ctx, lang, catalogsOf('en', ctx.locales), catalogsOf(lang, ctx.locales), readState(ctx, lang), opts.only)
    if (!messages.length) { ctx.log(`${lang}: nothing to read (every translation has been read as it is).`); return { done: true, nothing: true } }
    const plan = planRead(ctx, lang, messages, glossary)
    ctx.log(`${lang}: ${messages.length} translations for the second reader.`)
    ctx.log(estimateText('Reading', plan.cost))
    if (!opts.yes) { ctx.log('Nothing sent. Add --yes to send it.'); return { done: false, estimate: plan.cost } }
    job = { kind: 'read', lang, model: MODEL, created: new Date().toISOString(), messages: {}, rounds: [], fixes: {}, rejected: {}, readOk: [], failures: {} }
    const requests = plan.chunks.map((c, k) => {
      const local = {}
      c.messages.forEach((m, i) => { const mid = `${c.id}:${i + 1}`; local[`m${i + 1}`] = mid; job.messages[mid] = { ...describe(m), tr: m.tr } })
      return { custom_id: `r1-${c.id}`, local, kind: 'chunk', params: params({ system: plan.system, user: plan.users[k], schema: READER_SCHEMA, effort: opts.effort ?? 'medium' }) }
    })
    await submit(ctx, lang, job, requests)
  }
  const round = job.rounds.at(-1)
  if (!round.processed) {
    const file = await collect(ctx, lang, job)
    if (!file) return { done: false, waiting: round.batchId }
    for (const a of answers(file)) {
      const req = round.requests[a.custom_id]
      if (!req) continue
      addUsage(job, a.usage)
      if (!a.ok) { for (const mid of Object.values(req.local)) job.failures[mid] = a.why; continue }
      const fixes = new Map((a.json.fixes ?? []).map((f) => [f.id, f]))
      for (const [local, mid] of Object.entries(req.local)) {
        const f = fixes.get(local)
        if (!f) { job.readOk.push(mid); continue }
        const got = checkItem(lang, job.messages[mid], f, glossary)
        if (got.errors.length) { job.rejected[mid] = { fix: f, why: got.errors.join('; ') }; job.readOk.push(mid); continue }
        job.fixes[mid] = { values: got.values, reason: f.reason }
      }
    }
    round.processed = true
    saveJob(ctx, lang, job)
  }
  return applyRead(ctx, lang, job)
}

export function applyRead(ctx, lang, job) {
  const english = catalogsOf('en', ctx.locales)
  const catalogs = catalogsOf(lang, ctx.locales)
  const state = readState(ctx, lang)
  const now = new Map(ORDER.filter((ns) => ns in english).map((ns) => [ns, phrasesOf(english[ns])]))
  const changes = []
  const markRead = (m) => {
    const phrase = now.get(m.ns)?.get(m.group)
    const tr = phrase && translationOf(catalogs[m.ns] ?? {}, phrase, lang)
    if (!tr) return
    const e = ((state[m.ns] ??= {})[keyId(m.group)] ??= { s: phrase.source, t: hash(tr, 8), r: null, a: null })
    e.t = hash(tr, 8)
    e.r = e.t
  }
  for (const [mid, fix] of Object.entries(job.fixes)) {
    const m = job.messages[mid]
    const phrase = now.get(m.ns)?.get(m.group)
    const catalog = catalogs[m.ns] ?? {}
    // Only over the translation it read: a phrase changed since stays for the next read
    if (!phrase || phrase.source !== m.phrase.source || hash(translationOf(catalog, phrase, lang), 8) !== hash(m.tr, 8)) continue
    for (const k of Object.keys(catalog)) if (k === m.group || pluralOf(k)[0] === m.group) delete catalog[k]
    Object.assign(catalog, fix.values)
    catalogs[m.ns] = catalog
    changes.push({ ...m, before: m.tr, after: translationOf(catalog, phrase, lang), reason: fix.reason })
    markRead(m)
  }
  for (const mid of job.readOk) {
    const m = job.messages[mid]
    const phrase = now.get(m.ns)?.get(m.group)
    if (phrase && phrase.source === m.phrase.source && hash(translationOf(catalogs[m.ns] ?? {}, phrase, lang), 8) === hash(m.tr, 8)) markRead(m)
  }
  for (const [ns, catalog] of Object.entries(catalogs)) if (Object.keys(catalog).length) writeFileSync(path.join(ctx.locales, lang, `${ns}.json`), written(catalog))
  writeState(ctx, lang, state)
  const show = (v) => (typeof v === 'string' ? v : Object.entries(v ?? {}).map(([c, x]) => `${c}: ${x}`).join('\n'))
  const lines = [`# ${lib.languageOf(lang).english}: the second reader’s changes`, '', `${today()}. ${changes.length} change${changes.length === 1 ? '' : 's'} made, out of ${Object.keys(job.messages).length} translations read${Object.keys(job.rejected).length ? `; ${Object.keys(job.rejected).length === 1 ? '1 fix broke a rule and wasn’t made' : `${Object.keys(job.rejected).length} fixes broke a rule and weren’t made`} (at the end)` : ''}.`, '', '| Where | English | Before | After | Why |', '|---|---|---|---|---|',
    ...changes.map((c) => `| ${mdCell(`${c.ns} · ${placeOf(c)}`)} | ${mdCell(englishCell(c.phrase))} | ${mdCell(show(c.before))} | ${mdCell(show(c.after))} | ${mdCell(c.reason)} |`)]
  if (Object.keys(job.rejected).length) {
    lines.push('', '## Fixes not made', '', '| Where | English | The fix | What it broke |', '|---|---|---|---|')
    for (const [mid, r] of Object.entries(job.rejected)) { const m = job.messages[mid]; lines.push(`| ${mdCell(`${m.ns} · ${placeOf(m)}`)} | ${mdCell(englishCell(m.phrase))} | ${mdCell(r.fix.text || (r.fix.forms ?? []).map((f) => `${f.category}: ${f.text}`).join('\n'))} | ${mdCell(r.why)} |`) }
  }
  if (Object.keys(job.failures).length) lines.push('', `${Object.keys(job.failures).length} translations weren’t read (a request failed): the next --read sends them again.`)
  mkdirSync(path.join(ctx.locales, 'review'), { recursive: true })
  writeFileSync(path.join(ctx.locales, 'review', `${lang}-changes.md`), `${lines.join('\n')}\n`)
  archive(ctx, lang, job)
  ctx.log(`${lang}: the second reader read ${Object.keys(job.messages).length - Object.keys(job.failures).length}, changed ${changes.length} (review/${lang}-changes.md). Spent about $${spent(job.usage).toFixed(2)}.`)
  const gate = runCheck(ctx, lang)
  return { done: true, changed: changes.length, check: gate }
}

// ── The glossary's first words ───────────────────────────────────────────────────────────────────────────────────

/** Up to three short English phrases with the term in them, so the proposal fits how Slandr uses it */
function examples(term, english) {
  const re = new RegExp(`(?<![\\w@])(?:${term.en.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?!\\w)`, term.case ? '' : 'i')
  const found = []
  for (const catalog of Object.values(english)) for (const v of Object.values(catalog)) if (re.test(v) && v.length < 90 && !found.includes(v)) found.push(v)
  return found.sort((a, b) => a.length - b.length).filter((_, i) => i % 3 === 0).slice(0, 3)
}

export function glossaryRequest(ctx, lang, glossary) {
  const info = lib.languageOf(lang)
  const english = catalogsOf('en', ctx.locales)
  const terms = glossary.terms.filter((t) => t.kind === 'translate')
  const system = `You choose the fixed words Slandr’s interface uses in ${info.english} (${info.name}, ${lang}) for its own terms, before the rest is translated with them.

${PRODUCT}

For each term give: "term" (as given), "word" (the one word or phrase to use, as it would appear in a sentence, lower case unless the language capitalizes it there or the term is a name or rank written with a capital), "forms" (every form a translation might use: singular and plural, and gender or other inflections, so a checker finds the word in any sentence; the "word" among them), and "reason" (one short line in English: why this word, and what you passed over). Prefer the words Discord, Mastodon and the platforms use in ${info.english} where they mean the same; follow the house style below. Nothing but the JSON the schema asks for.

# House style

${styleFor(ctx, lang)}`
  const user = [`Never translated, written as they are: ${glossary.terms.filter((t) => t.kind !== 'translate').map((t) => t.term).join(', ')}.`, '', 'The terms:', ...terms.map((t) => JSON.stringify({ term: t.term, meaning: t.meaning, english: t.en, used: examples(t, english) }))].join('\n')
  return { system, user, terms }
}

export async function proposeGlossary(ctx, lang, opts = {}) {
  const glossary = readGlossary(ctx.locales)
  if (!glossary) throw new Error('No glossary (packages/shared/locales/glossary.json).')
  if (glossaryStatus(glossary, lang) === 'approved' && !opts.again) throw new Error(`${lang}'s glossary is approved already. To propose it again (and approve again): --glossary ${lang} --again`)
  const { system, user, terms } = glossaryRequest(ctx, lang, glossary)
  const c = cost({ system, users: [user], outputs: [terms.length * 45], batch: false, cached: false })
  ctx.log(`${lang}: proposing ${terms.length} terms' words in one request.`)
  ctx.log(estimateText('The glossary', c))
  if (!opts.yes) { ctx.log('Nothing sent. Add --yes to send it.'); return { done: false, estimate: c } }
  const msg = await ctx.api.create({ ...params({ system, user, schema: GLOSSARY_SCHEMA, effort: 'high', maxTokens: 32000 }), system })
  if (msg.stop_reason !== 'end_turn') throw new Error(`The glossary's answer stopped early (${msg.stop_reason}); nothing written.`)
  const json = JSON.parse((msg.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(''))
  const byTerm = new Map((json.terms ?? []).map((t) => [t.term, t]))
  const missing = []
  for (const t of terms) {
    const p = byTerm.get(t.term)
    if (!p?.word) { missing.push(t.term); continue }
    t[lang] = { word: p.word, forms: [...new Set([p.word, ...(p.forms ?? [])])], reason: p.reason ?? '' }
  }
  glossary.languages[lang] = { status: 'proposed', proposedAt: today(), model: MODEL }
  writeGlossary(ctx, glossary)
  writeGlossaryReview(ctx, lang, glossary)
  const u = msg.usage ?? {}
  ctx.log(`${lang}: ${terms.length - missing.length} words proposed${missing.length ? `, ${missing.length} without one (${missing.join(', ')}): fill them in glossary.json` : ''}. Read packages/shared/locales/review/${lang}-glossary.md, change any word in glossary.json, then --approve-glossary ${lang}. Spent about $${(((u.input_tokens ?? 0) * PRICES.input + (u.cache_creation_input_tokens ?? 0) * PRICES.cacheWrite + (u.cache_read_input_tokens ?? 0) * PRICES.cacheRead + (u.output_tokens ?? 0) * PRICES.output) / 1e6).toFixed(2)}.`)
  return { done: true, missing }
}

export function writeGlossaryReview(ctx, lang, glossary) {
  const info = lib.languageOf(lang)
  const lines = [`# ${info.english}: the glossary’s proposed words`, '',
    `${glossary.languages?.[lang]?.proposedAt ?? today()}. One fixed word for each of Slandr’s terms, used everywhere the rest of ${info.english} is translated. Read each with its reason; to change one, edit its \`word\` and \`forms\` under \`"${lang}"\` in packages/shared/locales/glossary.json (forms: every inflection a sentence might use, so check.mjs finds it). Then approve them all: \`pnpm i18n:translate --approve-glossary ${lang}\`.`, '',
    `| English | What it means in Slandr | Proposed | Its forms | Why |`, '|---|---|---|---|---|',
    ...glossary.terms.filter((t) => t.kind === 'translate').map((t) => `| ${mdCell(t.term)} | ${mdCell(t.meaning)} | ${mdCell(t[lang]?.word)} | ${mdCell((t[lang]?.forms ?? []).join(', '))} | ${mdCell(t[lang]?.reason)} |`), '']
  mkdirSync(path.join(ctx.locales, 'review'), { recursive: true })
  writeFileSync(path.join(ctx.locales, 'review', `${lang}-glossary.md`), lines.join('\n'))
}

export function approveGlossary(ctx, lang) {
  const glossary = readGlossary(ctx.locales)
  if (!glossary) throw new Error('No glossary (packages/shared/locales/glossary.json).')
  if (glossaryStatus(glossary, lang) === 'empty') throw new Error(`${lang} has no proposed words to approve: pnpm i18n:translate --glossary ${lang} --yes`)
  const empty = glossary.terms.filter((t) => t.kind === 'translate' && !t[lang]?.word).map((t) => t.term)
  if (empty.length) throw new Error(`These terms have no ${lang} word yet; fill them in glossary.json first: ${empty.join(', ')}`)
  for (const t of glossary.terms.filter((x) => x.kind === 'translate')) t[lang].forms = [...new Set([t[lang].word, ...(t[lang].forms ?? [])])]
  glossary.languages[lang] = { ...glossary.languages[lang], status: 'approved', approvedAt: today() }
  writeGlossary(ctx, glossary)
  ctx.log(`${lang}: the glossary is approved. The translation can start: pnpm i18n:translate --estimate ${lang}, then pnpm i18n:translate ${lang} --yes`)
}

// ── The reviewer's sheet, the status, approving a reviewed language ──────────────────────────────────────────────

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function sheet(ctx, lang) {
  const info = lib.languageOf(lang)
  const english = catalogsOf('en', ctx.locales)
  const catalogs = catalogsOf(lang, ctx.locales)
  const state = readState(ctx, lang)
  const glossary = readGlossary(ctx.locales)
  const places = wherePhrases(ctx.root, english)
  const groups = new Map()
  let n = 0, done = 0
  for (const ns of ORDER.filter((x) => x in english)) {
    for (const phrase of phrasesOf(english[ns]).values()) {
      const place = places[ns]?.get(phrase.group)?.places[0]
      const heading = `${ns} · ${place?.file ?? 'not found in the code'}`
      const s = standing(phrase, catalogs[ns] ?? {}, state[ns]?.[keyId(phrase.group)], lang)
      if (s.done) done++
      const list = groups.get(heading) ?? []
      list.push({ phrase, s, line: place?.line })
      groups.set(heading, list)
    }
  }
  const sorted = [...groups.entries()].sort((a, b) => ORDER.indexOf(a[0].split(' · ')[0]) - ORDER.indexOf(b[0].split(' · ')[0]) || a[0].localeCompare(b[0]))
  const show = (v) => (typeof v === 'string' ? v : Object.entries(v).map(([c, x]) => `${c}: ${x}`).join('\n'))
  const terms = (glossary?.terms ?? []).filter((t) => t.kind === 'translate')
  const md = [`# ${info.english} (${info.name}): the reviewer’s sheet`, '',
    `${today()}. Every phrase of Slandr in English and in ${info.english}, grouped by where it shows (the file it’s drawn in). ${done} of ${[...groups.values()].reduce((k, l) => k + l.length, 0)} translated; a line marked *(English shows)* isn’t yet. Mark a line by its number. The house style is STYLE.md’s section for ${info.english}, and the glossary’s words (${glossaryStatus(glossary, lang)}) are first.`, '',
    '## The glossary', '', '| English | ' + info.english + ' |', '|---|---|', ...terms.map((t) => `| ${mdCell(t.term)} | ${mdCell(t[lang]?.word)} |`), '']
  const html = [`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(info.english)}: the reviewer’s sheet</title>`,
    '<style>body{font:15px/1.45 system-ui,sans-serif;margin:24px auto;max-width:1100px;padding:0 16px;color:#1d1d1f;background:#fff}table{border-collapse:collapse;width:100%;margin:8px 0 24px}td,th{border:1px solid #d0d0d6;padding:6px 8px;vertical-align:top;text-align:left;white-space:pre-wrap}th{background:#f3f3f6}td.n{color:#777;width:3em;text-align:right}td.missing{color:#a33;font-style:italic}h2{margin-top:32px;font-size:17px}</style></head><body>',
    `<h1>${esc(info.english)} (${esc(info.name)}): the reviewer’s sheet</h1><p>${esc(today())}. ${done} phrases translated. Grouped by where each shows; mark a line by its number. The glossary’s words (${esc(glossaryStatus(glossary, lang))}) are first.</p>`,
    '<h2>The glossary</h2><table><tr><th>English</th><th>' + esc(info.english) + '</th></tr>', ...terms.map((t) => `<tr><td>${esc(t.term)}</td><td lang="${lang}">${esc(t[lang]?.word)}</td></tr>`), '</table>']
  for (const [heading, list] of sorted) {
    list.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
    md.push(`## ${heading}`, '', `| # | English | ${info.english} |`, '|---|---|---|')
    html.push(`<h2>${esc(heading)}</h2><table><tr><th>#</th><th>English</th><th>${esc(info.english)}</th></tr>`)
    for (const row of list) {
      n++
      const tr = row.s.tr && !row.s.stale ? show(row.s.tr) : null
      md.push(`| ${n} | ${mdCell(englishCell(row.phrase))} | ${tr ? mdCell(tr) : '*(English shows)*'} |`)
      html.push(`<tr id="p${n}"><td class="n">${n}</td><td>${esc(englishCell(row.phrase))}</td>${tr ? `<td lang="${lang}">${esc(tr)}</td>` : '<td class="missing">(English shows)</td>'}</tr>`)
    }
    md.push('')
    html.push('</table>')
  }
  html.push('</body></html>')
  mkdirSync(path.join(ctx.locales, 'review'), { recursive: true })
  writeFileSync(path.join(ctx.locales, 'review', `${lang}-sheet.md`), md.join('\n'))
  writeFileSync(path.join(ctx.locales, 'review', `${lang}-sheet.html`), `${html.join('\n')}\n`)
  ctx.log(`${lang}: review/${lang}-sheet.md and review/${lang}-sheet.html, ${n} phrases.`)
  return { phrases: n, done }
}

export function status(ctx) {
  const english = catalogsOf('en', ctx.locales)
  const glossary = readGlossary(ctx.locales)
  const rows = []
  ctx.log('Language  Glossary  Namespace  Phrases  Translated  Stale  Read  Approved  Run')
  for (const lang of TARGETS()) {
    const catalogs = catalogsOf(lang, ctx.locales)
    const state = readState(ctx, lang)
    const job = loadJob(ctx, lang)
    for (const ns of ORDER.filter((x) => x in english)) {
      const r = { lang, ns, phrases: 0, done: 0, stale: 0, read: 0, approved: 0 }
      for (const phrase of phrasesOf(english[ns]).values()) {
        const s = standing(phrase, catalogs[ns] ?? {}, state[ns]?.[keyId(phrase.group)], lang)
        r.phrases++; if (s.done) r.done++; if (s.stale) r.stale++; if (s.read) r.read++; if (s.approved) r.approved++
      }
      rows.push(r)
      const pct = (k) => `${k}`.padStart(5) + ` ${String(r.phrases ? Math.floor((100 * k) / r.phrases) : 100).padStart(3)}%`
      ctx.log(`${lang.padEnd(9)} ${glossaryStatus(glossary, lang).padEnd(9)} ${ns.padEnd(10)} ${String(r.phrases).padStart(7)}  ${pct(r.done)} ${String(r.stale).padStart(6)} ${pct(r.read)} ${pct(r.approved)}  ${job ? `${job.kind}, batch ${job.rounds.at(-1)?.batchId ?? '?'}` : ''}`)
    }
  }
  return rows
}

/** A reviewer signed off: the language's current translations (or one namespace's) are marked approved */
export function approve(ctx, lang, only = null) {
  const english = catalogsOf('en', ctx.locales)
  const catalogs = catalogsOf(lang, ctx.locales)
  const state = readState(ctx, lang)
  let n = 0
  for (const ns of ORDER.filter((x) => x in english && (!only || only.includes(x)))) {
    for (const phrase of phrasesOf(english[ns]).values()) {
      const e = state[ns]?.[keyId(phrase.group)]
      const s = standing(phrase, catalogs[ns] ?? {}, e, lang)
      if (!s.done) continue
      const entry = ((state[ns] ??= {})[keyId(phrase.group)] ??= { s: phrase.source, t: s.t, r: null, a: null })
      entry.t = s.t
      entry.a = s.t
      n++
    }
  }
  writeState(ctx, lang, state)
  ctx.log(`${lang}: ${n} translations marked approved. When a whole language is, its status in packages/shared/src/i18n/languages.ts becomes 'reviewed' (and check.mjs then wants every phrase).`)
  return n
}

/** --estimate: what each run would cost now, offline */
export function estimate(ctx, lang) {
  const glossary = readGlossary(ctx.locales)
  if (!glossary) throw new Error('No glossary (packages/shared/locales/glossary.json).')
  const english = catalogsOf('en', ctx.locales)
  const places = wherePhrases(ctx.root, english)
  const g = glossaryRequest(ctx, lang, glossary)
  const gc = cost({ system: g.system, users: [g.user], outputs: [g.terms.length * 45], batch: false, cached: false })
  const messages = pending(ctx, lang, { english, places })
  const t = planTranslate(ctx, lang, messages, glossary)
  // The second reader reads every translation: as yet unmade ones counted at the English's length, grown
  const r = planRead(ctx, lang, messages.map((m) => ({ ...m, tr: m.phrase.forms ? Object.fromEntries(formsFor(lang, m.group).map((c) => [c, m.phrase.forms[c] ?? m.phrase.forms.other])) : m.phrase.value })), glossary)
  const status = glossaryStatus(glossary, lang)
  ctx.log(`${lib.languageOf(lang).english} (${lang}): ${messages.length} phrases to translate in ${t.chunks.length} requests (model ${MODEL}; $${PRICES.input} / $${PRICES.output} a million tokens in and out, cache reads $${PRICES.cacheRead}, a batch half). The glossary is ${status}.`)
  if (status !== 'approved') ctx.log(estimateText('The glossary (one request, at full price)', gc))
  ctx.log(estimateText('Translating', t.cost))
  ctx.log(estimateText('The second reader', r.cost))
  const total = (status !== 'approved' ? gc.batch : 0) + t.cost.batch + r.cost.batch
  ctx.log(`All of it: about $${total.toFixed(2)}, and a repair round for what comes back wrong (cents).`)
  return { lang, phrases: messages.length, requests: t.chunks.length, glossary: status !== 'approved' ? gc : null, translate: t.cost, read: r.cost, total }
}
