const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('rundownLocal', {
  config: () => ipcRenderer.invoke('local:config'),
  copy: (text) => ipcRenderer.invoke('local:copy', text),
  writePart: (session, track, seq, sha256, bytes) => ipcRenderer.invoke('local:write-part', session, track, seq, sha256, bytes),
  listParts: (session, track) => ipcRenderer.invoke('local:list-parts', session, track),
  finalize: (session, track, file, total) => ipcRenderer.invoke('local:finalize', session, track, file, total),
  writeManifest: (session, manifest) => ipcRenderer.invoke('local:write-manifest', session, manifest),
  readManifest: (session) => ipcRenderer.invoke('local:read-manifest', session),
  createEpisode: (session, options) => ipcRenderer.invoke('local:create-episode', session, options),
  reveal: (session, file) => ipcRenderer.invoke('local:reveal', session, file),
  onEpisodeProgress: (callback) => {
    const listener = (_e, session, ratio) => callback(session, ratio)
    ipcRenderer.on('local:episode-progress', listener)
    return () => ipcRenderer.removeListener('local:episode-progress', listener)
  }
})
