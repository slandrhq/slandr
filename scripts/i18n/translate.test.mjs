// The translating script's own tests (0.9.20), with no network: a made-up Message Batch answers, and the whole write
// path runs on a copy of the catalogs, never the repository's.
//   node --test scripts/i18n/translate.test.mjs
// The copy goes in I18N_TEST_TMP when it's set, else node_modules/.cache/translate-test (on disk: /tmp is memory on
// the machines this is built on).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LOCALES, root } from './shared.mjs'
import * as T from './translating.mjs'

const tmp = path.resolve(process.env.I18N_TEST_TMP ?? path.join(root, 'node_modules/.cache/translate-test'))
const locales = path.join(tmp, 'locales')
rmSync(locales, { recursive: true, force: true })
mkdirSync(locales, { recursive: true })
for (const f of ['en', 'en-XA', 'glossary.json', 'STYLE.md']) cpSync(path.join(LOCALES, f), path.join(locales, f), { recursive: true })
// The copy's glossary as it was before any language's words were proposed, whatever the repository's holds now
{
  const g = JSON.parse(readFileSync(path.join(locales, 'glossary.json'), 'utf8'))
  for (const lang of Object.keys(g.languages)) {
    g.languages[lang] = { status: 'empty' }
    for (const term of g.terms) if (term[lang]) term[lang] = { word: '', forms: [], reason: '' }
  }
  writeFileSync(path.join(locales, 'glossary.json'), `${JSON.stringify(g, null, 2)}\n`)
}

/** A made-up API: batches end at once (or after `pending` looks), answered by `answer(request, round)` */
function fakeApi(answer, { pending = 0 } = {}) {
  const batches = new Map()
  const calls = { created: [], retrieved: 0, create: 0 }
  return {
    calls,
    async createBatch(requests) { const id = `msgbatch_${batches.size + 1}`; batches.set(id, { requests, looks: 0 }); calls.created.push({ id, requests }); return { id, processing_status: 'in_progress' } },
    async retrieveBatch(id) { calls.retrieved++; const b = batches.get(id); b.looks++; return { id, processing_status: b.looks > pending ? 'ended' : 'in_progress', request_counts: { processing: 1, succeeded: 0 } } },
    async *results(id) { const b = batches.get(id); for (const r of b.requests) yield { custom_id: r.custom_id, result: answer(r, id) } },
    async create(p) { calls.create++; return answerGlossary(p) },
  }
}
const noApi = { createBatch() { throw new Error('sent') }, retrieveBatch() { throw new Error('sent') }, results() { throw new Error('sent') }, create() { throw new Error('sent') } }
const ok = (json) => ({ type: 'succeeded', message: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(json) }], usage: { input_tokens: 1000, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, output_tokens: 800 } } })
const linesOf = (r) => r.params.messages[0].content.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
/** A made-up translation: the English marked, every placeholder and tag kept */
const fakeItem = (o, lang) => (o.forms ? { id: o.id, text: '', forms: o.need.map((c) => ({ category: c, text: `[${lang}] ${o.forms[c] ?? o.forms.other}` })) } : { id: o.id, text: `[${lang}] ${o.en}`, forms: [] })
function answerGlossary(p) {
  const terms = p.messages[0].content.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
  const lang = p.system.match(/\(([^()]*), ([a-zA-Z-]+)\)/)[2]
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ terms: terms.map((t) => ({ term: t.term, word: `${lang}:${t.term}`, forms: [`${lang}:${t.term}`], reason: 'the usual word' })) }) }], usage: { input_tokens: 5000, output_tokens: 4000 } }
}
const logs = []
const ctxOf = (api, extra = {}) => ({ root, locales, api, log: (s) => logs.push(s), wait: true, interval: 0, ...extra })

const m = (ns, file, i) => ({ ns, group: `${file}-${i}`, phrase: { group: `${file}-${i}`, forms: null, value: `${file} ${i}`, source: 'x' }, place: { file, line: i } })

test('chunks of about 300, one namespace each, cut between files', () => {
  const list = [...Array.from({ length: 250 }, (_, i) => m('app', 'a.tsx', i)), ...Array.from({ length: 100 }, (_, i) => m('app', 'b.tsx', i)), ...Array.from({ length: 400 }, (_, i) => m('app', 'c.tsx', i)), ...Array.from({ length: 10 }, (_, i) => m('admin', 'd.tsx', i))]
  const chunks = T.chunk(list)
  assert.deepEqual(chunks.map((c) => [c.id, c.messages.length]), [['app-001', 250], ['app-002', 300], ['app-003', 200], ['admin-001', 10]])
  for (const c of chunks) assert.equal(new Set(c.messages.map((x) => x.ns)).size, 1)
  // a.tsx alone in the first: b.tsx didn't spill across
  assert.deepEqual([...new Set(chunks[0].messages.map((x) => x.place.file))], ['a.tsx'])
  assert.equal(chunks.reduce((n, c) => n + c.messages.length, 0), list.length)
})

