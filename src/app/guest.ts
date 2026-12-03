import { estimateOffset, now, type ClockSample } from '../shared/clock'
import { MediaReceiver, MediaSender } from '../shared/media-link'
import { randomId, type GuestMessage, type HostMessage, type TrackMeta } from '../shared/protocol'
import { LocalRecorder } from '../shared/recorder'

export type LocalTrack = TrackMeta & { recordedBytes: number; receivedBytes: number; saved: boolean; lastAt?: number }

type Api = NonNullable<Window['rundownLocal']>

// A guest's side of the room. Its takes are Hypercores in the app's own
// storage, so a dropped connection or a restart loses nothing: the host picks
// up replicating where it left off.
export class GuestController {
  status: 'joining' | 'searching' | 'connected' = 'joining'
  fatal = ''
  id = ''
  hostId = ''
  hostName = ''
  hostStream: MediaStream | null = null
  recording: { session: string; since: number } | null = null
  readonly tracks: Record<string, LocalTrack>
  offsetMs = 0
  rttMs = -1
  private sender: MediaSender
  private receiver: MediaReceiver | null = null
  private recorder: LocalRecorder | null = null
  // The take the host currently wants recorded; a Stop that lands while the
  // previous take is still finishing clears it.
  private take: string | null = null
  private pongs = new Map<number, (s: ClockSample) => void>()
  private off: (() => void)[]
  private trackKey: string

