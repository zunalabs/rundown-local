import { useEffect, useReducer, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../shared/styles.css'
import { formatBytes, formatTime, setTrackEnabled } from '../shared/media'
import { loadIceServers } from '../shared/signal'
import { Brand, DeviceSetup, Meter, Tile, useDevicePicker, useNow } from '../shared/ui'
import { Camera, CameraOff, Leave, Mic, MicOff, ShieldCheck } from '../shared/icons'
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
  if (ctl) return <Call ctl={ctl} onLeft={() => setLeft(true)} />

  const join = async () => {
    if (!picker.stream || !name.trim()) return
    localStorage.setItem('rl-name', name.trim())
    const ice = await loadIceServers(signalUrl)
    const c = new GuestController(signalUrl, room, name.trim(), picker.stream, ice, render)
    if (debug) Object.assign(window, { rundownGuest: c })
    setCtl(c)
  }

  return (
    <div className="welcome">
      <form className="welcome-main" onSubmit={(e) => { e.preventDefault(); void join() }}>
        <Brand large />
        <h1>Get ready to record</h1>
        <p className="welcome-sub"><ShieldCheck size={15} />You record on this device at full quality. Nothing to install, no account.</p>
        <DeviceSetup picker={picker} />
        <div className="welcome-form" style={{ gridTemplateColumns: '1fr' }}>
          <label className="field">
            <span>Your name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Shown to the host" maxLength={60} autoFocus />
          </label>
        </div>
        <div className="welcome-actions">
          <button type="submit" className="btn btn-primary btn-lg" disabled={!picker.stream || !name.trim()}>Join studio</button>
        </div>
        <p className="welcome-foot">Use headphones to keep echo out of your recording.</p>
      </form>
    </div>
  )
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="welcome">
      <main className="welcome-main">
        <Brand large />
        <h1>{title}</h1>
        <p className="welcome-sub">{body}</p>
      </main>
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
  const connected = ctl.peerState === 'connected'
  const host = ctl.hostName || 'the host'
  const sent = !recorded ? 'Nothing yet' : !pending ? 'All sent' : `${Math.floor(((recorded - pending) / recorded) * 100)}%`
  const video = ctl.stream.getVideoTracks()[0]?.getSettings()

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (ctl.recording || ctl.pending) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [ctl])

  const leave = async () => {
    const lost = ctl.store.volatile
    const question = lost
      ? `Part of your recording could not be saved on this device and will be lost if you leave before it reaches ${host}. Leave anyway?`
      : ctl.pending
        ? `Part of your recording has not reached ${host} yet. Leave anyway? It stays on this device and sends next time you open the link.`
        : `${host} is still recording. Leave?`
    if ((ctl.recording || ctl.pending) && !confirm(question)) return
    await ctl.leave()
    onLeft()
  }

  const conn = ctl.fatal ? { text: ctl.fatal, tone: 'is-warn' }
    : connected ? { text: `Connected to ${host}`, tone: 'is-ok' }
    : { text: ctl.hostOnline ? `Connecting to ${host}…` : ctl.signalStatus === 'open' ? 'Waiting for the host' : 'Reconnecting…', tone: 'is-warn' }

  return (
    <div className="studio">
      <header className="topbar">
        <Brand />
        <span className="topbar-sep" />
        <span className="topbar-title">{ctl.hostName ? `${ctl.hostName}'s studio` : 'Studio'}</span>
        <div className="topbar-actions">
          <span className={`conn ${conn.tone}`}>{conn.text}</span>
          <span className="topbar-sep" />
          {ctl.recording && <span className="live-tag" style={{ marginRight: 6 }}>Recording {formatTime(elapsed)}</span>}
          <button className="btn" onClick={leave}><Leave size={15} />Leave</button>
        </div>
      </header>

      <div className="studio-body no-side">
        <div className="center">
          <main className="stage" style={{ ['--cols' as string]: 2, ['--tile' as string]: '720px' }}>
            <Tile stream={ctl.hostStream} name={ctl.hostName || 'Host'} role="Host" recording={!!ctl.recording} note={connected ? undefined : 'Not connected'} />
            <Tile stream={ctl.stream} name={ctl.name} role="You" muted mirror recording={!!ctl.recording} cameraOff={!camOn} />
          </main>

          <div className="dock">
            <section className="dock-panel">
              <div className="dock-head"><span className="label">Your camera and mic</span></div>
              <div className="channels">
                <div className={`channel${micOn ? '' : ' is-off'}`}>
                  <button className={`icon-btn sm${micOn ? '' : ' is-off'}`} aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'} aria-pressed={!micOn} onClick={() => { setTrackEnabled(ctl.stream, 'audio', !micOn); setMicOn(!micOn) }}>{micOn ? <Mic size={15} /> : <MicOff size={15} />}</button>
                  <div className="channel-main">
                    <div className="channel-top"><span className="channel-name">Mic</span><span className="channel-info">{micOn ? ctl.stream.getAudioTracks()[0]?.label || 'Default mic' : 'Muted'}</span></div>
                    <Meter stream={ctl.stream} />
                  </div>
                </div>
                <div className={`channel${camOn ? '' : ' is-off'}`}>
                  <button className={`icon-btn sm${camOn ? '' : ' is-off'}`} aria-label={camOn ? 'Turn camera off' : 'Turn camera on'} aria-pressed={!camOn} onClick={() => { setTrackEnabled(ctl.stream, 'video', !camOn); setCamOn(!camOn) }}>{camOn ? <Camera size={15} /> : <CameraOff size={15} />}</button>
                  <div className="channel-main">
                    <div className="channel-top"><span className="channel-name">Camera</span><span className="channel-info">{!video?.width ? 'No camera' : camOn ? `${video.width}×${video.height}` : 'Off'}</span></div>
                    <span className="channel-info">Recorded on this device at full quality</span>
                  </div>
                </div>
              </div>
            </section>
            <section className="dock-panel">
              <div className="dock-head"><span className="label">Your recording</span></div>
              <dl className="stats">
                <div><dt>On this device</dt><dd className={ctl.recording ? 'is-live' : ''}>{recorded ? formatBytes(recordedBytes) : 'Nothing yet'}</dd></div>
                <div><dt>Sent to {host}</dt><dd className={recorded && !pending ? 'is-ok' : ''}>{sent}</dd></div>
              </dl>
              <p className="dock-note">
                {ctl.persistent
                  ? `Your recording stays on this device until ${host} has it, so a dropped connection loses nothing.`
                  : `This browser can't save to disk. Keep this tab open until everything is sent.`}
              </p>
            </section>
          </div>
        </div>
      </div>

      <footer className="statusbar">
        {ctl.recording ? <span className="sb-rec">Recording {formatTime(elapsed)}</span> : <span>{recorded ? 'Take finished' : 'Waiting for the host to record'}</span>}
        {pending > 0 && !connected && <span className="sb-warn">Will finish sending when you reconnect</span>}
        <span className="sb-right">
          {ctl.rttMs >= 0 && <span>Clock synced to the host</span>}
          {debug && <button className="btn sb-action" onClick={() => ctl.simulateDrop(6000)}>Drop connection for 6 s</button>}
        </span>
      </footer>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
