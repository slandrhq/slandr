// The app's own right-click menu (0.9.18): what a browser offers on text,
// links and pictures, which Electron leaves to the app. Made from what the
// page reports about the click (webContents' context-menu event); views.js
// turns it into a native menu and carries out its items. A right click where
// the page draws its own menu never gets here: the page cancels the click
// and Chromium then reports nothing. No Electron here, so the tests can run it.
import { originOf, outsideKind } from './outside.js'

const unescape = (s) => { try { return decodeURIComponent(s) } catch { return s } }

/**
 * The menu for a right click, as plain items: { label, run: [what, ...args], enabled?, accelerator? }, or
 * { type: 'separator' } between groups. Empty when there's nothing to offer. `origin` is the instance's own;
 * `packaged` leaves out Inspect.
 */
export function menuFor(params, { origin, packaged }) {
  const p = params ?? {}
  const can = p.editFlags ?? {}
  const groups = []

  // Spelling: the suggestions for the word under the pointer, each replacing it
  if (p.isEditable && p.misspelledWord) {
    const words = (p.dictionarySuggestions ?? []).slice(0, 5)
    groups.push([
      ...(words.length ? words.map((w) => ({ label: w, run: ['replaceMisspelling', w] })) : [{ label: 'No suggestions', enabled: false }]),
      { label: 'Add to dictionary', run: ['addWord', p.misspelledWord] },
    ])
  }

  // A link: copied as it is (a mail link as the address alone), opened outside only when it may leave the app
  if (p.linkURL) {
    const mail = p.linkURL.toLowerCase().startsWith('mailto:')
    const group = [mail
      ? { label: 'Copy email address', run: ['copyText', unescape(p.linkURL.slice(7).split('?')[0])] }
      : { label: 'Copy link', run: ['copyText', p.linkURL] }]
    if (outsideKind(p.linkURL) === 'open') group.push({ label: mail ? 'Send email' : 'Open in browser', run: ['openOutside', p.linkURL] })
    groups.push(group)
  }

  // A picture: only the instance's own (its uploads, avatars, emoji), never another site's
  if (p.mediaType === 'image' && p.srcURL && origin && originOf(p.srcURL) === origin) {
    groups.push([
      ...(p.hasImageContents === false ? [] : [{ label: 'Copy image', run: ['copyImageAt', p.x, p.y] }]),
      { label: 'Save image as…', run: ['downloadURL', p.srcURL] },
    ])
  }

  // Text: the edits a field allows, or Copy for what's selected outside one
  if (p.isEditable) {
    groups.push([
      { label: 'Cut', run: ['cut'], enabled: !!can.canCut, accelerator: 'CmdOrCtrl+X' },
      { label: 'Copy', run: ['copy'], enabled: !!can.canCopy, accelerator: 'CmdOrCtrl+C' },
      { label: 'Paste', run: ['paste'], enabled: !!can.canPaste, accelerator: 'CmdOrCtrl+V' },
      { label: 'Paste as plain text', run: ['pasteAndMatchStyle'], enabled: !!can.canPaste, accelerator: 'CmdOrCtrl+Shift+V' },
    ], [
      { label: 'Select all', run: ['selectAll'], enabled: !!can.canSelectAll, accelerator: 'CmdOrCtrl+A' },
    ])
  } else if (p.selectionText?.trim() && can.canCopy !== false) {
    groups.push([{ label: 'Copy', run: ['copy'], accelerator: 'CmdOrCtrl+C' }])
  }

  // Development only: the page's element in the developer tools
  if (!packaged) groups.push([{ label: 'Inspect', run: ['inspect', p.x, p.y] }])

  return groups.flatMap((g, i) => (i ? [{ type: 'separator' }, ...g] : g))
}
