// Code colors (format 5, 0.9.15): the six tokens and code's type in a theme file, the bases' own palettes, the
// install check's code line, the one color a theme gets where its base's palette doesn't read on it, and the
// highlighter's map from Prism's tokens to the six, run on Prism itself (the client's copy) and on hostile text.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  ThemeFileSchema, THEME_CODE_TOKENS, THEME_CODE_KINDS, THEME_PROPERTIES, THEME_BASE_TOKENS, THEME_BASES, themeFormatNeeded, themeProperties,
  themeContrast, themeContrastRatio, themeCodeProperties, lookAsThemeFile, baseTokens, issueWords,
  CODE_LANGUAGES, codeLanguage, codeKindOf, codeRuns, CODE_HIGHLIGHT_MAX_CHARS, CODE_HIGHLIGHT_MAX_LINES,
} from '../dist/index.js'

const code = (lines) => themeContrast(lines).filter((c) => c.id === 'code')
// The Developer Set's Syntax, as its canvas's code.css gives its code
const syntax = {
  slandrTheme: 5, name: 'Syntax', base: 'dark',
  tokens: { paper: '30 33 40', panel: '36 40 48', surface: '44 49 58', ink: '220 224 230', 'code-keyword': '196 124 222', 'code-string': '156 198 124', 'code-number': '212 158 106', 'code-comment': '146 154 168', 'code-function': '102 178 238', 'code-punctuation': '192 198 208' },
  code: { comment: { italic: true } },
}

test('the six code tokens and code\'s type are format 5, refused by name in an older file', () => {
  assert.deepEqual(THEME_CODE_TOKENS, ['code-keyword', 'code-string', 'code-number', 'code-comment', 'code-function', 'code-punctuation'])
  const t = ThemeFileSchema.parse(syntax)
  assert.equal(themeFormatNeeded(t), 5)
  assert.equal(themeFormatNeeded({ ...t, tokens: { 'code-string': '1 2 3' }, code: undefined }), 5)
  assert.equal(themeFormatNeeded({ ...t, tokens: {}, code: { keyword: { weight: 700 } } }), 5)
  for (const older of [1, 2, 3, 4]) {
    const one = ThemeFileSchema.safeParse({ ...syntax, slandrTheme: older, code: undefined, tokens: { 'code-keyword': '196 124 222' } })
    // (a message is a catalog key with its values named: in English, filled in)
    assert.deepEqual(one.error.issues.map((i) => [issueWords(i), i.path.join('.')]), [['The code-keyword token needs "slandrTheme": 5', 'tokens.code-keyword']], `says ${older}`)
    const type = ThemeFileSchema.safeParse({ slandrTheme: older, name: 'T', base: 'light', tokens: { ink: '0 0 0' }, code: { keyword: { weight: 700 } } })
    assert.ok(type.error.issues.some((i) => i.message === 'Code’s weight, italics and underline need "slandrTheme": 5' && i.path.join('.') === 'code'), `says ${older}`)
  }
  // A file may set nothing but code's type
  assert.equal(ThemeFileSchema.safeParse({ slandrTheme: 5, name: 'Bold keys', base: 'dark', code: { keyword: { weight: 700 } } }).success, true)
})

test('code\'s type: a weight, italics and an underline per kind, values only', () => {
  const ok = (c) => ThemeFileSchema.safeParse({ slandrTheme: 5, name: 'T', base: 'light', code: c }).success
  assert.equal(ok({ keyword: { weight: 700, italic: false, underline: true }, comment: { italic: true } }), true)
  assert.equal(ok({ keyword: { weight: 750 } }), false, 'a weight is a whole hundred-step number')
  assert.equal(ok({ keyword: { weight: 1000 } }), false)
  assert.equal(ok({ keyword: { color: '1 2 3' } }), false, 'the color is the token, not the type')
  assert.equal(ok({ variable: { italic: true } }), false, 'only the six kinds')
  assert.equal(ok({ keyword: { italic: 'yes' } }), false)
  assert.equal(ok({}), false, 'an empty code names nothing')
})

test('themeProperties: the tokens as colors and code\'s type beside them, all of it cleared with the rest', () => {
  const p = themeProperties(ThemeFileSchema.parse({ ...syntax, code: { keyword: { weight: 700 }, comment: { italic: true }, function: { underline: true }, string: { italic: false } } }))
  assert.equal(p['--code-keyword'], '196 124 222')
  assert.deepEqual([p['--code-keyword-weight'], p['--code-comment-style'], p['--code-function-line'], p['--code-string-style']], ['700', 'italic', 'underline', 'normal'])
  assert.equal('--code-number-weight' in p, false)
  for (const kind of THEME_CODE_KINDS) for (const part of ['', '-weight', '-style', '-line']) assert.ok(THEME_PROPERTIES.includes(`--code-${kind}${part}`), `${kind}${part}`)
})

