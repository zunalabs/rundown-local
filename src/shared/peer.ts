import type { SignalClient, SignalData } from './signal'

export type PeerHandlers = {
  onTrack: (stream: MediaStream) => void
  onChannel: (channel: RTCDataChannel) => void
  onState: (state: RTCPeerConnectionState) => void
}

// One RTCPeerConnection per host↔guest pair. The host is always the offerer and
// creates the reliable "takes" channel used for control messages and chunks.
export class Peer {
  readonly pc: RTCPeerConnection
  private pendingCandidates: RTCIceCandidateInit[] = []

  constructor(
    readonly remoteId: string,
    private signal: SignalClient,
    iceServers: RTCIceServer[],
    localStream: MediaStream,
    handlers: PeerHandlers
  ) {
    this.pc = new RTCPeerConnection({ iceServers })
    for (const track of localStream.getTracks()) this.pc.addTrack(track, localStream)
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate) signal.send(remoteId, { candidate: candidate.toJSON() })
    }
    this.pc.ontrack = ({ streams }) => streams[0] && handlers.onTrack(streams[0])
    this.pc.ondatachannel = ({ channel }) => handlers.onChannel(channel)
    this.pc.onconnectionstatechange = () => handlers.onState(this.pc.connectionState)
  }

  async offer(): Promise<RTCDataChannel> {
    const channel = this.pc.createDataChannel('takes', { ordered: true })
    channel.binaryType = 'arraybuffer'
    await this.pc.setLocalDescription(await this.pc.createOffer())
    this.signal.send(this.remoteId, { description: this.pc.localDescription!.toJSON() })
    return channel
  }

  async handle(data: SignalData) {
    if ('description' in data) {
      await this.pc.setRemoteDescription(data.description)
      for (const c of this.pendingCandidates.splice(0)) await this.pc.addIceCandidate(c)
      if (data.description.type === 'offer') {
        await this.pc.setLocalDescription(await this.pc.createAnswer())
        this.signal.send(this.remoteId, { description: this.pc.localDescription!.toJSON() })
      }
    } else if (this.pc.remoteDescription) {
      await this.pc.addIceCandidate(data.candidate)
    } else {
      this.pendingCandidates.push(data.candidate)
    }
  }

  close() {
    this.pc.close()
  }
}