test('a count’s forms go together, as the language’s categories', () => {
  const phrases = T.phrasesOf({ '{{count}} files_one': '{{count}} file', '{{count}} files_other': '{{count}} files', Open_state: 'Open', '{{count}}th in line_ordinal_one': '{{count}}st in line', '{{count}}th in line_ordinal_two': '{{count}}nd in line', '{{count}}th in line_ordinal_few': '{{count}}rd in line', '{{count}}th in line_ordinal_other': '{{count}}th in line' })
  assert.deepEqual([...phrases.keys()].sort(), ['Open_state', '{{count}} files', '{{count}}th in line_ordinal'])
  const files = phrases.get('{{count}} files')
  assert.deepEqual(files.forms, { one: '{{count}} file', other: '{{count}} files' })
  const line = (lang, group) => JSON.parse(T.messageLine({ group, phrase: phrases.get(group), context: null, place: null }, lang, 'm1'))
  assert.deepEqual(line('es', '{{count}} files').need, ['one', 'many', 'other'])
  assert.deepEqual(line('ja', '{{count}} files').need, ['other'])
  assert.deepEqual(line('es', '{{count}}th in line_ordinal').need, ['other'])
  assert.deepEqual(line('fr', '{{count}}th in line_ordinal').need, ['one', 'other'])
  // A form missing is an error; a form the language hasn't got isn't written
  const m1 = { group: '{{count}} files', phrase: files }
  const half = T.checkItem('es', m1, { text: '', forms: [{ category: 'one', text: '{{count}} archivo' }, { category: 'other', text: '{{count}} archivos' }, { category: 'two', text: 'x' }] }, null)
  assert.match(half.errors.join(), /no “many” form/)
  const whole = T.checkItem('es', m1, { text: '', forms: ['one', 'many', 'other'].map((c) => ({ category: c, text: `{{count}} archivo${c === 'one' ? '' : 's'}` })) }, null)
  assert.deepEqual(whole.errors, [])
  assert.deepEqual(Object.keys(whole.values), ['{{count}} files_one', '{{count}} files_many', '{{count}} files_other'])
  // A placeholder lost is an error; a short phrase the same as its English is kept on purpose, a sentence isn't
  assert.match(T.checkItem('es', { group: 'Hi {{name}}', phrase: { forms: null, value: 'Hi {{name}}' } }, { text: 'Hola', forms: [] }, null).errors.join(), /placeholders/)
  assert.equal(T.checkItem('es', { group: 'Total', phrase: { forms: null, value: 'Total' } }, { text: 'Total', forms: [] }, null).same, true)
  assert.match(T.checkItem('es', { group: 'Open the door now please', phrase: { forms: null, value: 'Open the door now please' } }, { text: 'Open the door now please', forms: [] }, null).errors.join(), /same as the English/)
})

test('a translation is current while its English is the one it was made from', () => {
  const phrase = T.phrasesOf({ '{{count}} files_one': '{{count}} file', '{{count}} files_other': '{{count}} files' }).get('{{count}} files')
  const catalog = { '{{count}} files_one': '{{count}} archivo', '{{count}} files_many': '{{count}} de archivos', '{{count}} files_other': '{{count}} archivos' }
  const s = T.standing(phrase, catalog, null, 'es')
  assert.equal(s.done, true)
  const entry = { s: phrase.source, t: s.t, r: s.t, a: null }
  assert.deepEqual([T.standing(phrase, catalog, entry, 'es').done, T.standing(phrase, catalog, entry, 'es').read], [true, true])
  // The English's singular changed: the translation is stale, and it's sent again
  const changed = T.phrasesOf({ '{{count}} files_one': 'one file', '{{count}} files_other': '{{count}} files' }).get('{{count}} files')
  assert.notEqual(changed.source, phrase.source)
  assert.deepEqual([T.standing(changed, catalog, entry, 'es').done, T.standing(changed, catalog, entry, 'es').stale], [false, true])
  // A form missing: not translated
  assert.equal(T.standing(phrase, { '{{count}} files_one': 'x', '{{count}} files_other': 'y' }, null, 'es').done, false)
})

