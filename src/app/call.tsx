import { useEffect, useState } from 'react'
import { formatBytes, formatTime, setTrackEnabled } from '../shared/media'
import { Brand, Meter, Tile, useNow } from '../shared/ui'
import { Camera, CameraOff, Leave, Mic, MicOff } from '../shared/icons'
import type { GuestController } from './guest'

export function Call({ ctl, onLeft, debug }: { ctl: GuestController; onLeft: () => void; debug: boolean }) {
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const nowMs = useNow(!!ctl.recording)
  const elapsed = ctl.recording ? nowMs - ctl.recording.since : 0
  const tracks = Object.values(ctl.tracks)
  const recordedBytes = tracks.reduce((n, t) => n + t.recordedBytes, 0)
  const recorded = recordedBytes
  const pending = tracks.some((t) => !t.saved && t.recordedBytes > 0) ? ctl.unsent || 1 : 0
  const connected = ctl.connected
  const host = ctl.hostName || 'the host'
  const sent = !recorded ? 'Nothing yet' : !pending ? 'All sent' : `${Math.min(99, Math.floor(((recorded - ctl.unsent) / recorded) * 100))}%`
  const video = ctl.stream.getVideoTracks()[0]?.getSettings()

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (ctl.recording) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [ctl])

  const leave = async () => {
    const question = pending
      ? `Part of your recording has not reached ${host} yet. Leave anyway? It stays on this device and sends next time you join with this room code.`
      : `${host} is still recording. Leave?`
    if ((ctl.recording || pending) && !confirm(question)) return
    await ctl.leave()
    onLeft()
  }

  const conn = ctl.fatal ? { text: ctl.fatal, tone: 'is-warn' }
    : connected ? { text: `Connected to ${host}`, tone: 'is-ok' }
    : { text: ctl.status === 'joining' ? 'Joining…' : ctl.hostName ? `Reconnecting to ${host}…` : 'Looking for the host…', tone: 'is-warn' }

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
                {`Your recording stays on this device until ${host} has it, so a dropped connection loses nothing.`}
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

