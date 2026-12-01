const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('rundownLocal', {
  copy: (text) => ipcRenderer.invoke('local:copy', text),
  writeChunk: (session, file, bytes) => ipcRenderer.invoke('local:write-chunk', session, file, bytes),
  writeFile: (session, file, text) => ipcRenderer.invoke('local:write-file', session, file, text),
  openRecordings: () => ipcRenderer.invoke('local:open-recordings')
})