test('the estimate works offline', () => {
  const e = T.estimate(ctxOf(noApi), 'es')
  assert.ok(e.phrases > 5000 && e.requests >= 20)
  assert.ok(e.translate.input > 0 && e.translate.output > 0)
  assert.equal(e.translate.batch, e.translate.standard / 2)
  assert.ok(e.glossary && e.glossary.cacheWrite === 0)
  assert.ok(logs.some((l) => /as a Message Batch/.test(l)))
})

test('the translation refuses to start before the glossary is approved', async () => {
  const api = fakeApi(() => ok({ items: [] }))
  await assert.rejects(T.translate(ctxOf(api), 'es', { yes: true, only: ['shared'] }), /no glossary yet/)
  await T.proposeGlossary(ctxOf(api), 'es', { yes: true })
  assert.equal(api.calls.create, 1)
  assert.ok(existsSync(path.join(locales, 'review/es-glossary.md')))
  assert.match(readFileSync(path.join(locales, 'GLOSSARY.md'), 'utf8'), /es:server/)
  await assert.rejects(T.translate(ctxOf(api), 'es', { yes: true, only: ['shared'] }), /proposed but not approved/)
  assert.equal(api.calls.created.length, 0)
  T.approveGlossary(ctxOf(api), 'es')
  assert.equal(JSON.parse(readFileSync(path.join(locales, 'glossary.json'), 'utf8')).languages.es.status, 'approved')
})

test('without --yes nothing is sent', async () => {
  const r = await T.translate(ctxOf(noApi), 'es', { only: ['shared'] })
  assert.equal(r.done, false)
  assert.ok(r.estimate.requests >= 1)
})

test('a made-up batch through the whole write path: checks, one repair round, the catalog, the state', async () => {
  const english = JSON.parse(readFileSync(path.join(locales, 'en/shared.json'), 'utf8'))
  // Two phrases of the first request with a placeholder: one comes back wrong once, the other twice
  let mends = null, breaks = null
  const answer = (r) => {
    const round = r.custom_id.startsWith('t2') ? 2 : 1
    if (r.custom_id === 't1-shared-001') [mends, breaks] = linesOf(r).filter((o) => o.en && /\{\{\w+\}\}/.test(o.en)).map((o) => o.en)
    if (round === 1 && r.custom_id === 't1-shared-002') return { type: 'errored', error: { type: 'error', error: { type: 'api_error', message: 'Overloaded' } } }
    return ok({ items: linesOf(r).map((o) => {
      const item = fakeItem(o, 'es')
      if (o.en === breaks || (o.en === mends && round === 1)) item.text = item.text.replace(/\{\{\w+\}\}/g, '')
      return item
    }) })
  }
  const api = fakeApi(answer)
  const r = await T.translate(ctxOf(api), 'es', { yes: true, only: ['shared'] })
  assert.equal(r.done, true)
  assert.equal(api.calls.created.length, 2, 'the batch, then one repair round')
  const repair = api.calls.created[1].requests
  assert.ok(repair.some((q) => q.custom_id.startsWith('t2-whole')), 'the failed request sent again in pieces')
  const alone = repair.filter((q) => !q.custom_id.startsWith('t2-whole'))
  assert.equal(alone.length, 2, 'each broken phrase asked again alone')
  assert.match(alone[0].params.messages[0].content, /broke a rule: placeholders or tags differ/)
  assert.deepEqual(alone[0].params.system[0].cache_control, { type: 'ephemeral', ttl: '1h' })
  assert.equal(alone[0].params.model, 'claude-sonnet-5-5')
  const es = JSON.parse(readFileSync(path.join(locales, 'es/shared.json'), 'utf8'))
  assert.equal(es[mends], `[es] ${english[mends]}`, 'mended in the repair round')
  assert.equal(es[breaks], undefined, 'left out: English shows')
  assert.match(readFileSync(path.join(locales, 'review/es-left-out.md'), 'utf8'), new RegExp(breaks.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 30)))
  const phrases = new Set(Object.keys(english).map((k) => k.replace(/_(one|other)$/, '')))
  assert.equal(new Set(Object.keys(es).map((k) => k.replace(/_(one|many|other)$/, ''))).size, phrases.size - 1)
  // Its counts in Spanish's three forms
  for (const k of Object.keys(english).filter((x) => x.endsWith('_other'))) for (const c of ['one', 'many', 'other']) assert.ok(es[k.replace(/_other$/, `_${c}`)])
  assert.equal(r.check, 0, 'check.mjs es passes')
  assert.equal(existsSync(path.join(locales, '.work/es/job.json')), false, 'the job archived')
  // Incremental: only the left-out one is still to send, and the next run sends nothing else
  assert.equal(T.pending(ctxOf(noApi), 'es', { only: ['shared'] }).length, 1)
  const state = T.readState(ctxOf(noApi), 'es')
  assert.equal(Object.keys(state.shared).length, phrases.size - 1)
  // The English changes under a translation: it's to send again
  const plural = Object.keys(english).find((k) => k.endsWith('_one'))
  const changed = { ...english, [plural]: `${english[plural]} (changed)` }
  writeFileSync(path.join(locales, 'en/shared.json'), JSON.stringify(changed))
  assert.equal(T.pending(ctxOf(noApi), 'es', { only: ['shared'] }).length, 2)
  writeFileSync(path.join(locales, 'en/shared.json'), `${JSON.stringify(english, null, 2)}\n`)
})

