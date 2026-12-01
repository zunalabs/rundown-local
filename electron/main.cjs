const { app, BrowserWindow, ipcMain, clipboard, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')

const DEV_URL = process.env.RUNDOWN_LOCAL_DEV_URL
let recordingsDir

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: '#0a0a0b',
    title: 'Rundown Local',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  if (DEV_URL) win.loadURL(`${DEV_URL}/host.html`)
  else win.loadFile(path.join(__dirname, '..', 'dist', 'host.html'))
}

function safeName(value) {
  if (typeof value !== 'string' || !/^[\w.-]{1,120}$/.test(value)) throw new Error('Invalid name')
  return value
}

ipcMain.handle('local:copy', (_e, text) => clipboard.writeText(String(text)))

ipcMain.handle('local:write-chunk', async (_e, session, file, bytes) => {
  const dir = path.join(recordingsDir, safeName(session))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, safeName(file)), Buffer.from(bytes))
})

ipcMain.handle('local:write-file', async (_e, session, file, text) => {
  const dir = path.join(recordingsDir, safeName(session))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, safeName(file)), String(text))
})

ipcMain.handle('local:open-recordings', () => shell.openPath(recordingsDir))

app.whenReady().then(() => {
  recordingsDir = path.join(app.getPath('documents'), 'Rundown Local')
  createWindow()
})
app.on('window-all-closed', () => app.quit())
