/* eslint-disable @typescript-eslint/no-require-imports -- a sandboxed preload is CommonJS */
// The "Updating Slandr" page's way to the shell (updating.js in src/): what's going in, and where its spinner is.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('slandrUpdating', {
  open: () => ipcRenderer.invoke('updating:open'),
  ready: (spinner) => ipcRenderer.send('updating:ready', spinner),
  onSpinner: (callback) => { ipcRenderer.on('updating:spinner', (_e, shown) => callback(shown)) },
})
