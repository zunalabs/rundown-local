export type SignalEvent =
  | { type: 'welcome'; id: string; peers: string[] }
  | { type: 'peer-joined'; id: string; name?: string }
  | { type: 'peer-left'; id: string }
  | { type: 'signal'; from: string; data: SignalData }

export type SignalData =
  | { description: RTCSessionDescriptionInit }
  | { candidate: RTCIceCandidateInit }

export class SignalClient {
  private ws: WebSocket
  private queue: string[] = []

  constructor(url: string, room: string, role: 'host' | 'guest', name: string, onEvent: (e: SignalEvent) => void) {
    this.ws = new WebSocket(url.replace(/^http/, 'ws'))
    this.ws.onopen = () => {
      this.ws.send(JSON.stringify({ type: 'join', room, role, name }))
      for (const msg of this.queue.splice(0)) this.ws.send(msg)
    }
    this.ws.onmessage = (e) => onEvent(JSON.parse(e.data))
  }

  send(to: string, data: SignalData) {
    const msg = JSON.stringify({ type: 'signal', to, data })
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(msg)
    else this.queue.push(msg)
  }

  close() {
    this.ws.close()
  }
}

export async function loadIceServers(signalUrl: string): Promise<RTCIceServer[]> {
  try {
    const res = await fetch(`${signalUrl}/ice.json`)
    return await res.json()
  } catch {
    return [{ urls: 'stun:stun.l.google.com:19302' }]
  }
}
