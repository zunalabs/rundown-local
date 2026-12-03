const { contextBridge, ipcRenderer } = require('electron')

const on = (channel) => (callback) => {
  const listener = (_e, ...args) => callback(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('rundownLocal', {
  config: () => ipcRenderer.invoke('local:config'),
  copy: (text) => ipcRenderer.invoke('local:copy', text),
  writePart: (session, track, seq, sha256, bytes) => ipcRenderer.invoke('local:write-part', session, track, seq, sha256, bytes),
  finalize: (session, track, file, total) => ipcRenderer.invoke('local:finalize', session, track, file, total),
  writeManifest: (session, manifest) => ipcRenderer.invoke('local:write-manifest', session, manifest),
  createEpisode: (session, options) => ipcRenderer.invoke('local:create-episode', session, options),
  reveal: (session, file) => ipcRenderer.invoke('local:reveal', session, file),
  onEpisodeProgress: on('local:episode-progress'),
  p2p: {
    host: (roomId) => ipcRenderer.invoke('p2p:host', roomId),
    join: (code) => ipcRenderer.invoke('p2p:join', code),
    leave: () => ipcRenderer.invoke('p2p:leave'),
    send: (id, msg) => ipcRenderer.invoke('p2p:send', id, msg),
    media: (id, frame) => ipcRenderer.send('p2p:media', id, frame),
    openTake: (track) => ipcRenderer.invoke('p2p:open-take', track),
    appendTake: (track, bytes) => ipcRenderer.invoke('p2p:append-take', track, bytes),
    clearTake: (track) => ipcRenderer.invoke('p2p:clear-take', track),
    receiveTake: (session, track, key, file) => ipcRenderer.invoke('p2p:receive-take', session, track, key, file),
    finishTake: (track, length) => ipcRenderer.invoke('p2p:finish-take', track, length),
    drop: (ms) => ipcRenderer.invoke('p2p:drop', ms),
    onPeer: on('p2p:peer'),
    onControl: on('p2p:control'),
    onMedia: on('p2p:media'),
    onTake: on('p2p:take')
  }
})
