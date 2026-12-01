import { useEffect, useRef, useState, type ReactNode } from 'react'
import wordmark from '../assets/rundown-wordmark-white.svg'
import { Camera, Chevron, Mic } from './icons'
import { getMedia, listDevices, stopStream, type Devices } from './media'

export function Brand({ large = false }: { large?: boolean }) {
  return (
    <span className={`brand${large ? ' is-large' : ''}`}>
      <img src={wordmark} alt="Rundown" />
      <span>Local</span>
    </span>
  )
}

// A participant on the stage: their video with a Rundown name plate.
export function Tile({ stream, name, role, muted = false, mirror = false, recording = false, cameraOff = false, note }: {
  stream: MediaStream | null
  name: string
  role: string
  muted?: boolean
  mirror?: boolean
  recording?: boolean
  cameraOff?: boolean
  note?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const hasVideo = !cameraOff && !!stream?.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream
  }, [stream, hasVideo])
  return (
    <div className="tile">
      {stream && <video ref={ref} autoPlay playsInline muted={muted} className={mirror ? 'mirror' : ''} style={hasVideo ? undefined : { opacity: 0 }} />}
      {!hasVideo && <div className="tile-off"><span>{name.trim().slice(0, 1).toUpperCase() || '?'}</span></div>}
      {recording && <span className="tile-rec">Rec</span>}
      {note && <span className="tile-note">{note}</span>}
      <div className="plate">
        <span className="plate-name">{name}</span>
        <span className="plate-handle">{role}</span>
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
      setLevel(track.enabled ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0)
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

// Mixer-style meter: a thin bar that turns red near clipping.
export function Meter({ stream }: { stream: MediaStream | null }) {
  const level = useLevel(stream)
  return (
    <span className="meter" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
      <span className={level > 0.9 ? 'hot' : ''} style={{ transform: `scaleX(${level})` }} />
    </span>
  )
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
        if (!cancelled) setError(err instanceof Error ? err.name : String(err))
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
    setMicId: (id: string) => { localStorage.setItem('rl-mic', id); setMicId(id) }
  }
}

type Picker = ReturnType<typeof useDevicePicker>

export function Select({ label, value, onChange, options, disabled }: {
  label: string
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  disabled?: boolean
}) {
  return (
    <span className="select">
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <Chevron size={14} />
    </span>
  )
}

const BLOCKED = 'Allow camera and microphone access in your browser, then reload.'

// Green room: a camera card with a live preview and a mic card with a level
// meter, each with its device picker (the Rundown Studio setup step).
export function DeviceSetup({ picker }: { picker: Picker }) {
  const hasCamera = !!picker.stream?.getVideoTracks().length
  const hasMic = !!picker.stream?.getAudioTracks().length
  const cameras = picker.devices.cameras.map((d, i) => ({ value: d.deviceId, label: d.label || `Camera ${i + 1}` }))
  const mics = picker.devices.mics.map((d, i) => ({ value: d.deviceId, label: d.label || `Microphone ${i + 1}` }))
  return (
    <div className="setup-grid">
      <section className="setup-card">
        <div className="setup-stage">
          {hasCamera ? <Preview stream={picker.stream} /> : <Empty icon={<Camera size={22} />} text={picker.error ? BLOCKED : picker.stream ? 'No camera found. You can still record audio.' : 'Starting camera…'} />}
        </div>
        <div className="setup-foot">
          <div className="setup-label"><strong>Camera</strong><span className={hasCamera ? 'ok' : ''}>{hasCamera ? 'Ready' : 'Not available'}</span></div>
          <Select label="Camera" value={picker.cameraId} onChange={picker.setCameraId} disabled={!cameras.length} options={cameras.length ? cameras : [{ value: '', label: 'No camera' }]} />
        </div>
      </section>
      <section className="setup-card">
        <div className="setup-stage">
          {hasMic ? <MicCheck stream={picker.stream} /> : <Empty icon={<Mic size={22} />} text={picker.error ? BLOCKED : 'Starting microphone…'} />}
        </div>
        <div className="setup-foot">
          <div className="setup-label"><strong>Microphone</strong><span className={hasMic ? 'ok' : ''}>{hasMic ? 'Ready' : 'Not available'}</span></div>
          <Select label="Microphone" value={picker.micId} onChange={picker.setMicId} disabled={!mics.length} options={mics.length ? mics : [{ value: '', label: 'No microphone' }]} />
        </div>
      </section>
    </div>
  )
}

function Preview({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream
  }, [stream])
  return <video ref={ref} className="setup-video" autoPlay muted playsInline />
}

function MicCheck({ stream }: { stream: MediaStream | null }) {
  const level = useLevel(stream)
  const bars = 24
  const lit = Math.round(level * bars)
  return (
    <div className="mic-stage">
      <span className="mic-orb" style={{ transform: `scale(${1 + level * 0.35})` }}><Mic size={26} /></span>
      <span className="mic-bars" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
        {Array.from({ length: bars }, (_, i) => <i key={i} className={i < lit ? (i > bars * 0.85 ? 'on hot' : 'on') : ''} />)}
      </span>
      <span className="mic-hint">{level > 0.05 ? 'Sounds good' : 'Say something to test'}</span>
    </div>
  )
}

function Empty({ icon, text }: { icon: ReactNode; text: string }) {
  return <div className="setup-empty"><span className="setup-ico">{icon}</span><span>{text}</span></div>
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

// One short message at the bottom of the window, like the studio's toasts.
export function useToast() {
  const [text, setText] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const show = (t: string) => {
    setText(t)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setText(''), 2200)
  }
  const node = <div className="toasts" role="status" aria-live="polite">{text && <div className="toast" key={text}>{text}</div>}</div>
  return [node, show] as const
}
