export type Role = 'host' | 'guest'
export type RoomPeer = { id: string; name: string; role: Role }

export type SignalData = { pc: string } & ({ description: RTCSessionDescriptionInit } | { candidate: RTCIceCandidateInit })

export type SignalEvent =
  | { type: 'welcome'; id: string; peers: RoomPeer[]; iceServers?: RTCIceServer[] }
  | ({ type: 'peer-joined' } & RoomPeer)
  | { type: 'peer-left'; id: string }
  | { type: 'signal'; from: string; data: SignalData }
  | { type: 'error'; reason: 'bad-join' | 'host-key' | 'room-full' | 'replaced' }

export type SignalStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

const FATAL = new Set(['bad-join', 'host-key', 'room-full', 'replaced'])

// WebSocket link to the signaling server. Reconnects with backoff, so a guest
// whose network blips rejoins the room under the same id.
export class SignalClient {
  private ws: WebSocket | null = null
  private attempt = 0
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private opts: {
      url: string
      room: string
      role: Role
      name: string
      key: string
      onEvent: (e: SignalEvent) => void
      onStatus?: (s: SignalStatus) => void
    }
  ) {
    this.connect()
  }

  private connect() {
    this.opts.onStatus?.(this.attempt ? 'reconnecting' : 'connecting')
    const ws = new WebSocket(this.opts.url.replace(/^http/, 'ws').replace(/\/$/, ''))
    this.ws = ws
    ws.onopen = () => {
      this.attempt = 0
      const { room, role, name, key } = this.opts
      ws.send(JSON.stringify({ type: 'join', room, role, name, key }))
    }
    ws.onmessage = (e) => {
      let event: SignalEvent
      try { event = JSON.parse(e.data) } catch { return }
      if (event.type === 'welcome') this.opts.onStatus?.('open')
      if (event.type === 'error' && FATAL.has(event.reason)) this.stopped = true
      this.opts.onEvent(event)
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      if (this.stopped) return this.opts.onStatus?.('closed')
      this.opts.onStatus?.('reconnecting')
      const delay = Math.min(5000, 500 * 2 ** this.attempt++)
      this.timer = setTimeout(() => this.connect(), delay)
    }
  }

  send(to: string, data: SignalData) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'signal', to, data }))
  }

  close() {
    this.stopped = true
    clearTimeout(this.timer)
    this.ws?.close()
    this.ws = null
  }
}

export async function loadIceServers(signalUrl: string): Promise<RTCIceServer[]> {
  try {
    const res = await fetch(`${signalUrl.replace(/\/$/, '')}/ice.json`)
    if (!res.ok) throw new Error(String(res.status))
    return await res.json()
  } catch {
    return [{ urls: 'stun:stun.l.google.com:19302' }]
  }
}

export function randomId(bytes = 16) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('')
}