test('a batch still running is fetched by the next run, not sent again', async () => {
  const api = fakeApi((r) => ok({ items: linesOf(r).map((o) => fakeItem(o, 'fr')) }), { pending: 1 })
  await T.proposeGlossary(ctxOf(api), 'fr', { yes: true })
  T.approveGlossary(ctxOf(api), 'fr')
  const first = await T.translate(ctxOf(api, { wait: false }), 'fr', { yes: true, only: ['shared'], limit: 1 })
  assert.equal(first.waiting, 'msgbatch_1')
  assert.equal(JSON.parse(readFileSync(path.join(locales, '.work/fr/job.json'), 'utf8')).rounds[0].batchId, 'msgbatch_1')
  const second = await T.translate(ctxOf(api, { wait: false }), 'fr', {})
  assert.equal(second.done, true)
  assert.equal(api.calls.created.length, 1)
  assert.ok(Object.keys(JSON.parse(readFileSync(path.join(locales, 'fr/shared.json'), 'utf8'))).length > 100)
})

test('the second reader: its fixes applied when they keep the rules, listed when they don’t', async () => {
  const es = JSON.parse(readFileSync(path.join(locales, 'es/shared.json'), 'utf8'))
  let fixed = null, refused = null
  const api = fakeApi((r) => {
    const lines = linesOf(r).filter((o) => o.tr)
    fixed ??= lines.find((o) => !/\{\{/.test(o.en))
    refused ??= lines.find((o) => /\{\{\w+\}\}/.test(o.en))
    return ok({ fixes: [
      ...(lines.includes(fixed) ? [{ id: fixed.id, text: `${fixed.tr} (mejor)`, forms: [], reason: 'a clearer word' }] : []),
      ...(lines.includes(refused) ? [{ id: refused.id, text: 'sin marcador', forms: [], reason: 'shorter' }] : []),
    ] })
  })
  const r = await T.read(ctxOf(api), 'es', { yes: true, only: ['shared'] })
  assert.equal(r.done, true)
  assert.equal(r.changed, 1)
  const after = JSON.parse(readFileSync(path.join(locales, 'es/shared.json'), 'utf8'))
  assert.equal(after[fixed.en], `${es[fixed.en]} (mejor)`)
  assert.equal(after[refused.en], es[refused.en])
  const changes = readFileSync(path.join(locales, 'review/es-changes.md'), 'utf8')
  assert.match(changes, /a clearer word/)
  assert.match(changes, /Fixes not made/)
  const rows = T.status(ctxOf(noApi)).filter((x) => x.lang === 'es' && x.ns === 'shared')[0]
  assert.equal(rows.read, rows.done)
  // A second --read has nothing left to read
  assert.equal((await T.read(ctxOf(noApi), 'es', { yes: true, only: ['shared'] })).nothing, true)
})

test('the sheet and approving', () => {
  const s = T.sheet(ctxOf(noApi), 'es')
  assert.ok(s.done > 100)
  const md = readFileSync(path.join(locales, 'review/es-sheet.md'), 'utf8')
  assert.match(md, /## The glossary/)
  assert.match(md, /\(English shows\)/)
  assert.match(readFileSync(path.join(locales, 'review/es-sheet.html'), 'utf8'), /<td lang="es">\[es\]/)
  const n = T.approve(ctxOf(noApi), 'es', ['shared'])
  assert.equal(n, s.done)
  const rows = T.status(ctxOf(noApi)).filter((x) => x.lang === 'es' && x.ns === 'shared')[0]
  assert.equal(rows.approved, rows.done)
})

test('GLOSSARY.md is made from glossary.json, and in step with it', async () => {
  const { readGlossary } = await import('./rules.mjs')
  assert.equal(readFileSync(path.join(LOCALES, 'GLOSSARY.md'), 'utf8'), T.glossaryMarkdown(readGlossary(LOCALES)))
})