test('the bases\' own palettes: every code color 4.5 to 1 or better on the base\'s panel and surface', () => {
  const least = {}
  for (const base of THEME_BASES) {
    const t = THEME_BASE_TOKENS[base]
    const ratios = THEME_CODE_TOKENS.flatMap((c) => ['panel', 'surface'].map((g) => themeContrastRatio(t[c], t[g])))
    least[base] = Math.floor(Math.min(...ratios) * 100) / 100
  }
  // The numbers, as the release says them
  assert.deepEqual(least, { light: 5.55, dark: 5.26, midnight: 5.82 })
})

test('the check: a theme\'s own code colors are held to 4.5 to 1 on panel and surface, refused by token', () => {
  const t = ThemeFileSchema.parse(syntax)
  assert.deepEqual(code(t).map((c) => [c.ok, c.warning, c.text]), [[true, false, 'Code colors pass contrast in a code block and inline']])
  assert.equal(code(t)[0].pairs.length, 12)
  // A comment too dim on the surface
  const dim = ThemeFileSchema.parse({ ...syntax, tokens: { ...syntax.tokens, 'code-comment': '96 102 112' } })
  const [line] = code(dim)
  assert.deepEqual([line.ok, line.warning], [false, false])
  assert.match(line.text, /^Code is hard to read in (a code block|inline code) \(code-comment on (panel|surface): contrast \d\.\d\d; 4\.5 is the least\)\.$/)
  assert.equal(themeContrast(dim).every((c) => c.ok), false, 'the theme is refused')
  // A theme that sets one code color has chosen to color code: the base's others beside it are held too, and named as the base's
  const one = ThemeFileSchema.parse({ slandrTheme: 5, name: 'Blue', base: 'dark', tokens: { panel: '16 58 114', surface: '22 68 128', 'code-keyword': '255 220 120' } })
  const [blue] = code(one)
  assert.equal(blue.ok, false)
  assert.match(blue.text, /^Code is hard to read in (a code block|inline code) \(code-\w+ on \w+: contrast \d\.\d\d; 4\.5 is the least\)\. Its code-\w+ is the dark base’s own: set one that this (panel|surface) carries\.$/)
})

test('a theme with no code colors: its base\'s palette where it reads, one color (its ink) where it doesn\'t, warned', () => {
  // Nothing of code's grounds set: nothing to check, nothing added
  const plain = ThemeFileSchema.parse({ slandrTheme: 3, name: 'Ember', base: 'dark', tokens: { accent: '240 104 96' } })
  assert.deepEqual([code(plain), themeCodeProperties(plain)], [[], {}])
  // Its own panel, which the dark base's palette reads on
  const near = ThemeFileSchema.parse({ slandrTheme: 3, name: 'Graphite', base: 'dark', tokens: { panel: '40 40 44', surface: '48 48 52' } })
  assert.deepEqual([code(near).map((c) => [c.ok, c.warning, c.text]), themeCodeProperties(near)], [[[true, false, 'The dark base’s code colors pass contrast on this theme’s blocks']], {}])
  // A blue slate the dark base's comment falls short on (the Stationery Set's Blueprint's grounds): it installs, warned, in its ink
  const blueprint = ThemeFileSchema.parse({ slandrTheme: 3, name: 'Blueprint', base: 'dark', tokens: { panel: '16 58 114', surface: '22 68 128', ink: '246 250 255' } })
  const [line] = code(blueprint)
  assert.deepEqual([line.ok, line.warning], [true, true])
  assert.match(line.text, /^Code shows in one color on this theme: the dark base’s code colors are hard to read in (a code block|inline code) \(code-comment on (panel|surface): contrast 3\.\d\d; 4\.5 is the least\)\. Set the six code colors, in a file that says format 5, to color it\.$/)
  assert.equal(themeContrast(blueprint).every((c) => c.ok), true, 'a warning never refuses')
  assert.deepEqual(themeCodeProperties(blueprint), Object.fromEntries(THEME_CODE_TOKENS.map((t) => [`--${t}`, '246 250 255'])))
  // Without its own ink: the base's
  assert.equal(themeCodeProperties(ThemeFileSchema.parse({ ...blueprint, tokens: { panel: '16 58 114' } }))['--code-keyword'], THEME_BASE_TOKENS.dark.ink)
})

