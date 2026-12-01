import { randomId, type SignalClient, type SignalData } from './signal'

export type PeerHandlers = {
  onTrack: (stream: MediaStream) => void
  onChannel?: (channel: RTCDataChannel) => void
  onState: (state: RTCPeerConnectionState) => void
}

export type PeerChannels = { control: RTCDataChannel; takes: RTCDataChannel }

// One RTCPeerConnection per pair of room members. The offerer picks a fresh id
// for every connection attempt, so late signals from a replaced connection are
// ignored instead of corrupting the new one.
export class Peer {
  readonly pc: RTCPeerConnection
  readonly id: string
  private pendingCandidates: RTCIceCandidateInit[] = []
  private closed = false

  constructor(
    readonly remoteId: string,
    private signal: SignalClient,
    iceServers: RTCIceServer[],
    localStream: MediaStream | null,
    handlers: PeerHandlers,
    id = randomId(8)
  ) {
    this.id = id
    this.pc = new RTCPeerConnection({ iceServers })
    for (const track of localStream?.getTracks() ?? []) this.pc.addTrack(track, localStream!)
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate) signal.send(remoteId, { pc: this.id, candidate: candidate.toJSON() })
    }
    this.pc.ontrack = ({ streams, track }) => handlers.onTrack(streams[0] ?? new MediaStream([track]))
    this.pc.ondatachannel = ({ channel }) => {
      channel.binaryType = 'arraybuffer'
      handlers.onChannel?.(channel)
    }
    this.pc.onconnectionstatechange = () => !this.closed && handlers.onState(this.pc.connectionState)
  }

  // The host opens two channels: "control" for small JSON messages (clock
  // pings, acks, status) and "takes" for chunk bytes, so acks never queue
  // behind megabytes of video.
  async offer(withChannels: boolean): Promise<PeerChannels | null> {
    let channels: PeerChannels | null = null
    if (withChannels) {
      const control = this.pc.createDataChannel('control', { ordered: true })
      const takes = this.pc.createDataChannel('takes', { ordered: true })
      control.binaryType = takes.binaryType = 'arraybuffer'
      channels = { control, takes }
    }
    await this.pc.setLocalDescription(await this.pc.createOffer())
    this.signal.send(this.remoteId, { pc: this.id, description: this.pc.localDescription!.toJSON() })
    return channels
  }

  async handle(data: SignalData) {
    if (data.pc !== this.id || this.closed) return
    if ('description' in data) {
      await this.pc.setRemoteDescription(data.description)
      for (const c of this.pendingCandidates.splice(0)) await this.pc.addIceCandidate(c).catch(() => {})
      if (data.description.type === 'offer') {
        await this.pc.setLocalDescription(await this.pc.createAnswer())
        this.signal.send(this.remoteId, { pc: this.id, description: this.pc.localDescription!.toJSON() })
      }
    } else if (this.pc.remoteDescription) {
      await this.pc.addIceCandidate(data.candidate).catch(() => {})
    } else {
      this.pendingCandidates.push(data.candidate)
    }
  }

  close() {
    this.closed = true
    this.pc.close()
  }
}
