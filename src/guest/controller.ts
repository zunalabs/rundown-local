import { ChunkStore } from '../shared/chunk-store'
import { estimateOffset, now, type ClockSample } from '../shared/clock'
import { Peer } from '../shared/peer'
import { chunkKey, parseChunkKey, sendJson, type GuestMessage, type HostMessage, type TrackMeta } from '../shared/protocol'
import { LocalRecorder } from '../shared/recorder'
import { randomId, SignalClient, type SignalEvent, type SignalStatus } from '../shared/signal'
import { ChunkSender } from '../shared/transfer'

export type LocalTrack = TrackMeta & { recorded: number; recordedBytes: number; acked: number; lastAt?: number }

// Guest identity is a random key kept per room, so a reload or a network drop
// rejoins as the same participant and the host can match the resent chunks.
function roomKey(room: string) {
  const k = `rl-key-${room}`
  let key = localStorage.getItem(k)
  if (!key) {
    key = randomId(16)
    localStorage.setItem(k, key)
  }
  return key
}

export class GuestController {
  signalStatus: SignalStatus = 'connecting'
  fatal = ''
  id = ''
  hostOnline = false
  hostName = 'Host'
  hostStream: MediaStream | null = null
  peerState: RTCPeerConnectionState | 'waiting' = 'waiting'
  recording: { session: string; since: number } | null = null
  readonly tracks: Record<string, LocalTrack>
  readonly store: ChunkStore
  readonly sender: ChunkSender
  persistent = false
  offsetMs = 0
  rttMs = -1
  private signal!: SignalClient
  private peer: Peer | null = null
  private control: RTCDataChannel | null = null
  private recorder: LocalRecorder | null = null
  // The take the host currently wants recorded; a Stop that lands while the
  // previous take is still finishing clears it.
  private take: string | null = null
  private pongs = new Map<number, (s: ClockSample) => void>()
  private dropTimer: ReturnType<typeof setTimeout> | undefined
  private key: string
  private trackKey: string

  constructor(
    readonly signalUrl: string,
    readonly room: string,
    readonly name: string,
    readonly stream: MediaStream,
    private iceServers: RTCIceServer[],
    private onChange: () => void
  ) {
    this.key = roomKey(room)
    this.trackKey = `rl-tracks-${room}`
    this.tracks = this.loadTracks()
    this.store = new ChunkStore(room)
    this.sender = new ChunkSender((ref) => this.store.get(chunkKey(ref)), () => this.onChange())
    void this.restore().then(() => this.connectSignal())
  }

  get pending() {
    return this.sender.pending
  }

  // Chunks left in the store from an earlier page load still need delivery.
  // A track that was recording when the page closed is ended at its last chunk.
  private async restore() {
    this.persistent = await this.store.persistent()
    for (const t of Object.values(this.tracks)) {
      if (!Number.isInteger(t.chunks)) {
        t.chunks = t.recorded
        t.endedAtHost = (t.lastAt ?? t.startedAtHost) + t.offsetMs
      }
    }
    this.saveTracks()
    for (const key of await this.store.keys()) {
      const ref = parseChunkKey(key)
      if (ref && this.tracks[ref.track]) this.sender.add(ref)
      else await this.store.delete(key)
    }
    this.onChange()
  }

  private loadTracks(): Record<string, LocalTrack> {
    try {
      return JSON.parse(localStorage.getItem(this.trackKey) || '{}')
    } catch {
      return {}
    }
  }

  private saveTracks() {
    // Tracks fully delivered are forgotten after a day.
    const cutoff = Date.now() - 24 * 3600 * 1000
    for (const [id, t] of Object.entries(this.tracks)) {
      if (Number.isInteger(t.chunks) && t.acked >= t.chunks! && (t.endedAtHost ?? 0) < cutoff) delete this.tracks[id]
    }
    localStorage.setItem(this.trackKey, JSON.stringify(this.tracks))
  }