test('a saved look leaves the code colors out unless the theme in use sets them, and carries code\'s type', () => {
  const page = (base, more = {}) => ({ ...baseTokens(base, 'plum'), ...more })
  const blueprint = ThemeFileSchema.parse({ slandrTheme: 3, name: 'Blueprint', base: 'dark', tokens: { panel: '16 58 114', surface: '22 68 128', ink: '246 250 255' } })
  // The page has its code in the theme's ink (themeCodeProperties): that's the theme's doing, not a choice to save
  const { file } = lookAsThemeFile({ base: 'dark', name: 'x', tokens: page('dark', { ...blueprint.tokens, ...Object.fromEntries(THEME_CODE_TOKENS.map((t) => [t, '246 250 255'])) }), theme: blueprint })
  assert.deepEqual([file.slandrTheme, Object.keys(file.tokens).some((t) => t.startsWith('code-'))], [1, false])
  const t = ThemeFileSchema.parse(syntax)
  const saved = lookAsThemeFile({ base: 'dark', name: 'x', tokens: page('dark', t.tokens), theme: t }).file
  assert.deepEqual([saved.slandrTheme, saved.tokens['code-keyword'], saved.code], [5, '196 124 222', { comment: { italic: true } }])
})


test('the languages: tags and their aliases pick a grammar, case aside; anything else is plain', () => {
  const picks = Object.fromEntries(['js', 'JS', 'jsx', 'ts', 'tsx', 'py', 'sh', 'bash', 'shell', 'zsh', 'yml', 'md', 'c++', 'cpp', 'cs', 'c#', 'html', 'xml', 'svg', 'rs', 'golang', 'h', 'json', 'patch', 'postgres'].map((t) => [t, codeLanguage(t)]))
  assert.deepEqual(picks, { js: 'javascript', JS: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'bash', bash: 'bash', shell: 'bash', zsh: 'bash', yml: 'yaml', md: 'markdown', 'c++': 'cpp', cpp: 'cpp', cs: 'csharp', 'c#': 'csharp', html: 'markup', xml: 'markup', svg: 'markup', rs: 'rust', golang: 'go', h: 'c', json: 'json', patch: 'diff', postgres: 'sql' })
  for (const none of [undefined, '', 'brainfuck', 'toString', 'constructor', '__proto__', 'javascript ']) assert.equal(codeLanguage(none), null, String(none))
  assert.deepEqual(Object.keys(CODE_LANGUAGES).sort(), ['bash', 'c', 'cpp', 'csharp', 'css', 'diff', 'go', 'java', 'javascript', 'json', 'markdown', 'markup', 'python', 'rust', 'sql', 'typescript', 'yaml'])
  assert.deepEqual([CODE_HIGHLIGHT_MAX_CHARS, CODE_HIGHLIGHT_MAX_LINES], [20_000, 1_000])
})

test('the token map: a type first, then its aliases, and nothing for a type with no color', () => {
  assert.equal(codeKindOf({ type: 'keyword' }), 'keyword')
  assert.equal(codeKindOf({ type: 'deleted-sign', alias: ['deleted'] }), 'number')
  assert.equal(codeKindOf({ type: 'parameter', alias: 'variable' }), null, 'a shell option or a variable stays the block\'s own')
  assert.equal(codeKindOf({ type: 'inserted-sign', alias: ['inserted'] }), 'string')
  assert.equal(codeKindOf({ type: 'key', alias: 'atrule' }), 'function', 'a YAML key is a name, though its alias is atrule')
  assert.equal(codeKindOf({ type: 'code-snippet', alias: ['code', 'keyword'] }), 'keyword')
  assert.equal(codeKindOf({ type: 'namespace' }), null)
  assert.equal(codeKindOf({ type: 'toString' }), null, 'no color from the object\'s own names')
  assert.deepEqual(codeRuns(['a', { type: 'namespace', content: [{ type: 'punctuation', content: '::' }, 'b'] }, { type: 'string', content: [{ type: 'unknown', content: '"x"' }] }]),
    [{ text: 'a', kind: null }, { text: '::', kind: 'punctuation' }, { text: 'b', kind: null }, { text: '"x"', kind: 'string' }])
  // Neighbours of one color are one run
  assert.deepEqual(codeRuns([{ type: 'keyword', content: 'if' }, { type: 'keyword', content: 'else' }]), [{ text: 'ifelse', kind: 'keyword' }])
})