  constructor(private api: Api, readonly code: string, readonly name: string, readonly stream: MediaStream, private onChange: () => void) {
    const p2p = api.p2p
    this.trackKey = `rl-tracks-${code.slice(0, 24)}`
    this.tracks = this.loadTracks()
    this.sender = new MediaSender(stream, (frame) => this.status === 'connected' && p2p.media(this.hostId, frame))
    this.off = [
      p2p.onPeer((e) => this.onPeer(e.id, e.open)),
      p2p.onControl((id, msg) => id === this.hostId && this.onHostMessage(msg as HostMessage)),
      p2p.onMedia((id, frame) => id === this.hostId && this.receiver?.push(frame))
    ]
    p2p.join(code).then(
      async ({ self, host }) => {
        this.id = self
        this.hostId = host
        this.status = 'searching'
        await this.restore()
        this.onChange()
      },
      (err) => {
        this.fatal = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)
        this.onChange()
      }
    )
  }

  get connected() {
    return this.status === 'connected'
  }

  // Bytes recorded here that the host has not saved yet.
  get unsent() {
    return Object.values(this.tracks).reduce((n, t) => n + (t.saved ? 0 : Math.max(0, t.recordedBytes - t.receivedBytes)), 0)
  }

  // Takes left from an earlier run are reopened so the host can replicate
  // them. A take that was recording when the app closed ends at its last block.
  private async restore() {
    for (const t of Object.values(this.tracks)) {
      if (t.saved) continue
      const core = await this.api.p2p.openTake(t.track).catch(() => null)
      if (!core) continue
      if (t.endedAtHost === undefined) {
        t.blocks = core.length
        t.endedAtHost = (t.lastAt ?? t.startedAtHost) + t.offsetMs
      }
    }
    this.saveTracks()
  }

  private loadTracks(): Record<string, LocalTrack> {
    try {
      return JSON.parse(localStorage.getItem(this.trackKey) || '{}')
    } catch {
      return {}
    }
  }

  private saveTracks() {
    const cutoff = Date.now() - 24 * 3600 * 1000
    for (const [id, t] of Object.entries(this.tracks)) if (t.saved && (t.endedAtHost ?? 0) < cutoff) delete this.tracks[id]
    localStorage.setItem(this.trackKey, JSON.stringify(this.tracks))
  }

  private send(msg: GuestMessage) {
    if (!this.connected) return false
    void this.api.p2p.send(this.hostId, msg)
    return true
  }

  private onPeer(id: string, open: boolean) {
    if (id !== this.hostId) return
    this.receiver?.close()
    this.receiver = null
    this.hostStream = null
    if (open) {
      this.status = 'connected'
      const receiver = new MediaReceiver(() => this.send({ type: 'keyframe' }))
      this.receiver = receiver
      this.hostStream = receiver.stream
      this.send({ type: 'hello', name: this.name, tracks: Object.values(this.tracks).filter((t) => !t.saved).map(stripLocal) })
      this.send({ type: 'keyframe' })
      this.sender.requestKeyFrame()
      void this.syncClock()
    } else {
      this.status = 'searching'
    }
    this.onChange()
  }

  private onHostMessage(msg: HostMessage) {
    if (!msg) return
    switch (msg.type) {
      case 'hello':
        this.hostName = String(msg.name || '').slice(0, 60)
        break
      case 'pong':
        this.pongs.get(msg.t0)?.({ t0: msg.t0, t1: msg.t1, t2: now() })
        this.pongs.delete(msg.t0)
        return
      case 'keyframe':
        this.sender.requestKeyFrame()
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
      case 'received': {
        const t = this.tracks[msg.track]
        if (t) t.receivedBytes = Math.max(t.receivedBytes, Number(msg.bytes) || 0)
        break
      }
      case 'saved': {
        const t = this.tracks[msg.track]
        if (t && !t.saved) {
          t.saved = true
          t.receivedBytes = Math.max(t.recordedBytes, Number(msg.bytes) || 0)
          this.saveTracks()
          void this.api.p2p.clearTake(msg.track).catch(() => {})
        }
        break
      }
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
    if (this.recorder || this.recording) return
    this.recording = { session, since: hostSince - this.offsetMs }
    const track = `${this.id}-${randomId(3)}`
    const core = await this.api.p2p.openTake(track)
    if (this.take !== session || this.recording?.session !== session) return
    const recorder = new LocalRecorder(this.stream, async (chunk) => {
      const res = await this.api.p2p.appendTake(track, chunk.bytes)
      const t = this.tracks[track]
      t.recordedBytes = res.bytes
      t.blocks = res.length
      t.lastAt = chunk.at
      this.saveTracks()
      this.send({ type: 'status', session, track, recordedBytes: t.recordedBytes })
      this.onChange()
    })
    this.recorder = recorder
    const meta: LocalTrack = {
      session, track, name: this.name, mimeType: recorder.mimeType, startedAtHost: NaN, offsetMs: this.offsetMs, rttMs: this.rttMs,
      hasVideo: recorder.hasVideo, hasAudio: recorder.hasAudio, coreKey: core.key, recordedBytes: 0, receivedBytes: 0, saved: false
    }
    this.tracks[track] = meta
    this.saveTracks()
    recorder.start(2000)
    this.send({ type: 'track', meta: stripLocal(meta) })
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
    const session = this.recording?.session
    this.recording = null
    if (!recorder) return void this.onChange()
    this.recorder = null
    const endedLocal = now()
    this.onChange()
    await recorder.stop()
    const t = Object.values(this.tracks).find((x) => x.session === session && x.endedAtHost === undefined)
    if (!t) return
    t.blocks = t.blocks ?? 0
    t.endedAtHost = endedLocal + this.offsetMs
    this.saveTracks()
    this.send({ type: 'track-end', session: t.session, track: t.track, blocks: t.blocks, endedAtHost: t.endedAtHost, lost: recorder.lost })
    this.onChange()
  }

  // Test hook: cut the connection for `ms`, as a network drop would. Local
  // recording keeps going; the host catches up after the reconnect.
  simulateDrop(ms = 5000) {
    void this.api.p2p.drop(ms)
  }

  async leave() {
    await this.endTake()
    for (const off of this.off) off()
    this.sender.stop()
    this.receiver?.close()
    await this.api.p2p.leave()
    for (const t of this.stream.getTracks()) t.stop()
  }
}

function stripLocal({ recordedBytes: _r, receivedBytes: _b, saved: _s, lastAt: _l, ...meta }: LocalTrack): TrackMeta {
  return meta
}