  private connectSignal() {
    this.signal = new SignalClient({
      url: this.signalUrl,
      room: this.room,
      role: 'guest',
      name: this.name,
      key: this.key,
      onEvent: (e) => this.onSignal(e),
      onStatus: (s) => {
        this.signalStatus = s
        this.onChange()
      }
    })
  }

  private onSignal(e: SignalEvent) {
    if (e.type === 'welcome') {
      this.id = e.id
      if (e.iceServers?.length) this.iceServers = e.iceServers
      const host = e.peers.find((p) => p.role === 'host')
      this.hostOnline = !!host
      if (host) this.hostName = host.name
    } else if (e.type === 'peer-joined' && e.role === 'host') {
      this.hostOnline = true
      this.hostName = e.name
    } else if (e.type === 'peer-left' && e.id === 'host') {
      this.hostOnline = false
      this.closePeer()
    } else if (e.type === 'signal' && e.from === 'host') {
      if ('description' in e.data && e.data.description.type === 'offer' && this.peer?.id !== e.data.pc) this.newPeer(e.data.pc)
      void this.peer?.handle(e.data).catch((err) => console.warn('signal', err))
    } else if (e.type === 'error') {
      this.fatal = e.reason === 'room-full' ? 'This room is full.' : e.reason === 'replaced' ? 'You joined this room from another tab.' : 'This invite link is not valid.'
    }
    this.onChange()
  }

  private newPeer(pcId: string) {
    this.closePeer()
    const peer = new Peer('host', this.signal, this.iceServers, this.stream, {
      onTrack: (s) => {
        if (this.peer !== peer) return
        this.hostStream = s
        this.onChange()
      },
      onChannel: (ch) => this.peer === peer && this.onChannel(ch),
      onState: (s) => {
        if (this.peer !== peer) return
        this.peerState = s
        this.onChange()
      }
    }, pcId)
    this.peer = peer
  }

  private closePeer() {
    this.peer?.close()
    this.peer = null
    this.control = null
    this.hostStream = null
    this.peerState = 'waiting'
    this.sender.detach()
  }

  private onChannel(ch: RTCDataChannel) {
    const whenOpen = (fn: () => void) => (ch.readyState === 'open' ? fn() : ch.addEventListener('open', fn, { once: true }))
    if (ch.label === 'control') {
      this.control = ch
      ch.onmessage = (e) => {
        if (typeof e.data !== 'string') return
        try {
          this.onHostMessage(JSON.parse(e.data) as HostMessage)
        } catch (err) {
          console.warn('bad control message', err)
        }
      }
      whenOpen(() => {
        this.send({ type: 'hello', name: this.name, tracks: Object.values(this.tracks).map(stripLocal) })
        void this.syncClock()
      })
    } else if (ch.label === 'takes') {
      whenOpen(() => this.sender.attach(ch))
      ch.addEventListener('close', () => this.sender.detach(ch))
    }
  }

  private send(msg: GuestMessage) {
    return sendJson(this.control, msg)
  }

  private onHostMessage(msg: HostMessage) {
    switch (msg.type) {
      case 'pong':
        this.pongs.get(msg.t0)?.({ t0: msg.t0, t1: msg.t1, t2: now() })
        this.pongs.delete(msg.t0)
        return
      case 'state':
        if (msg.recording) void this.followTake(msg.recording.session, msg.recording.since)
        else void this.endTake()
        break
      case 'record-start':
        void this.followTake(msg.session, msg.hostAt)
        break
      case 'record-stop':
        void this.endTake()
        break
      case 'ack': {
        if (this.sender.ack(msg)) {
          void this.store.delete(chunkKey(msg))
          const t = this.tracks[msg.track]
          if (t) {
            t.acked++
            this.saveTracks()
          }
        }
        break
      }
      case 'nack':
        this.sender.nack(msg)
        break
    }
    this.onChange()
  }

