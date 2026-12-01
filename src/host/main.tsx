import { StrictMode, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../shared/styles.css'
import { formatBytes, formatTime, setTrackEnabled } from '../shared/media'
import { loadIceServers, randomId } from '../shared/signal'
import { Badge, Brand, DeviceFields, Icons, Tile, useDevicePicker, useNow } from '../shared/ui'
import { HostController, type Guest, type Track } from './controller'

const api = window.rundownLocal

function newRoom() {
  return { room: `studio-${randomId(5)}`, key: randomId(24) }
}

function savedRoom() {
  try {
    const saved = JSON.parse(localStorage.getItem('rl-host-room') || 'null')
    if (saved?.room && saved?.key) return saved as { room: string; key: string }
  } catch {}
  const fresh = newRoom()
  localStorage.setItem('rl-host-room', JSON.stringify(fresh))
  return fresh
}

function App() {
  const picker = useDevicePicker()
  const [config, setConfig] = useState<{ signalUrl: string; recordingsDir: string } | null>(null)
  const [room, setRoom] = useState(savedRoom)
  const [name, setName] = useState(() => localStorage.getItem('rl-name') || '')
  const [ctl, setCtl] = useState<HostController | null>(null)
  const [, render] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    void api?.config().then(setConfig)
  }, [])

  if (!api) return <div className="center"><p className="hint">Open this page in the Rundown Local desktop app.</p></div>

  const open = async () => {
    if (!config || !picker.stream) return
    localStorage.setItem('rl-name', name.trim())
    const ice = await loadIceServers(config.signalUrl)
    setCtl(new HostController(api, config.signalUrl, room.room, room.key, name.trim() || 'Host', picker.stream, ice, render))
  }

  if (ctl) return <Studio ctl={ctl} recordingsDir={config?.recordingsDir ?? ''} />

  return (
    <div className="center">
      <div className="card">
        <div className="card-head">
          <Brand />
          <h1>Open your studio</h1>
          <p>Guests join from a browser link. Everyone records locally at full quality, and their takes come straight to this computer.</p>
        </div>
        <div className="green-room">
          <Tile stream={picker.stream} label={name || 'You'} muted mirror />
          <div className="form">
            <label className="field">
              <span className="label">Your name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Host" maxLength={60} />
            </label>
            <DeviceFields picker={picker} />
            <div className="field">
              <span className="label">Room</span>
              <div className="invite">
                <code title={room.room}>{room.room}</code>
                <button className="btn" onClick={() => {
                  const fresh = newRoom()
                  localStorage.setItem('rl-host-room', JSON.stringify(fresh))
                  setRoom(fresh)
                }}>New room</button>
              </div>
            </div>
            {picker.error && <p className="error">{picker.error}</p>}
            <button className="btn btn-primary btn-lg" disabled={!config || !picker.stream} onClick={open}>Open studio</button>
            {config && <p className="hint">Recordings are saved to <span className="mono">{config.recordingsDir}</span></p>}
          </div>
        </div>
      </div>
    </div>
  )
}

