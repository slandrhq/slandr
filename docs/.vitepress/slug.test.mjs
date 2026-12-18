// node --test docs/.vitepress/slug.test.mjs: slug.mjs makes the ids GitHub makes, so one anchor works in both places
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from './slug.mjs'

test('headings get the ids GitHub gives them', () => {
  const cases = [
    ['Whose storage it is', 'whose-storage-it-is'],
    // An apostrophe goes, straight or curly, rather than becoming a hyphen (VitePress's own rule makes what-s-kept)
    ["What's kept", 'whats-kept'],
    ['Don’t panic', 'dont-panic'],
    // The underscore is kept, and case is lowered
    ['Changing BETTER_AUTH_SECRET', 'changing-better_auth_secret'],
    // Inline code reaches the slugger as its text, without the backticks
    ['deploy/slandr doctor', 'deployslandr-doctor'],
    // Symbols go, and the spaces either side of them each stay a hyphen
    ['Q & A', 'q--a'],
    ['Control panel → Themes', 'control-panel--themes'],
    ['Emoji \u{1F389} too', 'emoji--too'],
    ['C++ & C#', 'c--c'],
    ['50% of the disk', '50-of-the-disk'],
    // Digits first stay first (VitePress's own rule puts an underscore before them)
    ['0.9.18: ffmpeg', '0918-ffmpeg'],
    ['2FA codes', '2fa-codes'],
    // Hyphens, letters with accents and other scripts are kept
    ['Sign-in (OIDC)', 'sign-in-oidc'],
    ['Café déjà vu', 'café-déjà-vu'],
    ['Über 日本', 'über-日本'],
    ['  Trimmed  ', 'trimmed'],
    ['a-b_c', 'a-b_c'],
    // Other numbers (fractions, superscripts, subscripts) go, as github-slugger strips them; letter numbers and circled
    // letters stay
    ['½ cup', '-cup'],
    ['H₂O and m²', 'ho-and-m'],
    ['Ⅻ and Ⓐ', 'ⅻ-and-ⓐ'],
  ]
  for (const [heading, id] of cases) assert.equal(slugify(heading), id, heading)
})
