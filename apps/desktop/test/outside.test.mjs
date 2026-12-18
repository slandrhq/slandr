// Which addresses may leave the app (0.9.18, outside.js): web and mail
// addresses go to the system, slandr:// links to the app, nothing else
// anywhere. Plain Node, no Electron or display:
//   node --test apps/desktop/test/outside.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { originOf, outsideKind } from '../src/outside.js'

test('web and mail addresses leave the app', () => {
  for (const url of ['https://slandr.dev/self-hosting', 'http://kestrel.lan:8080/x?y=1#z', 'HTTPS://EXAMPLE.COM/', 'mailto:someone@example.com', 'mailto:someone@example.com?subject=Hi'])
    assert.equal(outsideKind(url), 'open', url)
})

test('a slandr:// link is the app’s own', () => {
  assert.equal(outsideKind('slandr://kestrel.lan/i/7fk2qa'), 'app')
  assert.equal(outsideKind('SLANDR://kestrel.lan/'), 'app')
})

test('anything else goes nowhere', () => {
  for (const url of [
    'file:///C:/Windows/System32/calc.exe', 'file:///etc/passwd', 'file://server/share/run.exe',
    'smb://server/share', '\\\\server\\share\\run.exe',
    'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)',
    'ms-settings:privacy', 'ms-msdt:/id PCWDiagnostic', 'search-ms:query=x', 'steam://run/1', 'zoommtg://zoom.us/join',
    'madeup-scheme://anything', 'x:y', 'slandr-app://welcome/', 'ftp://example.com/', 'tel:+12085550100',
    '', 'not an address', '/relative/path', null, undefined, 42,
  ]) assert.equal(outsideKind(url), null, String(url))
})

test('origins, safely', () => {
  assert.equal(originOf('https://kestrel.lan/a/b'), 'https://kestrel.lan')
  assert.equal(originOf('blob:https://kestrel.lan/0b9f'), 'https://kestrel.lan')
  assert.equal(originOf('data:image/png;base64,AAAA'), 'null')
  assert.equal(originOf('not an address'), null)
})
