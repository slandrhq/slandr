// Chat Markdown: what's formatting, what stays text, and what never becomes a link.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown, parseInline, markdownToPlain, linksIn, normalizeEmoji, isReactionEmoji } from '../dist/index.js'

const inl = (s) => parseInline(s)
const t = (text) => ({ t: 'text', text })

test('emphasis', () => {
  assert.deepEqual(inl('**bold** *it* _it_ ~~gone~~ ||secret||'), [
    { t: 'bold', children: [t('bold')] }, t(' '), { t: 'italic', children: [t('it')] }, t(' '),
    { t: 'italic', children: [t('it')] }, t(' '), { t: 'strike', children: [t('gone')] }, t(' '),
    { t: 'spoiler', children: [t('secret')] },
  ])
  assert.deepEqual(inl('**bold with *italic* inside**'), [{ t: 'bold', children: [t('bold with '), { t: 'italic', children: [t('italic')] }, t(' inside')] }])
})

test('what stays text', () => {
  assert.deepEqual(inl('snake_case_name and 2 * 3 * 4'), [t('snake_case_name and 2 * 3 * 4')])
  assert.deepEqual(inl('** not bold **'), [t('** not bold **')])
  assert.deepEqual(inl('\\*not italic\\*'), [t('*not italic*')])
  assert.deepEqual(inl('unclosed `code and **bold'), [t('unclosed `code and **bold')])
})

test('code keeps its contents raw', () => {
  assert.deepEqual(inl('run `**x**` now'), [t('run '), { t: 'code', text: '**x**' }, t(' now')])
  assert.deepEqual(inl('``a ` b``'), [{ t: 'code', text: 'a ` b' }])
  assert.deepEqual(parseMarkdown('```js\nconst a = **1**\n```'), [{ t: 'code', text: 'const a = **1**', lang: 'js' }])
  assert.deepEqual(parseMarkdown('```one line```'), [{ t: 'code', text: 'one line' }])
  assert.deepEqual(parseMarkdown('```\nunclosed\nfence'), [{ t: 'code', text: 'unclosed\nfence' }])
})

test('links: http and https only, sentence punctuation left out', () => {
  assert.deepEqual(inl('see https://example.com/a?b=1.'), [t('see '), { t: 'link', href: 'https://example.com/a?b=1', text: 'https://example.com/a?b=1' }, t('.')])
  assert.deepEqual(inl('(https://en.wikipedia.org/wiki/Foo_(bar))'), [t('('), { t: 'link', href: 'https://en.wikipedia.org/wiki/Foo_(bar)', text: 'https://en.wikipedia.org/wiki/Foo_(bar)' }, t(')')])
  assert.deepEqual(inl('javascript:alert(1) and [x](https://evil.example)'), [t('javascript:alert(1) and [x]('), { t: 'link', href: 'https://evil.example', text: 'https://evil.example' }, t(')')])
  assert.deepEqual(inl('https:// alone'), [t('https:// alone')])
  assert.deepEqual(linksIn('a https://a.example b\n> https://b.example\n- https://c.example\n`https://not.example`'), ['https://a.example', 'https://b.example', 'https://c.example'])
})

test('mentions', () => {
  assert.deepEqual(inl('hi <@abc-123>!'), [t('hi '), { t: 'mention', id: 'abc-123' }, t('!')])
})

test('blocks', () => {
  assert.deepEqual(parseMarkdown('> quoted\n> more\nafter'), [
    { t: 'quote', children: [t('quoted\nmore')] }, { t: 'paragraph', children: [t('after')] },
  ])
  assert.deepEqual(parseMarkdown('- a\n- **b**\n\n3. c\n4. d'), [
    { t: 'list', ordered: false, start: 1, items: [[t('a')], [{ t: 'bold', children: [t('b')] }]] },
    { t: 'list', ordered: true, start: 3, items: [[t('c')], [t('d')]] },
  ])
  assert.deepEqual(parseMarkdown('>_< not a quote'), [{ t: 'paragraph', children: [t('>_< not a quote')] }])
  assert.deepEqual(parseMarkdown('line one\nline two\n\nnew para'), [{ t: 'paragraph', children: [t('line one\nline two\n\nnew para')] }])
})

test('plain text', () => {
  assert.equal(markdownToPlain('**Hi** <@u1>, see ||the end||\n- a\n- b', () => 'Mara'), 'Hi @Mara, see ▒▒▒\na · b')
})

test('long input stays fast', () => {
  const started = Date.now()
  parseMarkdown('*'.repeat(4000)); parseMarkdown('_a'.repeat(2000)); parseMarkdown('||'.repeat(2000)); parseMarkdown('`'.repeat(4000))
  parseMarkdown('**a '.repeat(1000)); parseMarkdown('~~'.repeat(2000))
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`)
})

test('one spelling per emoji (reactions)', () => {
  const hex = (s) => [...s].map((c) => c.codePointAt(0).toString(16)).join(' ')
  assert.equal(normalizeEmoji('👍\ufe0f'), '👍')
  assert.equal(hex(normalizeEmoji('❤')), '2764 fe0f')
  assert.equal(hex(normalizeEmoji('🏳\u200d🌈')), '1f3f3 fe0f 200d 1f308')
  assert.equal(hex(normalizeEmoji('1\u20e3')), '31 fe0f 20e3')
  assert.equal(normalizeEmoji('👍🏽'), '👍🏽')
  for (const ok of ['👍', '❤️', '🇯🇵', '👨‍👩‍👧', '1️⃣']) assert.ok(isReactionEmoji(normalizeEmoji(ok)), ok)
  for (const bad of ['a', '1', '👍👍', 'hello', '<b>', ' 👍', '']) assert.ok(!isReactionEmoji(normalizeEmoji(bad)), bad)
})
