import { useEffect, useRef } from 'react'

export function Tile({ stream, label, sub, muted = false, mirror = false }: {
  stream: MediaStream | null
  label: string
  sub?: string
  muted?: boolean
  mirror?: boolean
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream
  }, [stream])
  return (
    <div className="tile">
      {stream ? <video ref={ref} autoPlay playsInline muted={muted} className={mirror ? 'mirror' : ''} /> : <div className="tile-empty">{label.slice(0, 1).toUpperCase()}</div>}
      <div className="tile-label">
        <span>{label}</span>
        {sub && <span className="tile-sub">{sub}</span>}
      </div>
    </div>
  )
}
