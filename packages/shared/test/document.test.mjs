// Document Markdown (About <instance>, later pages): blocks chat doesn't have,
// [text](link) links, and what never becomes a link.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAppPath, parseDocument, parseInline, uploadLink, uploadMarkdown } from '../dist/index.js'

const t = (text) => ({ t: 'text', text })
const doc = (s) => parseDocument(s)
const inl = (s) => parseInline(s, { doc: true })

test('headings, paragraphs and rules', () => {
  assert.deepEqual(doc('# One\n## Two ##\n#### Four\n##### Five\n\nA line\nand the next\n\n---\n***'), [
    { t: 'heading', level: 1, children: [t('One')] },
    { t: 'heading', level: 2, children: [t('Two')] },
    { t: 'heading', level: 4, children: [t('Four')] },
    { t: 'heading', level: 4, children: [t('Five')] },
    { t: 'paragraph', children: [t('A line\nand the next')] },
    { t: 'rule' },
    { t: 'rule' },
  ])
  assert.deepEqual(doc('#hashtag'), [{ t: 'paragraph', children: [t('#hashtag')] }])
})

test('lists, task lists and lines that carry on', () => {
  assert.deepEqual(doc('3. three\n4. four\n   still four'), [
    { t: 'list', ordered: true, start: 3, items: [{ children: [t('three')] }, { children: [t('four\nstill four')] }] },
  ])
  assert.deepEqual(doc('- [ ] to do\n- [x] done\n  - nested'), [
    { t: 'list', ordered: false, start: 1, items: [{ children: [t('to do')], checked: false }, { children: [t('done')], checked: true }, { children: [t('nested')] }] },
  ])
})

test('quotes hold blocks', () => {
  assert.deepEqual(doc('> ## Note\n> said **this**'), [
    { t: 'quote', children: [{ t: 'heading', level: 2, children: [t('Note')] }, { t: 'paragraph', children: [t('said '), { t: 'bold', children: [t('this')] }] }] },
  ])
})

test('tables', () => {
  assert.deepEqual(doc('| Who | What |\n|:-:|--:|\n| Mara | a \\| b |\n| Theo |'), [{
    t: 'table', align: ['center', 'right'],
    head: [[t('Who')], [t('What')]],
    rows: [[[t('Mara')], [t('a | b')]], [[t('Theo')], []]],
  }])
  // A divider that doesn't match the header is just text.
  assert.equal(doc('a | b\n--|--|--')[0].t, 'paragraph')
})

test('code blocks keep everything as it is', () => {
  assert.deepEqual(doc('```md\n# not a heading\n**x**\n```'), [{ t: 'code', text: '# not a heading\n**x**', lang: 'md' }])
})

test('links with text', () => {
  assert.deepEqual(inl('[the Guide](/guide), [mail](mailto:a@b.c) and [x](https://e.com/a_(b))'), [
    { t: 'link', href: '/guide', text: 'the Guide' }, t(', '),
    { t: 'link', href: 'mailto:a@b.c', text: 'mail' }, t(' and '),
    { t: 'link', href: 'https://e.com/a_(b)', text: 'x' },
  ])
})

test('what never becomes a link', () => {
  // A path that a browser reads as another site (0.10.0, S74): a backslash, a control character.
  for (const s of ['[x](javascript:alert(1))', '[x](//evil.example)', '[x](data:text/html,hi)', '[x](ftp://e.com)',
    '[x](/\\evil.example)', '[x](/\\\\evil.example)', '[x](/\u0001x)', '[x](/a\\b)', '[x](/\u007fx)', '[x](/x\u001f)']) {
    assert.ok(inl(s).every((n) => n.t !== 'link'), s)
  }
  // Chat keeps showing where a link goes: no [text](link) there.
  assert.deepEqual(parseInline('[x](https://e.com)').map((n) => n.t), ['text', 'link', 'text'])
})

test('paths in the app stay links (0.10.0, S74)', () => {
  for (const href of ['/guide', '/api/attachments/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/f.pdf', '/servers/abc?x=1', '/settings/security#sec-2fa']) {
    assert.deepEqual(inl(`[x](${href})`), [{ t: 'link', href, text: 'x' }], href)
  }
  assert.equal(isAppPath('/guide'), true)
  for (const href of ['//e.com', '/\\e.com', '/\te.com', '/ /e.com', 'guide', 'https://e.com', '']) assert.equal(isAppPath(href), false, href)
})

test('no mentions in documents', () => {
  assert.deepEqual(inl('<@abc123>'), [t('<@abc123>')])
})

test('pictures and files uploaded to a page', () => {
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
  const url = `/api/attachments/${id}/bench.webp`
  assert.deepEqual(inl(`See ![the bench](${url}) here`), [t('See '), { t: 'link', href: url, text: 'the bench', image: true }, t(' here')])
  assert.deepEqual(inl(`![](${url})`), [{ t: 'link', href: url, text: '', image: true }])
  // A file is an ordinary link, to an upload.
  assert.deepEqual(inl(`[plans.pdf](/api/attachments/${id}/plans.pdf)`), [{ t: 'link', href: `/api/attachments/${id}/plans.pdf`, text: 'plans.pdf' }])
  assert.deepEqual(uploadLink(`/api/attachments/${id}/shop%20plans.pdf`), { id, filename: 'shop plans.pdf' })
  // Never a picture from anywhere else: it stays words and a link.
  for (const src of ['https://tracker.example/pixel.png', '//tracker.example/p.png', '/media/avatars/x/abc.webp', `/api/attachments/${id}/a.webp?x=1`, `/api/attachments/not-an-id/a.webp`, `/api/attachments/${id}/../../x`]) {
    assert.equal(inl(`![alt](${src})`).some((n) => n.image), false, src)
    assert.equal(uploadLink(src), null, src)
  }
  // Only in documents: chat has no pictures by Markdown.
  assert.equal(parseInline(`![alt](${url})`).some((n) => n.image), false)
  // What the editor writes reads back, whatever the name.
  const written = uploadMarkdown({ url: `/api/attachments/${id}/${encodeURIComponent('cut list (final) [v2].webp')}`, filename: 'cut list (final) [v2].webp', image: true })
  const [node] = inl(written)
  assert.equal(node.image, true)
  assert.deepEqual(uploadLink(node.href), { id, filename: 'cut list (final) [v2].webp' })
  assert.equal(node.text, 'cut list (final)  v2')
  assert.equal(inl(uploadMarkdown({ url: `/api/attachments/${id}/plans.pdf`, filename: 'plans.pdf', image: false }))[0].text, 'plans.pdf')
})
