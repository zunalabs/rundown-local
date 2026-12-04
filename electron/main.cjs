const { app, BrowserWindow, ipcMain, clipboard, shell, session } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const { createReadStream, createWriteStream } = require('node:fs')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const { planEpisode, runEpisode } = require('./episode.cjs')
const { P2P } = require('./p2p.cjs')

const DEV_URL = process.env.RUNDOWN_LOCAL_DEV_URL
const SAFE = /^[A-Za-z0-9][\w-]{0,79}$/
const FILE = /^[A-Za-z0-9][\w.-]{0,119}$/
let recordingsDir
let p2p
let win
const episodes = new Map()

app.setPath('userData', process.env.RUNDOWN_LOCAL_PROFILE || path.join(app.getPath('appData'), 'rundown-local'))

if (process.env.RUNDOWN_LOCAL_FAKE_MEDIA === '1') {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#000000',
    title: 'Rundown Local',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!DEV_URL || !url.startsWith(DEV_URL)) e.preventDefault()
  })
  if (DEV_URL) win.loadURL(`${DEV_URL}/index.html`)
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
}

function check(re, value, what) {
  if (typeof value !== 'string' || !re.test(value)) throw new Error(`Invalid ${what}`)
  return value
}

const sessionDir = (s) => path.join(recordingsDir, check(SAFE, s, 'session'))
const partsDir = (s, t) => path.join(sessionDir(s), '.parts', check(SAFE, t, 'track'))
const partName = (seq) => `${String(seq).padStart(7, '0')}.part`

ipcMain.handle('local:config', () => ({ recordingsDir, platform: process.platform, debug: process.env.RUNDOWN_LOCAL_DEBUG === '1' }))
ipcMain.handle('local:copy', (_e, text) => clipboard.writeText(String(text)))

// The host's own take: every chunk is hashed before it touches the session folder.
ipcMain.handle('local:write-part', async (_e, s, t, seq, sha256, bytes) => {
  if (!Number.isInteger(seq) || seq < 0 || seq > 9_999_999) throw new Error('Invalid seq')
  const buf = Buffer.from(bytes)
  const digest = crypto.createHash('sha256').update(buf).digest('hex')
  if (digest !== sha256) return { ok: false, reason: 'hash mismatch' }
  const dir = partsDir(s, t)
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, partName(seq))
  await fs.writeFile(`${file}.tmp`, buf)
  await fs.rename(`${file}.tmp`, file)
  return { ok: true }
})

ipcMain.handle('local:list-parts', async (_e, s, t) => {
  const names = await fs.readdir(partsDir(s, t)).catch(() => [])
  return names.filter((n) => /^\d{7}\.part$/.test(n)).map((n) => Number(n.slice(0, 7)))
})

// Joins the contiguous run of parts from seq 0 into the track file. When every
// expected part is present the parts are removed; otherwise they are kept so a
// late resend can complete the file later.
ipcMain.handle('local:finalize', async (_e, s, t, file, total) => {
  const dir = partsDir(s, t)
  const target = path.join(sessionDir(s), check(FILE, file, 'file'))
  const have = new Set((await fs.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.part')))
  let chunks = 0
  while (have.has(partName(chunks))) chunks++
  if (!chunks) return { chunks: 0, bytes: 0, complete: false }
  const out = createWriteStream(`${target}.tmp`)
  for (let i = 0; i < chunks; i++) await pipeline(createReadStream(path.join(dir, partName(i))), out, { end: false })
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())))
  await fs.rename(`${target}.tmp`, target)
  const { size } = await fs.stat(target)
  const complete = Number.isInteger(total) && chunks === total
  if (complete) {
    await fs.rm(dir, { recursive: true, force: true })
    await fs.rmdir(path.dirname(dir)).catch(() => {})
  }
  return { chunks, bytes: size, complete }
})

ipcMain.handle('local:write-manifest', async (_e, s, manifest) => {
  const dir = sessionDir(s)
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'manifest.json')
  await fs.writeFile(`${file}.tmp`, JSON.stringify(manifest, null, 2))
  await fs.rename(`${file}.tmp`, file)
})

ipcMain.handle('local:read-manifest', async (_e, s) => {
  try {
    return JSON.parse(await fs.readFile(path.join(sessionDir(s), 'manifest.json'), 'utf8'))
  } catch {
    return null
  }
})

ipcMain.handle('local:create-episode', async (e, s, options) => {
  const dir = sessionDir(s)
  if (episodes.has(s)) return episodes.get(s)
  const job = (async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'))
    const plan = planEpisode(manifest, dir, { layout: options?.layout })
    const result = await runEpisode(plan, dir, {
      onProgress: (ratio) => !e.sender.isDestroyed() && e.sender.send('local:episode-progress', s, ratio)
    })
    return { ...result, dir }
  })()
  episodes.set(s, job)
  try {
    return await job
  } finally {
    episodes.delete(s)
  }
})

ipcMain.handle('local:reveal', async (_e, s, file) => {
  const dir = s ? sessionDir(s) : recordingsDir
  await fs.mkdir(dir, { recursive: true })
  if (file) return shell.showItemInFolder(path.join(dir, check(FILE, file, 'file')))
  return shell.openPath(dir)
})

// ---------- Peer to peer ----------

const toRenderer = (channel, ...args) => win && !win.isDestroyed() && win.webContents.send(`p2p:${channel}`, ...args)
const targetFile = (s, file) => path.join(sessionDir(s), check(FILE, file, 'file'))

ipcMain.handle('p2p:host', (_e, roomId) => p2p.host(String(roomId)))
ipcMain.handle('p2p:join', (_e, code) => p2p.join(String(code)))
ipcMain.handle('p2p:leave', () => p2p.leave())
ipcMain.handle('p2p:send', (_e, id, msg) => p2p.send(String(id), msg))
ipcMain.on('p2p:media', (_e, id, frame) => p2p.media(id ? String(id) : null, frame))
ipcMain.handle('p2p:open-take', (_e, track) => p2p.openTake(check(SAFE, track, 'track')))
ipcMain.handle('p2p:append-take', (_e, track, bytes) => p2p.appendTake(check(SAFE, track, 'track'), bytes))
ipcMain.handle('p2p:clear-take', (_e, track) => p2p.clearTake(check(SAFE, track, 'track')))
ipcMain.handle('p2p:receive-take', async (_e, s, track, key, file) => {
  await fs.mkdir(sessionDir(s), { recursive: true })
  return p2p.receiveTake(check(SAFE, track, 'track'), String(key), targetFile(s, file))
})
ipcMain.handle('p2p:finish-take', (_e, track, length) => p2p.finishTake(check(SAFE, track, 'track'), length))
ipcMain.handle('p2p:drop', (_e, ms) => p2p.drop(Math.min(Math.max(Number(ms) || 0, 0), 60_000)))

app.whenReady().then(() => {
  recordingsDir = process.env.RUNDOWN_LOCAL_RECORDINGS || path.join(app.getPath('documents'), 'Rundown Local')
  p2p = new P2P({ storageDir: path.join(app.getPath('userData'), 'p2p'), bootstrap: process.env.RUNDOWN_LOCAL_BOOTSTRAP, emit: toRenderer })
  const allowed = new Set(['media', 'clipboard-sanitized-write'])
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission))
  createWindow()
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', (e) => {
  if (!p2p) return
  e.preventDefault()
  const closing = p2p
  p2p = null
  void closing.close().catch(() => {}).finally(() => app.exit(0))
})