  // NTP-style: t0 guest send, t1 host receive, t2 guest receive. The sample
  // with the shortest round trip gives the offset (host minus guest clock).
  async syncClock(rounds = 8) {
    const samples: ClockSample[] = []
    for (let i = 0; i < rounds; i++) {
      const t0 = now()
      const sample = await new Promise<ClockSample | null>((resolve) => {
        this.pongs.set(t0, resolve)
        if (!this.send({ type: 'ping', t0 })) resolve(null)
        setTimeout(() => resolve(null), 1000)
      })
      this.pongs.delete(t0)
      if (sample) samples.push(sample)
    }
    const est = estimateOffset(samples)
    if (est && (this.rttMs < 0 || est.rttMs <= this.rttMs * 2)) {
      this.offsetMs = est.offsetMs
      this.rttMs = est.rttMs
    }
    this.onChange()
    return est
  }

  // A take the host started while this guest was offline replaces the old one.
  private async followTake(session: string, hostSince: number) {
    this.take = session
    if (this.recording?.session === session) return
    if (this.recorder) await this.stopTrack()
    if (this.take === session) await this.startTrack(session, hostSince)
  }

  private endTake() {
    this.take = null
    return this.stopTrack()
  }

  private async startTrack(session: string, hostSince: number) {
    if (this.recorder) return
    const track = `${this.id || 'g'}-${randomId(3)}`
    let meta: LocalTrack | null = null
    const recorder = new LocalRecorder(this.stream, async (chunk) => {
      const ref = { session, track, seq: chunk.seq }
      await this.store.put(chunkKey(ref), chunk.bytes)
      const t = this.tracks[track]
      t.recorded = Math.max(t.recorded, chunk.seq + 1)
      t.recordedBytes += chunk.bytes.byteLength
      t.lastAt = chunk.at
      this.saveTracks()
      this.sender.add(ref)
      this.send({ type: 'status', session, track, recorded: t.recorded, recordedBytes: t.recordedBytes })
    })
    this.recorder = recorder
    this.recording = { session, since: hostSince - this.offsetMs }
    meta = {
      session, track, name: this.name, mimeType: recorder.mimeType, startedAtHost: NaN, offsetMs: this.offsetMs, rttMs: this.rttMs,
      hasVideo: recorder.hasVideo, hasAudio: recorder.hasAudio, recorded: 0, recordedBytes: 0, acked: 0
    }
    this.tracks[track] = meta
    recorder.start(2000)
    const [startedLocal] = await Promise.all([recorder.started, this.syncClock()])
    meta.offsetMs = this.offsetMs
    meta.rttMs = this.rttMs
    meta.startedAtHost = startedLocal + this.offsetMs
    if (this.recording?.session === session) this.recording.since = startedLocal
    this.saveTracks()
    this.send({ type: 'track', meta: stripLocal(meta) })
    this.onChange()
  }

  private async stopTrack() {
    const recorder = this.recorder
    if (!recorder) return
    this.recorder = null
    const session = this.recording?.session
    this.recording = null
    const endedLocal = now()
    this.onChange()
    const chunks = await recorder.stop()
    const t = Object.values(this.tracks).find((x) => x.session === session && !Number.isInteger(x.chunks))
    if (!t) return
    t.chunks = chunks
    t.endedAtHost = endedLocal + this.offsetMs
    this.saveTracks()
    this.send({ type: 'track-end', session: t.session, track: t.track, chunks, endedAtHost: t.endedAtHost })
    this.onChange()
  }

  // Test hook: cut the call and signaling for `ms`, as a network drop would.
  // Local recording keeps going; unacked chunks resend after the reconnect.
  simulateDrop(ms = 5000) {
    clearTimeout(this.dropTimer)
    this.signal.close()
    this.closePeer()
    this.hostOnline = false
    this.signalStatus = 'reconnecting'
    this.onChange()
    this.dropTimer = setTimeout(() => this.connectSignal(), ms)
  }

  async leave() {
    await this.endTake()
    clearTimeout(this.dropTimer)
    this.signal.close()
    this.closePeer()
    for (const t of this.stream.getTracks()) t.stop()
  }
}

function stripLocal({ recorded: _r, recordedBytes: _b, acked: _a, lastAt: _l, ...meta }: LocalTrack): TrackMeta {
  return meta
}