function Studio({ ctl, recordingsDir }: { ctl: HostController; recordingsDir: string }) {
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [copied, setCopied] = useState(false)
  const [layout, setLayout] = useState<'grid' | 'side-by-side'>('side-by-side')
  const [busy, setBusy] = useState(false)
  const nowMs = useNow(!!ctl.recording)
  const guests = [...ctl.guests.values()].filter((g) => g.online)
  const allGuests = [...ctl.guests.values()].filter((g) => g.online || ctl.tracksFor(g.id).length)
  const tiles = guests.length + 1
  const cols = tiles === 1 ? 1 : tiles <= 4 ? 2 : 3
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => ctl.close(), [ctl])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (ctl.recording) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [ctl])

  const copy = async () => {
    await api!.copy(ctl.inviteUrl)
    setCopied(true)
    clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => setCopied(false), 1600)
  }

  const toggleRecord = async () => {
    setBusy(true)
    try {
      if (ctl.recording) await ctl.stopRecording()
      else await ctl.startRecording()
    } finally {
      setBusy(false)
    }
  }

  const pendingTransfers = useMemo(() => allGuests.some((g) => ctl.tracksFor(g.id).some((t) => !t.finalized?.complete)), [allGuests, ctl])
  const elapsed = ctl.recording ? nowMs - ctl.recording.since : 0

  return (
    <div className="app">
      <header className="topbar">
        <Brand />
        <span className="divider" />
        <span className="room-name">{ctl.room}</span>
        {ctl.recording ? <Badge tone="live" dot>REC <span className="mono">{formatTime(elapsed)}</span></Badge> : null}
        <SignalBadge status={ctl.signalStatus} />
        <span className="spacer" />
        <div className="invite">
          <code title={ctl.inviteUrl}>{ctl.inviteUrl}</code>
          <button className="btn" onClick={copy} aria-label="Copy invite link">{Icons.copy}{copied ? 'Copied' : 'Copy invite'}</button>
        </div>
      </header>

      <main className="stage" style={{ ['--cols' as string]: cols }}>
        <Tile stream={ctl.stream} label={ctl.name} sub="Host" muted mirror recording={!!ctl.recording} />
        {guests.map((g) => (
          <Tile key={g.id} stream={g.stream} label={g.name} sub={g.state === 'connected' ? undefined : stateLabel(g)} recording={!!ctl.recording} />
        ))}
        {!guests.length && (
          <p className="hint empty-stage">Copy the invite link and send it to your guests. They join from any browser.</p>
        )}
      </main>

      <aside className="rail">
        <div className="rail-head"><span className="label">Takes</span>{ctl.session && <span className="hint mono">{ctl.session}</span>}</div>
        {ctl.fatal && <p className="error">{ctl.fatal}</p>}
        <TakeCard title={ctl.name} sub="Host" tracks={ctl.session ? ctl.tracksFor('host') : []} local />
        {allGuests.map((g) => <TakeCard key={g.id} title={g.name} sub={g.online ? stateLabel(g) : 'Left the room'} tracks={ctl.session ? ctl.tracksFor(g.id) : []} />)}
        {!ctl.session && <p className="hint">Press Record to start a take. Each person's recording appears here as it arrives.</p>}

        {ctl.session && !ctl.recording && (
          <div className="episode">
            <div className="rail-head">
              <span className="label">Episode</span>
              <div className="segmented" role="group" aria-label="Layout">
                <button aria-pressed={layout === 'side-by-side'} onClick={() => setLayout('side-by-side')}>Side by side</button>
                <button aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}>Grid</button>
              </div>
            </div>
            {ctl.episode?.status === 'running' && <div className="bar"><i style={{ width: `${Math.round(ctl.episode.progress * 100)}%` }} /></div>}
            {ctl.episode?.status === 'error' && <p className="error">{ctl.episode.error}</p>}
            {ctl.episode?.status === 'done' && (
              <div className="take-row"><span>Saved <b className="mono">{ctl.episode.file}</b></span></div>
            )}
            {pendingTransfers && ctl.episode?.status !== 'running' && <p className="hint">Some takes are still arriving. Creating the episode now uses what has arrived so far.</p>}
            <div className="invite">
              <button className="btn btn-primary" style={{ flex: 1 }} disabled={ctl.episode?.status === 'running'} onClick={() => ctl.createEpisode(layout)}>
                {ctl.episode?.status === 'running' ? `Creating episode ${Math.round(ctl.episode.progress * 100)}%` : 'Create episode'}
              </button>
              <button className="btn" onClick={() => api!.reveal(ctl.session!, ctl.episode?.status === 'done' ? ctl.episode.file : undefined)} aria-label="Show in folder" title={recordingsDir}>{Icons.folder}</button>
            </div>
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
          <button className={`rec-button${ctl.recording ? ' on' : ''}`} disabled={busy || !!ctl.fatal} onClick={toggleRecord}>
            <i />{ctl.recording ? 'Stop' : 'Record'}
          </button>
          <span className="timer" />
        </div>
        <div className="controls-right">
          <span className="hint">{guests.length} {guests.length === 1 ? 'guest' : 'guests'}</span>
          <button className="btn" onClick={() => api!.reveal()}>{Icons.folder}Recordings</button>
        </div>
      </footer>
    </div>
  )
}

function stateLabel(g: Guest) {
  if (!g.online) return 'Offline'
  if (g.state === 'connected') return 'Connected'
  if (g.state === 'failed' || g.state === 'disconnected') return 'Reconnecting'
  return 'Connecting'
}

function SignalBadge({ status }: { status: string }) {
  if (status === 'open') return null
  return <Badge tone="warn">{status === 'closed' ? 'Signaling closed' : 'Connecting to signaling'}</Badge>
}

function TakeCard({ title, sub, tracks, local = false }: { title: string; sub: string; tracks: Track[]; local?: boolean }) {
  const recorded = tracks.reduce((n, t) => n + t.recorded, 0)
  const received = tracks.reduce((n, t) => n + t.received.size, 0)
  const recordedBytes = tracks.reduce((n, t) => n + t.recordedBytes, 0)
  const receivedBytes = tracks.reduce((n, t) => n + t.receivedBytes, 0)
  const live = tracks.some((t) => !t.ended)
  const done = tracks.length > 0 && tracks.every((t) => t.finalized?.complete)
  const ratio = recorded ? Math.min(1, received / recorded) : 0
  return (
    <div className="take">
      <div className="take-top">
        <span className="take-name">{title}</span>
        {live ? <Badge tone="live" dot>Recording</Badge> : done ? <Badge tone="ok">Complete</Badge> : tracks.length ? <Badge>Transferring</Badge> : <Badge>{sub}</Badge>}
      </div>
      {tracks.length > 0 ? (
        <>
          <div className="take-row"><span>{local ? 'Recorded on this computer' : 'Recorded locally'}</span><b className="mono">{formatBytes(recordedBytes)}</b></div>
          {!local && <div className="take-row"><span>Received</span><b className="mono">{received}/{recorded} chunks, {formatBytes(receivedBytes)}</b></div>}
          <div className={`bar${done ? ' done' : ''}`}><i style={{ width: `${(local ? (done || live ? 1 : 0) : ratio) * 100}%` }} /></div>
          {tracks.length > 1 && <div className="take-row"><span>Segments</span><b className="mono">{tracks.length}</b></div>}
          {!local && tracks[0]?.meta.rttMs > 0 && <div className="take-row"><span>Clock offset</span><b className="mono">{tracks[0].meta.offsetMs.toFixed(1)} ms</b></div>}
        </>
      ) : (
        <div className="take-row"><span>{sub}</span></div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
