import { useEffect, useReducer, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../shared/styles.css'
import { randomId } from '../shared/protocol'
import { Brand, DeviceSetup, useDevicePicker } from '../shared/ui'
import { ShieldCheck } from '../shared/icons'
import { HostController } from './host'
import { GuestController } from './guest'
import { Studio } from './studio'
import { Call } from './call'

const api = window.rundownLocal

function savedRoom() {
  const saved = localStorage.getItem('rl-room')
  if (saved && /^[0-9a-f]{16}$/.test(saved)) return saved
  return newRoom()
}

function newRoom() {
  const fresh = randomId(8)
  localStorage.setItem('rl-room', fresh)
  return fresh
}

type Mode = 'host' | 'join'

function App() {
  const picker = useDevicePicker()
  const [config, setConfig] = useState<Awaited<ReturnType<NonNullable<typeof api>['config']>> | null>(null)
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('rl-mode') === 'join' ? 'join' : 'host'))
  const [room, setRoom] = useState(savedRoom)
  const [code, setCode] = useState(() => localStorage.getItem('rl-code') || '')
  const [name, setName] = useState(() => localStorage.getItem('rl-name') || '')
  const [host, setHost] = useState<HostController | null>(null)
  const [guest, setGuest] = useState<GuestController | null>(null)
  const [left, setLeft] = useState(false)
  const [, render] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    void api?.config().then(setConfig)
  }, [])

  if (!api) return <Message title="Open Rundown Local" body="This page only runs inside the Rundown Local desktop app." />
  if (left) return <Message title="You left the studio" body="Thanks for recording. You can close the app." action={<button className="btn btn-primary btn-lg" onClick={() => location.reload()}>Back to start</button>} />
  if (host) return <Studio ctl={host} recordingsDir={config?.recordingsDir ?? ''} />
  if (guest) return <Call ctl={guest} debug={!!config?.debug} onLeft={() => setLeft(true)} />

  const trimmed = code.trim()
  const ready = !!config && !!picker.stream && !!name.trim() && (mode === 'host' || trimmed.length > 0)

  const start = () => {
    if (!ready || !picker.stream) return
    localStorage.setItem('rl-name', name.trim())
    localStorage.setItem('rl-mode', mode)
    if (mode === 'host') return setHost(new HostController(api, room, name.trim(), picker.stream, render))
    localStorage.setItem('rl-code', trimmed)
    const c = new GuestController(api, trimmed, name.trim(), picker.stream, render)
    if (config?.debug) Object.assign(window, { rundownGuest: c })
    setGuest(c)
  }

  return (
    <div className="welcome">
      <form className="welcome-main" onSubmit={(e) => { e.preventDefault(); start() }}>
        <Brand large />
        <div className="mode-switch" role="radiogroup" aria-label="Start or join">
          <button type="button" role="radio" aria-checked={mode === 'host'} onClick={() => setMode('host')}>Start a room</button>
          <button type="button" role="radio" aria-checked={mode === 'join'} onClick={() => setMode('join')}>Join a room</button>
        </div>
        <h1>{mode === 'host' ? 'Open your studio' : 'Get ready to record'}</h1>
        <p className="welcome-sub"><ShieldCheck size={15} />
          {mode === 'host' ? 'Everyone records on their own computer. Takes come straight to this one.' : 'You record on this computer at full quality. It goes straight to the host.'}
        </p>
        <DeviceSetup picker={picker} />
        <div className="welcome-form">
          <label className="field">
            <span>Your name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={mode === 'host' ? 'Shown to your guests' : 'Shown to the host'} maxLength={60} />
          </label>
          {mode === 'host' ? (
            <div className="field">
              <span>Room</span>
              <div className="room-field">
                <input value={room} readOnly aria-label="Room" />
                <button type="button" className="btn" style={{ height: 34 }} onClick={() => setRoom(newRoom())}>New room</button>
              </div>
            </div>
          ) : (
            <label className="field">
              <span>Room code</span>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code from the host" spellCheck={false} autoComplete="off" />
            </label>
          )}
        </div>
        <div className="welcome-actions">
          <button type="submit" className="btn btn-primary btn-lg" disabled={!ready}>{mode === 'host' ? 'Open studio' : 'Join studio'}</button>
        </div>
        <p className="welcome-foot">
          {mode === 'host' ? (config ? `Recordings are saved to ${config.recordingsDir}` : '') : 'Use headphones to keep echo out of your recording.'}
        </p>
      </form>
    </div>
  )
}

function Message({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="welcome">
      <main className="welcome-main">
        <Brand large />
        <h1>{title}</h1>
        <p className="welcome-sub">{body}</p>
        {action && <div className="welcome-actions">{action}</div>}
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