// Prism itself, as the client loads it: its core, then each grammar after those it builds on
const fromClient = createRequire(new URL('../../../apps/client/package.json', import.meta.url))
const hasPrism = (() => { try { fromClient.resolve('prismjs/components/prism-core.js'); return true } catch { return false } })()
test('on Prism\'s own tokens: each starting language colors, the runs are the text exactly, hostile text included', { skip: !hasPrism }, () => {
  const Prism = fromClient('prismjs/components/prism-core.js')
  globalThis.Prism = Prism
  const seen = new Set()
  const load = (name) => { if (seen.has(name)) return; seen.add(name); fromClient(`prismjs/components/prism-${name}.js`) }
  for (const [name, l] of Object.entries(CODE_LANGUAGES)) { for (const r of l.requires) load(r); load(name) }
  const run = (lang, text) => codeRuns(Prism.tokenize(text, Prism.languages[lang]))
  const kinds = (runs) => Object.fromEntries(THEME_CODE_KINDS.map((k) => [k, runs.filter((r) => r.kind === k).map((r) => r.text)]).filter(([, v]) => v.length))
  const samples = {
    javascript: ["// hi\nexport async function go(n = 5) { return 'x' }", { comment: ['// hi'], keyword: ['export', 'async', 'function', 'return'], function: ['go'], number: ['5'], string: ["'x'"] }],
    typescript: ['let n: number = 1', { keyword: ['let'], number: ['1'] }],
    json: ['{"a": [1, true, null]}', { function: ['"a"'], number: ['1', 'true'] }],
    python: ['# c\ndef f(x):\n    return "s"', { comment: ['# c'], keyword: ['def', 'return'], function: ['f'], string: ['"s"'] }],
    bash: ['# c\necho "$HOME" && ls', { comment: ['# c'] }],
    css: ['a { color: red; }', { function: ['a', 'color'] }],
    markup: ['<a href="x">t</a>', { keyword: ['a'], string: ['x'], function: ['href'], punctuation: ['<'] }],
    sql: ["SELECT 1 FROM t WHERE a = 'b'", { keyword: ['SELECT', 'FROM', 'WHERE'], number: ['1'], string: ["'b'"] }],
    rust: ['fn main() { let x = 1; }', { keyword: ['fn', 'let'], function: ['main'], number: ['1'] }],
    go: ['func main() { return }', { keyword: ['func', 'return'], function: ['main'] }],
    c: ['int main(void) { return 0; }', { keyword: ['int', 'void', 'return'], function: ['main'], number: ['0'] }],
    cpp: ['class A { public: int n = 1; };', { keyword: ['class', 'public', 'int'], function: ['A'], number: ['1'] }],
    csharp: ['public class A { string s = "x"; }', { keyword: ['public', 'class', 'string'], function: ['A'], string: ['"x"'] }],
    java: ['public static void main() {}', { keyword: ['public', 'static', 'void'], function: ['main'] }],
    yaml: ['key: "v"\nn: 3', { function: ['key', 'n'], string: ['"v"'], number: ['3'] }],
    markdown: ['# Title\n\n`code`', { keyword: [' Title', '`code`'], punctuation: ['#'] }],
    diff: ['@@ -1 +1 @@\n-old\n+new', { comment: ['@@ -1 +1 @@'], number: ['-old'], string: ['+new'] }],
  }
  for (const [lang, [text, want]] of Object.entries(samples)) {
    const runs = run(lang, text)
    assert.equal(runs.map((r) => r.text).join(''), text, `${lang}: the runs are the text`)
    const got = kinds(runs)
    for (const [kind, words] of Object.entries(want)) for (const w of words) assert.ok(got[kind]?.some((g) => g.includes(w)), `${lang}: ${kind} ${w} in ${JSON.stringify(got)}`)
  }
  // Hostile text is only text: tags, a closing </code>, an event handler, an entity, as runs of the same characters
  const hostile = '<img src=x onerror="alert(1)"></code></pre><script>alert(2)</script>&lt;b&gt;‮'
  for (const lang of ['markup', 'javascript', 'markdown', 'css', 'bash']) assert.equal(run(lang, hostile).map((r) => r.text).join(''), hostile, lang)
  // Something big comes back whole too (the client stops coloring past 20,000 characters or 1,000 lines)
  const big = 'const a = "<b>";\n'.repeat(1200)
  assert.equal(run('javascript', big).map((r) => r.text).join(''), big)
})
