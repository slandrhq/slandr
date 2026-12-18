// The Creator's reset-link command on Profile and Security (0103-first-hour-2 fix 2): pasted into a shell as shown, it
// passes the address as one word, whatever the address holds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resetLinkCommand, shellWord } from '../../src/lib/resetLinkCommand.ts'

test('a plain address stays as it is', () => {
  assert.equal(resetLinkCommand('creator@test.local'), 'deploy/slandr reset-link creator@test.local')
  assert.equal(resetLinkCommand('A.b+c_d-e@x.example'), 'deploy/slandr reset-link A.b+c_d-e@x.example')
})

test('an address with an apostrophe or other shell characters is quoted', () => {
  assert.equal(resetLinkCommand("o'neil@test.local"), `deploy/slandr reset-link 'o'\\''neil@test.local'`)
  assert.equal(shellWord('a$b@x'), `'a$b@x'`)
})

test('bash reads each quoted address back as one word, unchanged', { skip: spawnSync('bash', ['-c', 'true']).status !== 0 }, () => {
  for (const email of ["o'neil@test.local", 'a b@x', 'a$(id)@x', "''@x", 'a"b`c\\d!e@x', 'plain@x']) {
    const out = spawnSync('bash', ['-c', `set -- ${shellWord(email)}; printf '%s|%s' "$#" "$1"`], { encoding: 'utf8' })
    assert.equal(out.stdout, `1|${email}`, email)
  }
})

test('no address: the command alone', () => {
  assert.equal(resetLinkCommand(undefined), 'deploy/slandr reset-link')
})
