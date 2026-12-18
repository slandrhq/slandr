// Translating Slandr's catalogs with Claude through the Message Batches API (0.9.20): `pnpm i18n:translate`.
// A language goes: its glossary proposed and approved by the user, then translated, then read by a second reader,
// then reviewed by someone fluent from its sheet. Every command that sends prints what it would cost and sends only
// with --yes. The key is read from ANTHROPIC_API_KEY (or a sign-in's token from ANTHROPIC_AUTH_TOKEN) and nowhere else;
// it is never printed or written.
//
//   pnpm i18n:translate --status                    per language and namespace: translated, read, approved
//   pnpm i18n:translate --estimate <lang>           what the glossary, the translation and the reading would cost
//                                                   (offline: nothing is sent)
//   pnpm i18n:translate --glossary <lang> --yes     one request proposing each glossary term's word, with a reason:
//                                                   glossary.json (proposed) and review/<lang>-glossary.md
//   pnpm i18n:translate --approve-glossary <lang>   the user approves those words (edit glossary.json first to change any)
//   pnpm i18n:translate <lang> --yes                the translation, as a Message Batch: only phrases missing from the
//                                                   language or whose English changed; one repair round for what breaks
//                                                   a rule; written to <lang>/<ns>.json once check.mjs's rules pass
//   pnpm i18n:translate --read <lang> --yes         the second reader, a batch of its own: fixes with reasons, applied,
//                                                   and review/<lang>-changes.md
//   pnpm i18n:translate --sheet <lang>              review/<lang>-sheet.md and .html: English beside the translation,
//                                                   the glossary first, grouped by where each phrase shows
//   pnpm i18n:translate --approve <lang>            a reviewer signed off: the current translations marked approved
// Options: --ns app,admin (only these namespaces), --limit <n> (only the first n requests: a trial), --no-wait (send,
// or look once, and come back later), --effort low|medium|high, --repair / --no-repair (past 500 phrases to repair, go
// on anyway / write what came back right), --again (propose an approved glossary again).
// A batch's id and its answers are kept in packages/shared/locales/.work/<lang>/ (not tracked): running the same
// command again fetches what was sent rather than sending it again.
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { LOCALES, root } from './shared.mjs'
import * as T from './translating.mjs'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const option = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const VALUED = ['--ns', '--limit', '--effort', '--glossary', '--approve-glossary', '--estimate', '--read', '--sheet', '--approve']
const bare = argv.filter((a, i) => !a.startsWith('--') && !VALUED.includes(argv[i - 1]))

if (flag('--help') || !argv.length) {
  console.log('pnpm i18n:translate --status | --estimate <lang> | --glossary <lang> | --approve-glossary <lang> | <lang> | --read <lang> | --sheet <lang> | --approve <lang>\n(the header of scripts/i18n/translate.mjs says more)')
  process.exit(argv.length ? 0 : 2)
}

/**
 * The API, made on first use from ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN (an `ant auth login` sign-in's token:
 * `ANTHROPIC_AUTH_TOKEN="$(ant auth print-credentials --access-token)"`), and nothing else (the Anthropic SDK, a
 * development dependency of the repository)
 */
let client = null
async function sdk() {
  if (client) return client
  const apiKey = process.env.ANTHROPIC_API_KEY || null
  const authToken = apiKey ? null : process.env.ANTHROPIC_AUTH_TOKEN || null
  if (!apiKey && !authToken) throw new Error('Set ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) in this shell to send (nothing else is read for it).')
  let Anthropic
  try {
    const resolved = createRequire(path.join(root, 'package.json')).resolve('@anthropic-ai/sdk')
    const mod = await import(pathToFileURL(resolved).href)
    Anthropic = mod.default?.default ?? mod.default ?? mod.Anthropic
  } catch { throw new Error('The Anthropic SDK isn’t installed (a development dependency of the repository): pnpm install') }
  // The credential passed in, so the SDK looks for no other
  client = new Anthropic({ apiKey, authToken, maxRetries: 4 })
  return client
}
const api = {
  createBatch: async (requests) => (await sdk()).messages.batches.create({ requests }),
  retrieveBatch: async (id) => (await sdk()).messages.batches.retrieve(id),
  results: async function* (id) { for await (const r of await (await sdk()).messages.batches.results(id)) yield r },
  // streamed, as the SDK requires of a request that may run past 10 minutes (the glossary's 32,000 tokens), and
  // answered whole as create's would be
  create: async (p) => (await sdk()).messages.stream(p).finalMessage(),
}

const ctx = { root, locales: LOCALES, api, log: (s) => console.log(s), wait: !flag('--no-wait'), interval: 60_000 }
const only = option('--ns')?.split(',').map((s) => s.trim()).filter(Boolean) ?? null
const limit = option('--limit') ? Number(option('--limit')) : null
const effort = option('--effort')
const opts = { yes: flag('--yes'), only, limit, effort, repair: flag('--repair'), noRepair: flag('--no-repair'), again: flag('--again') }

const target = (lang) => {
  if (!lang || !T.TARGETS().includes(lang)) { console.error(`Name a language: ${T.TARGETS().join(', ')}${lang ? ` (not ${lang})` : ''}.`); process.exit(2) }
  return lang
}
if (only?.some((n) => !T.ORDER.includes(n))) { console.error(`--ns takes ${T.ORDER.join(', ')}.`); process.exit(2) }
if (effort && !['low', 'medium', 'high'].includes(effort)) { console.error('--effort takes low, medium or high.'); process.exit(2) }

try {
  if (flag('--status')) T.status(ctx)
  else if (option('--estimate') || flag('--estimate')) {
    for (const lang of option('--estimate') && !option('--estimate').startsWith('--') ? [target(option('--estimate'))] : T.TARGETS()) { T.estimate(ctx, lang); console.log('') }
  } else if (option('--glossary')) await T.proposeGlossary(ctx, target(option('--glossary')), opts)
  else if (option('--approve-glossary')) T.approveGlossary(ctx, target(option('--approve-glossary')))
  else if (option('--read')) await T.read(ctx, target(option('--read')), opts)
  else if (option('--sheet')) T.sheet(ctx, target(option('--sheet')))
  else if (option('--approve')) T.approve(ctx, target(option('--approve')), only)
  else if (bare.length === 1) await T.translate(ctx, target(bare[0]), opts)
  else { console.error('Name one language, or a command (--help).'); process.exit(2) }
} catch (e) {
  // An API error says its status and its own words; nothing of the request or the key
  const status = e?.status ? ` (HTTP ${e.status})` : ''
  console.error(`${e?.message ?? e}${status}`)
  process.exit(1)
}
