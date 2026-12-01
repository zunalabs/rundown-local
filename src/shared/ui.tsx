import { useEffect, useRef, useState, type ReactNode } from 'react'
import wordmark from '../assets/rundown-wordmark-white.svg'
import { getMedia, listDevices, stopStream, type Devices } from './media'

export function Brand() {
  return (
    <div className="brand-row">
      <img className="wordmark" src={wordmark} alt="Rundown" />
      <span className="product">Local</span>
    </div>
  )
}

export function Tile({ stream, label, sub, muted = false, mirror = false, flag, recording = false }: {
  stream: MediaStream | null
  label: string
  sub?: string
  muted?: boolean
  mirror?: boolean
  flag?: ReactNode
  recording?: boolean
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const hasVideo = !!stream?.getVideoTracks().some((t) => t.readyState === 'live')
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream
  }, [stream, hasVideo])
  return (
    <div className={`tile${recording ? ' recording' : ''}`}>
      {stream && <video ref={ref} autoPlay playsInline muted={muted} className={mirror ? 'mirror' : ''} style={hasVideo ? undefined : { opacity: 0 }} />}
      {!hasVideo && (
        <div className="tile-empty">
          <div className="avatar">{label.trim().slice(0, 1).toUpperCase() || '?'}</div>
        </div>
      )}
      {flag && <div className="tile-flag">{flag}</div>}
      <div className="tile-label">
        <span>{label}</span>
        {sub && <span className="tile-sub">{sub}</span>}
      </div>
    </div>
  )
}

// Input level from 0 to 1 for a live audio track, sampled every animation frame.
export function useLevel(stream: MediaStream | null) {
  const [level, setLevel] = useState(0)
  useEffect(() => {
    const track = stream?.getAudioTracks()[0]
    if (!track) return setLevel(0)
    const ctx = new AudioContext()
    const source = ctx.createMediaStreamSource(new MediaStream([track]))
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
    const buf = new Float32Array(analyser.fftSize)
    let raf = 0
    const tick = () => {
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (const v of buf) sum += v * v
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-8)
      setLevel(Math.min(1, Math.max(0, (db + 60) / 60)))
      raf = requestAnimationFrame(tick)
    }
    // Browsers start an AudioContext suspended until the first user gesture.
    const resume = () => void ctx.resume().catch(() => {})
    resume()
    addEventListener('pointerdown', resume)
    addEventListener('keydown', resume)
    tick()
    return () => {
      removeEventListener('pointerdown', resume)
      removeEventListener('keydown', resume)
      cancelAnimationFrame(raf)
      void ctx.close()
    }
  }, [stream])
  return level
}

export function Meter({ stream }: { stream: MediaStream | null }) {
  const level = useLevel(stream)
  return <div className="meter" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}><i style={{ width: `${level * 100}%` }} /></div>
}

// Camera and mic selection with a live preview stream. The stream it returns is
// the one used for the call and the local recording.
export function useDevicePicker() {
  const [devices, setDevices] = useState<Devices>({ cameras: [], mics: [] })
  const [cameraId, setCameraId] = useState(() => localStorage.getItem('rl-camera') || '')
  const [micId, setMicId] = useState(() => localStorage.getItem('rl-mic') || '')
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    let current: MediaStream | null = null
    ;(async () => {
      try {
        // Selected devices first, then any camera, then audio only (no camera).
        const attempts = [
          () => getMedia(cameraId || undefined, micId || undefined),
          () => getMedia(undefined, micId || undefined),
          () => getMedia(undefined, micId || undefined, false),
          () => getMedia(),
          () => getMedia(undefined, undefined, false)
        ]
        let lastErr: unknown
        for (const attempt of attempts) {
          try {
            current = await attempt()
            break
          } catch (err) {
            lastErr = err
            if ((err as Error)?.name === 'NotAllowedError') break
          }
        }
        if (!current) throw lastErr
        if (cancelled) return stopStream(current)
        setStream(current)
        setError('')
        setDevices(await listDevices())
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? `${err.name}: ${err.message}` : String(err))
      }
    })()
    return () => {
      cancelled = true
      stopStream(current)
    }
  }, [cameraId, micId])

  const selectedCamera = stream?.getVideoTracks()[0]?.getSettings().deviceId || cameraId
  const selectedMic = stream?.getAudioTracks()[0]?.getSettings().deviceId || micId
  return {
    devices,
    stream,
    error,
    cameraId: selectedCamera,
    micId: selectedMic,
    setCameraId: (id: string) => { localStorage.setItem('rl-camera', id); setCameraId(id) },
    setMicId: (id: string) => { localStorage.setItem('rl-mic', id); setMicId(id) },
    // Hands the stream over to the caller so unmounting the picker keeps it alive.
    take: () => stream
  }
}

export function DeviceFields({ picker }: { picker: ReturnType<typeof useDevicePicker> }) {
  return (
    <>
      <label className="field">
        <span className="label">Camera</span>
        <select value={picker.cameraId} onChange={(e) => picker.setCameraId(e.target.value)} disabled={!picker.devices.cameras.length}>
          {!picker.devices.cameras.length && <option value="">No camera found</option>}
          {picker.devices.cameras.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="label">Microphone</span>
        <select value={picker.micId} onChange={(e) => picker.setMicId(e.target.value)} disabled={!picker.devices.mics.length}>
          {!picker.devices.mics.length && <option value="">No microphone found</option>}
          {picker.devices.mics.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
        </select>
      </label>
      <div className="field">
        <span className="label">Input level</span>
        <Meter stream={picker.stream} />
      </div>
    </>
  )
}

const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
export const Icons = {
  mic: icon(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>),
  micOff: icon(<><path d="M15 9.3V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.9 2.3M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18" /></>),
  cam: icon(<><rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>),
  camOff: icon(<><path d="M16 16v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1M10 5h4a2 2 0 0 1 2 2v3l5-3v10M3 3l18 18" /></>),
  copy: icon(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></>),
  folder: icon(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />),
  leave: icon(<><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11" /></>)
}

export function Badge({ tone, children, dot = false }: { tone?: 'live' | 'ok' | 'warn'; children: ReactNode; dot?: boolean }) {
  return <span className={`badge${tone ? ` ${tone}` : ''}`}>{dot && <span className="dot" />}{children}</span>
}

export function useNow(active: boolean, ms = 250) {
  const [t, setT] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setT(Date.now()), ms)
    return () => clearInterval(id)
  }, [active, ms])
  return t
}
