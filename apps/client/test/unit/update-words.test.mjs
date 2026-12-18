// This computer's update words (1.0.0, 100-desktop-feed S2): the app looks at slandr.dev/desktop with no session and
// downloads from Slandr's releases on GitHub, so the privacy notice under Legal notices says so (the user's words, D5),
// the sign-in line is gone (no update check sends a sign-in), and a refused update points at slandr.dev/app for the
// built-in feed and at the feed's own instance otherwise. The other lines are as they were, word for word.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../../src/', import.meta.url))
const LOCALES = fileURLToPath(new URL('../../../../packages/shared/locales/', import.meta.url))
const words = () => import('../../src/lib/updateWords.ts')

const NOTICE = 'Updates come from slandr.dev and GitHub, whatever instance you use. Ten seconds after the app starts, and every six hours after that, this app asks slandr.dev/desktop, run by Candr Software LLC, whether there’s a newer version, and if there is, downloads it from Slandr’s releases on GitHub. Each check sends your IP address, whether you use Windows or Linux, and the app’s language setting (such as en-US). It sends no account, cookie or install ID. Candr Software uses the checks only to deliver updates and doesn’t log them; Cloudflare, which hosts slandr.dev for Candr Software, and GitHub may keep their own records. In this version, the checks can’t be turned off.'
const REFUSED = 'This update isn’t signed by Slandr, so it wasn’t downloaded. If this keeps happening, reinstall from '
const state = (more) => ({ status: 'error', version: null, progress: null, error: null, checkedAt: null, current: '1.0.0', ...more })

test('the notice under Legal notices is the user’s words, and English’s catalog has them', async () => {
  const { UPDATER_NOTICE } = await words()
  assert.equal(UPDATER_NOTICE, NOTICE)
  const en = JSON.parse(readFileSync(path.join(LOCALES, 'en/app.json'), 'utf8'))
  assert.equal(en[NOTICE], NOTICE)
  assert.ok(!Object.keys(en).some((k) => k.startsWith('Updates come from slandr.app')), 'the slandr.app notice is gone from the catalog')
})

test('a refused update names slandr.dev/app for slandr.dev’s feed, and the feed’s own instance otherwise', async () => {
  const { updateLine, reinstallAddress } = await words()
  const cases = [['slandr.dev', 'slandr.dev/app'], ['updates.example.org', 'updates.example.org/settings/install'], ['slandr.app', 'slandr.app/settings/install'], [null, 'slandr.dev/app'], [undefined, 'slandr.dev/app']]
  for (const [feedHost, address] of cases) {
    assert.equal(reinstallAddress(feedHost), address)
    for (const unverified of ['unsigned', 'bad-signature', 'wrong-file', 'unknown-key', 'malformed']) {
      assert.equal(updateLine(state({ unverified, feedHost, error: 'refused' })), `${REFUSED}${address}.`, `${unverified} from ${feedHost}`)
    }
  }
})

test('an older app’s sign-in state reads as an ordinary failed check, with no sign-in line', async () => {
  const { updateLine } = await words()
  assert.equal(updateLine(state({ signIn: 'slandr.app', error: 'HttpError: 401' })), 'Couldn’t check for updates: HttpError: 401')
  assert.equal(updateLine(state({ signIn: 'slandr.app', error: 'HttpError: 401', checkedAt: Date.now() - 5 * 60000 })), 'Couldn’t check for updates: HttpError: 401 · checked 5 min ago')
})

test('the other update lines are as they were', async () => {
  const { updateLine } = await words()
  const ago = Date.now() - 3 * 60000
  const lines = [
    [null, ''],
    [state({ status: 'idle' }), 'Checks for a new release a little after each start, and every six hours.'],
    [state({ status: 'checking' }), 'Looking for a new release…'],
    [state({ status: 'available', version: '1.0.1' }), '1.0.1 is out.'],
    [state({ status: 'downloading', version: '1.0.1', progress: 42 }), 'Downloading 1.0.1… 42%'],
    [state({ status: 'ready', version: '1.0.1', admin: true }), '1.0.1 is downloaded and waiting for a restart. Windows asks you to allow it first, since Slandr is installed for everyone on this computer.'],
    [state({ status: 'none' }), 'Up to date'],
    [state({ status: 'none', checkedAt: ago, stale: 120 }), 'Up to date · checked 3 min ago Updates were last signed 120 days ago.'],
    [state({ unverified: 'expired', stale: 130 }), 'The updates on offer were signed 130 days ago, longer ago than Slandr takes, so nothing was downloaded. If this computer’s date is wrong, set it right; if it’s right, the updates need signing again, and this app takes them once they are.'],
    [state({ unverified: 'replayed', feedHost: 'slandr.dev' }), 'The update folder offered an older update than this app already has, so nothing was downloaded.'],
    [state({ unverified: 'older-than-app', feedHost: 'slandr.dev' }), 'The update folder offered an older update than this app already has, so nothing was downloaded.'],
    [state({ error: 'net::ERR_NAME_NOT_RESOLVED' }), 'Couldn’t check for updates: net::ERR_NAME_NOT_RESOLVED'],
    [state({}), 'Couldn’t check for updates: unknown error'],
  ]
  for (const [u, line] of lines) assert.equal(updateLine(u), line, JSON.stringify(u))
})

test('no sign-in line for updates is left in the client or its catalogs, and This computer draws the notice from one place', () => {
  const files = []
  const walk = (dir) => { for (const name of readdirSync(dir)) { const p = path.join(dir, name); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(name)) files.push(p) } }
  walk(CLIENT)
  const found = files.filter((f) => /in the app to get updates|u\.signIn|signIn\?: string/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(CLIENT, f))
  assert.deepEqual(found, [])
  for (const lang of ['en', 'en-XA']) {
    const keys = Object.keys(JSON.parse(readFileSync(path.join(LOCALES, `${lang}/app.json`), 'utf8')))
    assert.deepEqual(keys.filter((k) => /in the app to get updates|reinstall from \{\{host\}\}/.test(k)), [], lang)
  }
  // The notice's words are written once, in lib/updateWords.ts; ThisComputer.tsx draws that constant
  const holding = files.filter((f) => readFileSync(f, 'utf8').includes('Updates come from')).map((f) => path.relative(CLIENT, f))
  assert.deepEqual(holding, [path.join('lib', 'updateWords.ts')])
  assert.match(readFileSync(path.join(CLIENT, 'pages/account/ThisComputer.tsx'), 'utf8'), /id="updater-notice"[^>]*>\{t\(UPDATER_NOTICE\)\}</)
})
