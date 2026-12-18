// Spell checking from the app's own dictionary (0.10.0 DA, decision 4). Chromium's spell checker on Linux fetches
// its Hunspell dictionaries from Google's servers the first time a view needs one; the app ships Chromium's en-US
// dictionary instead (dictionaries/, THIRD-PARTY-NOTICES.md), copies it into the session's dictionary folder before
// the app is ready (Chromium looks for it as the session starts: copied at ready, the first run still asked for a
// download), and points the download address at the app's own scheme, which answers no dictionary, so no view
// fetches one from anyone. English only on Linux until the translations (1.4.0) bring theirs. Windows checks with the
// system's own spell checker, as before; a language it lacks is left unchecked rather than fetched.
import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Chromium's file for en-US (its name says the dictionary's version, which Chromium asks for by name). */
export const DICTIONARY = 'en-US-10-1.bdic'
// Where a download would go: the app's own scheme (client.js), which has no dictionary to give
export const NOWHERE = 'slandr-app://dictionaries/'

const here = path.dirname(fileURLToPath(import.meta.url))
const shipped = () => (app.isPackaged ? path.join(process.resourcesPath, 'dictionaries', DICTIONARY) : path.resolve(here, '../dictionaries', DICTIONARY))

/** Before the app is ready: the app's dictionary in the default session's folder. */
export function placeDictionary() {
  try {
    const from = shipped()
    const dir = path.join(app.getPath('userData'), 'Dictionaries')
    const to = path.join(dir, DICTIONARY)
    // Copied when missing or not the app's own (a cut-short or older copy)
    if (!existsSync(to) || statSync(to).size !== statSync(from).size) {
      mkdirSync(dir, { recursive: true })
      copyFileSync(from, to)
    }
  } catch (err) { console.error('spelling: the app’s dictionary couldn’t be put in place:', err?.message ?? err) }
}

/** At ready, before any view: no download from anywhere, and English on Linux. */
export function setUp(ses) {
  ses.setSpellCheckerDictionaryDownloadURL(NOWHERE)
  if (process.platform === 'linux') ses.setSpellCheckerLanguages(['en-US'])
}
