import { useEffect, useReducer, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../shared/styles.css'
import { formatBytes, formatTime, setTrackEnabled } from '../shared/media'
import { loadIceServers, randomId } from '../shared/signal'
import { Brand, DeviceSetup, Meter, Tile, useDevicePicker, useNow, useToast } from '../shared/ui'
import { Camera, CameraOff, Film, Folder, Link, Mic, MicOff, ShieldCheck, User } from '../shared/icons'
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

  if (!api) return <div className="welcome"><p className="welcome-foot">Open this page in the Rundown Local desktop app.</p></div>
  if (ctl) return <Studio ctl={ctl} recordingsDir={config?.recordingsDir ?? ''} />

  const open = async () => {
    if (!config || !picker.stream) return
    localStorage.setItem('rl-name', name.trim())
    const ice = await loadIceServers(config.signalUrl)
    setCtl(new HostController(api, config.signalUrl, room.room, room.key, name.trim() || 'Host', picker.stream, ice, render))
  }

  return (
    <div className="welcome">
      <main className="welcome-main">
        <Brand large />
        <h1>Open your studio</h1>
        <p className="welcome-sub"><ShieldCheck size={15} />Everyone records on their own device. Takes come straight to this computer.</p>
        <DeviceSetup picker={picker} />
        <div className="welcome-form">
          <label className="field">
            <span>Your name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Shown to your guests" maxLength={60} />
          </label>
          <div className="field">
            <span>Room</span>
            <div className="room-field">
              <input value={room.room} readOnly aria-label="Room" />
              <button className="btn" style={{ height: 34 }} onClick={() => {
                const fresh = newRoom()
                localStorage.setItem('rl-host-room', JSON.stringify(fresh))
                setRoom(fresh)
              }}>New room</button>
            </div>
          </div>
        </div>
        <div className="welcome-actions">
          <button className="btn btn-primary btn-lg" disabled={!config || !picker.stream} onClick={open}>Open studio</button>
        </div>
        {config && <p className="welcome-foot">Recordings are saved to {config.recordingsDir}</p>}
      </main>
    </div>
  )
}

