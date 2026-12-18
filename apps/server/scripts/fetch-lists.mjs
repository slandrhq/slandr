// Ready-made lists (0.9.12): the files in apps/server/lists that an
// instance's filters can start from.
//
// The repository carries no list of slurs. This script fetches one from a
// public source at a pinned commit, checks it is byte for byte the file
// that was read when it was chosen, and writes it beside the app with its
// licence. The Dockerfile runs it, so a release carries the list; run it
// yourself for a server started from source:
//   node apps/server/scripts/fetch-lists.mjs
//
// To move to a newer commit of the source: read the new file and its
// licence, then change `commit` and `sha256` together.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lists')

const SLURS = {
  repo: 'dsojevic/profanity-list',
  commit: 'c27924319aa9bd6f917e3782b4f4b6604a50b652',
  file: 'en.json',
  sha256: 'bcf8bfc09dd3f7480972cb041a4cba291a6ff16a6fbf29022d5d679e3c39502c',
  licenceFile: 'LICENSE',
  licence: 'MIT, © 2021 David Sojevic',
  date: '2021-10-23',
  // Of its entries: the ones about who someone is, medium and stronger. Its sexual and general profanity is left
  // out: a community decides that for itself.
  tags: ['racial', 'lgbtq', 'religious'],
  minSeverity: 2,
}

const raw = (file) => `https://raw.githubusercontent.com/${SLURS.repo}/${SLURS.commit}/${file}`

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const data = await get(raw(SLURS.file))
const sum = createHash('sha256').update(data).digest('hex')
if (sum !== SLURS.sha256) throw new Error(`The list isn't the file that was read when it was chosen (sha256 ${sum}). Nothing was written.`)
const licenceText = await get(raw(SLURS.licenceFile))

const entries = JSON.parse(data.toString('utf8'))
const seen = new Set()
const words = []
for (const e of entries) {
  if (e.severity < SLURS.minSeverity || !e.tags?.some((t) => SLURS.tags.includes(t))) continue
  for (const match of e.match.split('|')) {
    // Its * means "the letter before, held down", which Slandr's dressed-up matching reads anyway.
    const word = match.replace(/\*/g, '').replace(/\s+/g, ' ').trim()
    if (word.length < 2 || seen.has(word)) continue
    seen.add(word)
    words.push(word)
  }
}

await mkdir(out, { recursive: true })
await writeFile(path.join(out, 'slurs-en.json'), JSON.stringify({
  id: 'slurs-en',
  name: 'Slurs, English',
  version: `${SLURS.date}.1`,
  source: `github.com/${SLURS.repo} at ${SLURS.commit.slice(0, 7)}: its entries tagged ${SLURS.tags.join(', ')}, medium and stronger`,
  licence: SLURS.licence,
  loose: true,
  words,
}, null, 1) + '\n')
await writeFile(path.join(out, 'slurs-en.LICENSE.txt'), licenceText)
console.log(`Slurs, English: ${words.length} words, with its licence, in ${out}`)
