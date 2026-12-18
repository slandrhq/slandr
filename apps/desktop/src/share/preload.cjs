/* eslint-disable @typescript-eslint/no-require-imports -- a sandboxed preload is CommonJS */
// The picker page's way to the shell (share.js): the sources as they arrive, the choice.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('slandrShare', {
  open: () => ipcRenderer.invoke('share:open'),
  onOffer: (callback) => { ipcRenderer.on('share:offer', (_e, offer) => callback(offer)) },
  onDone: (callback) => { ipcRenderer.on('share:done', () => callback()) },
  onWindows: (callback) => { ipcRenderer.on('share:windows', (_e, found) => callback(found)) },
  choose: (id, audio, name) => ipcRenderer.send('share:choose', { id, audio, name }),
  cancel: () => ipcRenderer.send('share:cancel'),
})
