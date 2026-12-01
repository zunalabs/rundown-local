import { useEffect, useReducer, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../shared/styles.css'
import { formatBytes, formatTime, setTrackEnabled } from '../shared/media'
import { loadIceServers } from '../shared/signal'
import { Badge, Brand, DeviceFields, Icons, Tile, useDevicePicker, useNow } from '../shared/ui'
import { GuestController } from './controller'

const room = /\/join\/([a-z0-9-]{8,64})\/?$/.exec(location.pathname)?.[1] ?? new URLSearchParams(location.search).get('room') ?? ''
const signalUrl = location.origin
const debug = new URLSearchParams(location.search).has('debug')

function App() {
  const picker = useDevicePicker()
  const [name, setName] = useState(() => localStorage.getItem('rl-name') || '')
  const [ctl, setCtl] = useState<GuestController | null>(null)
  const [left, setLeft] = useState(false)
  const [, render] = useReducer((n: number) => n + 1, 0)

  if (!room) return <Message title="This link is missing a room" body="Ask the host for a fresh invite link." />
  if (left) return <Message title="You left the studio" body="Thanks for recording. You can close this tab." />

  const join = async () => {
    if (!picker.stream || !name.trim()) return
    localStorage.setItem('rl-name', name.trim())
    const ice = await loadIceServers(signalUrl)
    const c = new GuestController(signalUrl, room, name.trim(), picker.stream, ice, render)
    if (debug) Object.assign(window, { rundownGuest: c })
    setCtl(c)
  }

  if (ctl) return <Call ctl={ctl} onLeft={() => setLeft(true)} />

  return (
    <div className="center">
      <div className="card">
        <div className="card-head">
          <Brand />
          <h1>Get ready to record</h1>
          <p>You record on this device at full quality, and your recording goes straight to the host. Nothing to install and no account.</p>
        </div>
        <div className="green-room">
          <Tile stream={picker.stream} label={name || 'You'} muted mirror />
          <form className="form" onSubmit={(e) => { e.preventDefault(); void join() }}>
            <label className="field">
              <span className="label">Your name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name shown to the host" maxLength={60} autoFocus />
            </label>
            <DeviceFields picker={picker} />
            {picker.error && <p className="error">Camera or microphone unavailable. Allow access in your browser and reload. ({picker.error})</p>}
            <button type="submit" className="btn btn-primary btn-lg" disabled={!picker.stream || !name.trim()}>Join studio</button>
            <p className="hint">Room <span className="mono">{room}</span>. Use headphones to keep echo out of your recording.</p>
          </form>
        </div>
      </div>
    </div>
  )
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="center">
      <div className="card" style={{ width: 'min(480px, 100%)' }}>
        <Brand />
        <div className="card-head"><h1>{title}</h1><p>{body}</p></div>
      </div>
    </div>
  )
}

function Call({ ctl, onLeft }: { ctl: GuestController; onLeft: () => void }) {
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const nowMs = useNow(!!ctl.recording)
  const elapsed = ctl.recording ? nowMs - ctl.recording.since : 0
  const tracks = Object.values(ctl.tracks)
  const recorded = tracks.reduce((n, t) => n + t.recorded, 0)
  const recordedBytes = tracks.reduce((n, t) => n + t.recordedBytes, 0)
  const pending = ctl.pending
  const delivered = recorded - pending
  const connected = ctl.peerState === 'connected'

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (ctl.recording || ctl.pending) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [ctl])

  const leave = async () => {
    const lost = ctl.store.volatile
    const question = lost
      ? `${lost} chunks could not be saved on this device and will be lost if you leave before they reach the host. Leave anyway?`
      : ctl.pending
        ? `${ctl.pending} chunks have not reached the host yet. Leave anyway? They stay on this device and send next time you open the link.`
        : 'The host is still recording. Leave?'
    if ((ctl.recording || ctl.pending) && !confirm(question)) return
    await ctl.leave()
    onLeft()
  }

  return (
    <div className="app">
      <header className="topbar">
        <Brand />
        <span className="divider" />
        <span className="room-name">{ctl.hostName}'s studio</span>
        {ctl.recording && <Badge tone="live" dot>REC <span className="mono">{formatTime(elapsed)}</span></Badge>}
        <span className="spacer" />
        {ctl.fatal ? <Badge tone="warn">{ctl.fatal}</Badge>
          : connected ? <Badge tone="ok" dot>Connected</Badge>
          : <Badge tone="warn">{ctl.hostOnline ? 'Connecting to host' : ctl.signalStatus === 'open' ? 'Waiting for the host' : 'Reconnecting'}</Badge>}
      </header>

      <main className="stage" style={{ ['--cols' as string]: 2 }}>
        <Tile stream={ctl.hostStream} label={ctl.hostName} sub={connected ? 'Host' : 'Not connected'} recording={!!ctl.recording} />
        <Tile stream={ctl.stream} label={ctl.name} sub="You" muted mirror recording={!!ctl.recording} />
      </main>

      <aside className="rail">
        <span className="label">Your recording</span>
        <div className="take">
          <div className="take-top">
            <span className="take-name">{ctl.name}</span>
            {ctl.recording ? <Badge tone="live" dot>Recording</Badge> : pending ? <Badge>Sending</Badge> : recorded ? <Badge tone="ok">Delivered</Badge> : <Badge>Ready</Badge>}
          </div>
          <div className="take-row"><span>Recorded on this device</span><b className="mono">{formatBytes(recordedBytes)}</b></div>
          <div className="take-row"><span>Delivered to host</span><b className="mono">{delivered}/{recorded} chunks</b></div>
          <div className={`bar${recorded && !pending ? ' done' : ''}`}><i style={{ width: `${recorded ? (delivered / recorded) * 100 : 0}%` }} /></div>
          {ctl.rttMs >= 0 && <div className="take-row"><span>Clock offset</span><b className="mono">{ctl.offsetMs.toFixed(1)} ms</b></div>}
        </div>
        <p className="hint">
          {ctl.persistent
            ? 'Chunks are kept on this device until the host confirms it has them, so a dropped connection or closed tab loses nothing.'
            : 'This browser keeps chunks in memory only. Keep this tab open until everything is delivered.'}
        </p>
        {debug && (
          <div className="take">
            <span className="label">Debug</span>
            <button className="btn" onClick={() => ctl.simulateDrop(6000)}>Drop connection for 6 s</button>
          </div>
        )}
      </aside>

      <footer className="controls">
        <div className="controls-left">
          <button className={`icon-btn${micOn ? '' : ' off'}`} aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'} aria-pressed={!micOn} onClick={() => { setTrackEnabled(ctl.stream, 'audio', !micOn); setMicOn(!micOn) }}>{micOn ? Icons.mic : Icons.micOff}</button>
          <button className={`icon-btn${camOn ? '' : ' off'}`} aria-label={camOn ? 'Turn camera off' : 'Turn camera on'} aria-pressed={!camOn} onClick={() => { setTrackEnabled(ctl.stream, 'video', !camOn); setCamOn(!camOn) }}>{camOn ? Icons.cam : Icons.camOff}</button>
        </div>
        <div className="controls-center">
          <span className={`timer${ctl.recording ? ' live' : ''}`}>{formatTime(elapsed)}</span>
        </div>
        <div className="controls-right">
          <button className="btn" onClick={leave}>{Icons.leave}Leave</button>
        </div>
      </footer>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