function Studio({ ctl, recordingsDir }: { ctl: HostController; recordingsDir: string }) {
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [layout, setLayout] = useState<'side-by-side' | 'grid'>('side-by-side')
  const [busy, setBusy] = useState(false)
  const [toast, showToast] = useToast()
  const nowMs = useNow(!!ctl.recording)
  const online = [...ctl.guests.values()].filter((g) => g.online)
  const people = [...ctl.guests.values()].filter((g) => g.online || ctl.tracksFor(g.id).length)
  const tiles = online.length + 1
  const cols = tiles === 1 ? 1 : tiles <= 4 ? 2 : 3
  const elapsed = ctl.recording ? nowMs - ctl.recording.since : 0

  useEffect(() => () => ctl.close(), [ctl])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (ctl.recording) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [ctl])
  useEffect(() => {
    if (ctl.episode?.status === 'done') showToast('Episode saved')
  }, [ctl.episode?.status])

  const copy = async () => {
    await api!.copy(ctl.inviteUrl)
    showToast('Invite link copied')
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

  const arriving = people.some((g) => ctl.tracksFor(g.id).some((t) => !t.finalized?.complete))
  const episode = ctl.episode
  const video = ctl.stream.getVideoTracks()[0]?.getSettings()

  return (
    <div className="studio">
      <header className="topbar">
        <Brand />
        <span className="topbar-sep" />
        <span className="topbar-title">{ctl.name}'s studio</span>
        <div className="topbar-actions">
          <button className="btn" onClick={copy}><Link size={15} />Copy invite</button>
          <span className="topbar-sep" />
          <button className={`btn btn-rec${ctl.recording ? ' is-on' : ' btn-live'}`} disabled={busy || !!ctl.fatal} onClick={toggleRecord} aria-pressed={!!ctl.recording}>
            {ctl.recording ? `Stop ${formatTime(elapsed)}` : 'Record'}
          </button>
        </div>
      </header>

      <div className="studio-body">
        <aside className="sidebar">
          <section className="side-section">
            <div className="side-head"><span className="label">Invite</span></div>
            <span className="invite-url" title={ctl.inviteUrl}>{ctl.inviteUrl}</span>
            <p className="side-empty">Guests open this link in any browser. No account, nothing to install.</p>
          </section>
          <section className="side-section">
            <div className="side-head"><span className="label">People</span><span className="side-meta">{online.length + 1}</span></div>
            <ul className="side-list">
              <li className="side-item"><span className="side-ico"><User size={15} /></span><span className="side-name">{ctl.name}</span><span className="side-meta">Host</span></li>
              {people.map((g) => (
                <li key={g.id} className={`side-item${g.online ? (g.state === 'connected' ? '' : ' is-warn') : ' is-off'}`}>
                  <span className="side-ico"><User size={15} /></span><span className="side-name">{g.name}</span><span className="side-meta">{stateLabel(g)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="side-section">
            <div className="side-head"><span className="label">Takes</span></div>
            {ctl.session ? (
              <ul className="side-list">
                <TakeRow name={ctl.name} tracks={ctl.tracksFor('host')} />
                {people.map((g) => <TakeRow key={g.id} name={g.name} tracks={ctl.tracksFor(g.id)} />)}
              </ul>
            ) : (
              <p className="side-empty">Press Record. Each person's take shows up here as it arrives on this computer.</p>
            )}
          </section>
        </aside>

        <div className="center">
          <main className="stage" style={{ ['--cols' as string]: cols, ['--tile' as string]: cols === 1 ? '960px' : '720px' }}>
            <Tile stream={ctl.stream} name={ctl.name} role="Host" muted mirror recording={!!ctl.recording} cameraOff={!camOn} />
            {online.map((g) => (
              <Tile key={g.id} stream={g.stream} name={g.name} role="Guest" recording={!!ctl.recording} note={g.state === 'connected' ? undefined : stateLabel(g)} />
            ))}
            {!online.length && (
              <div className="stage-empty">
                <strong>Waiting for guests</strong>
                <span>Send the invite link. Guests appear here when they join.</span>
                <button className="add-item" onClick={copy}>
                  <span className="add-ico"><Link size={15} /></span>
                  <span className="add-text"><strong>Copy invite link</strong><span>Paste it in a message or calendar invite</span></span>
                </button>
              </div>
            )}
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
                    <span className="channel-info">Recorded on this computer at full quality</span>
                  </div>
                </div>
              </div>
            </section>
            <section className="dock-panel">
              <div className="dock-head">
                <span className="label">Episode</span>
                <div className="mode-switch" role="radiogroup" aria-label="Layout">
                  <button role="radio" aria-checked={layout === 'side-by-side'} onClick={() => setLayout('side-by-side')}>Side by side</button>
                  <button role="radio" aria-checked={layout === 'grid'} onClick={() => setLayout('grid')}>Grid</button>
                </div>
              </div>
              {!ctl.session ? (
                <p className="dock-empty">Record a take, then turn everyone's recordings into one aligned video here.</p>
              ) : ctl.recording ? (
                <p className="dock-empty">Stop recording to create the episode.</p>
              ) : (
                <>
                  <div className="dock-row">
                    <button className="btn btn-primary" disabled={episode?.status === 'running'} onClick={() => ctl.createEpisode(layout)}>
                      <Film size={15} />{episode?.status === 'running' ? `Creating episode… ${Math.round(episode.progress * 100)}%` : 'Create episode'}
                    </button>
                    <button className="icon-btn" onClick={() => api!.reveal(ctl.session!, episode?.status === 'done' ? episode.file : undefined)} aria-label="Show in folder" title="Show in folder"><Folder size={16} /></button>
                  </div>
                  {episode?.status === 'done' ? <p className="dock-note is-ok">Saved {episode.file}</p>
                    : episode?.status === 'error' ? <p className="dock-note is-bad">{episode.error}</p>
                    : arriving ? <p className="dock-note">Some takes are still arriving. Creating it now uses what has arrived so far.</p>
                    : <p className="dock-note">Every take is here. The separate recordings stay in the session folder.</p>}
                </>
              )}
            </section>
          </div>
        </div>
      </div>

      <footer className="statusbar">
        {ctl.fatal ? <span className="sb-warn">{ctl.fatal}</span>
          : ctl.signalStatus === 'open' ? <span>Online</span>
          : <span className="sb-warn">{ctl.signalStatus === 'closed' ? 'Offline' : 'Connecting…'}</span>}
        {ctl.recording && <span className="sb-rec">Recording {formatTime(elapsed)}</span>}
        <span>{online.length === 1 ? '1 guest' : `${online.length} guests`}</span>
        <span className="sb-right">
          {ctl.session && <span>Take {ctl.session}</span>}
          <span title={recordingsDir}>Saving to {recordingsDir}</span>
          <button className="btn sb-action" onClick={() => api!.reveal()}>Open folder</button>
        </span>
      </footer>
      {toast}
    </div>
  )
}

function stateLabel(g: Guest) {
  if (!g.online) return 'Left'
  if (g.state === 'connected') return 'Connected'
  if (g.state === 'failed' || g.state === 'disconnected') return 'Reconnecting…'
  return 'Connecting…'
}

function TakeRow({ name, tracks }: { name: string; tracks: Track[] }) {
  const recorded = tracks.reduce((n, t) => n + t.recorded, 0)
  const received = tracks.reduce((n, t) => n + t.received.size, 0)
  const bytes = tracks.reduce((n, t) => n + Math.max(t.recordedBytes, t.receivedBytes), 0)
  const live = tracks.some((t) => !t.ended)
  const saved = tracks.length > 0 && tracks.every((t) => t.finalized?.complete)
  const state = !tracks.length ? 'none' : live ? 'recording' : saved ? 'saved' : 'arriving'
  const meta = state === 'none' ? 'No take'
    : state === 'recording' ? `Recording · ${formatBytes(bytes)}`
    : state === 'saved' ? `Saved · ${formatBytes(bytes)}`
    : `Arriving · ${recorded ? Math.floor((received / recorded) * 100) : 0}%`
  return (
    <li className={`side-item take-row${state === 'recording' ? ' is-live' : state === 'saved' ? ' is-done' : ''}`} data-state={state}>
      <span className="side-ico"><Film size={15} /></span><span className="side-name">{name}</span><span className="side-meta">{meta}</span>
    </li>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
