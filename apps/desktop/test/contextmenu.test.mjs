// The right-click menu's items (0.9.18, contextmenu.js), from what Electron
// reports about a click. Plain Node, no Electron or display:
//   node --test apps/desktop/test/contextmenu.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuFor } from '../src/contextmenu.js'

const origin = 'https://kestrel.lan'
const packaged = { origin, packaged: true }
const none = { canCut: false, canCopy: false, canPaste: false, canSelectAll: false }
const click = (over) => ({ x: 40, y: 60, linkURL: '', srcURL: '', mediaType: 'none', hasImageContents: false, isEditable: false, selectionText: '', misspelledWord: '', dictionarySuggestions: [], editFlags: none, ...over })
/** The labels, with separators as '-' and turned-off items as '(label)'. */
const labels = (items) => items.map((i) => (i.type === 'separator' ? '-' : i.enabled === false ? `(${i.label})` : i.label))
const item = (items, label) => items.find((i) => i.label === label)

test('nothing to offer, nothing shown', () => {
  assert.deepEqual(menuFor(click(), packaged), [])
  assert.deepEqual(menuFor(undefined, packaged), [])
  // A selection of only spaces is nothing either
  assert.deepEqual(menuFor(click({ selectionText: '  ', editFlags: { ...none, canCopy: true } }), packaged), [])
})

test('an editable field with a misspelling', () => {
  const items = menuFor(click({ isEditable: true, misspelledWord: 'helo', dictionarySuggestions: ['hello', 'help', 'hero', 'halo', 'helot', 'hell'], editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } }), packaged)
  assert.deepEqual(labels(items), ['hello', 'help', 'hero', 'halo', 'helot', 'Add to dictionary', '-', '(Cut)', '(Copy)', 'Paste', 'Paste as plain text', '-', 'Select all'])
  assert.deepEqual(item(items, 'hello').run, ['replaceMisspelling', 'hello'])
  assert.deepEqual(item(items, 'Add to dictionary').run, ['addWord', 'helo'])
  assert.deepEqual(item(items, 'Paste as plain text').run, ['pasteAndMatchStyle'])
  // No suggestions: said so, and the word can still be added
  assert.deepEqual(labels(menuFor(click({ isEditable: true, misspelledWord: 'qzx', editFlags: none }), packaged)).slice(0, 2), ['(No suggestions)', 'Add to dictionary'])
})

test('an editable field with a selection', () => {
  const items = menuFor(click({ isEditable: true, selectionText: 'hi', editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true } }), packaged)
  assert.deepEqual(labels(items), ['Cut', 'Copy', 'Paste', 'Paste as plain text', '-', 'Select all'])
  assert.equal(item(items, 'Cut').accelerator, 'CmdOrCtrl+X')
})

test('a selection outside a field: Copy alone', () => {
  const items = menuFor(click({ selectionText: 'some words', editFlags: { ...none, canCopy: true } }), packaged)
  assert.deepEqual(labels(items), ['Copy'])
  assert.deepEqual(items[0].run, ['copy'])
})

test('a link: Copy link and Open in browser', () => {
  const items = menuFor(click({ linkURL: 'https://slandr.dev/' }), packaged)
  assert.deepEqual(labels(items), ['Copy link', 'Open in browser'])
  assert.deepEqual(item(items, 'Copy link').run, ['copyText', 'https://slandr.dev/'])
  assert.deepEqual(item(items, 'Open in browser').run, ['openOutside', 'https://slandr.dev/'])
  // With text selected in it too
  assert.deepEqual(labels(menuFor(click({ linkURL: 'https://slandr.dev/', selectionText: 'slandr', editFlags: { ...none, canCopy: true } }), packaged)), ['Copy link', 'Open in browser', '-', 'Copy'])
})

test('a mail link: the address alone, and Send email', () => {
  const items = menuFor(click({ linkURL: 'mailto:some%20one@example.com?subject=Hi' }), packaged)
  assert.deepEqual(labels(items), ['Copy email address', 'Send email'])
  assert.deepEqual(item(items, 'Copy email address').run, ['copyText', 'some one@example.com'])
})

test('a link that may not leave the app: copied, never opened', () => {
  for (const linkURL of ['file:///etc/passwd', 'smb://server/share', 'javascript:alert(1)', 'madeup://x', 'ms-settings:privacy', 'slandr://kestrel.lan/i/7fk2qa'])
    assert.deepEqual(labels(menuFor(click({ linkURL }), packaged)), ['Copy link'], linkURL)
})

test('a picture on the instance: Copy image and Save image as…', () => {
  const srcURL = 'https://kestrel.lan/api/uploads/abc.png'
  const items = menuFor(click({ mediaType: 'image', srcURL, hasImageContents: true }), packaged)
  assert.deepEqual(labels(items), ['Copy image', 'Save image as…'])
  assert.deepEqual(item(items, 'Copy image').run, ['copyImageAt', 40, 60])
  assert.deepEqual(item(items, 'Save image as…').run, ['downloadURL', srcURL])
  // A picture that's also a link
  assert.deepEqual(labels(menuFor(click({ mediaType: 'image', srcURL, hasImageContents: true, linkURL: 'https://kestrel.lan/api/uploads/abc.png' }), packaged)), ['Copy link', 'Open in browser', '-', 'Copy image', 'Save image as…'])
})

test('a picture from anywhere else: nothing for it', () => {
  for (const srcURL of ['https://elsewhere.example/cat.png', 'http://kestrel.lan/x.png', 'https://kestrel.lan.evil.example/x.png', 'data:image/png;base64,AAAA', 'file:///C:/x.png'])
    assert.deepEqual(menuFor(click({ mediaType: 'image', srcURL, hasImageContents: true }), packaged), [], srcURL)
  // The app's own pages (the welcome page) have no instance to match
  assert.deepEqual(menuFor(click({ mediaType: 'image', srcURL: 'https://kestrel.lan/x.png', hasImageContents: true }), { origin: '', packaged: true }), [])
})

test('Inspect only outside a packaged build', () => {
  assert.deepEqual(labels(menuFor(click(), { origin, packaged: false })), ['Inspect'])
  const items = menuFor(click({ selectionText: 'x', editFlags: { ...none, canCopy: true } }), { origin, packaged: false })
  assert.deepEqual(labels(items), ['Copy', '-', 'Inspect'])
  assert.deepEqual(item(items, 'Inspect').run, ['inspect', 40, 60])
  assert.equal(item(menuFor(click({ selectionText: 'x', editFlags: { ...none, canCopy: true } }), packaged), 'Inspect'), undefined)
})
