import { now } from '../shared/clock'
import { Peer } from '../shared/peer'
import { chunkKey, SAFE_ID, sendJson, sha256, type ChunkHeader, type ChunkRef, type GuestMessage, type TrackMeta } from '../shared/protocol'
import { LocalRecorder } from '../shared/recorder'
import { randomId, SignalClient, type SignalEvent, type SignalStatus } from '../shared/signal'
import { ChunkReceiver } from '../shared/transfer'

export type Guest = {
  id: string
  name: string
  online: boolean
  state: RTCPeerConnectionState | 'waiting'
  stream: MediaStream | null
  peer: Peer | null
  control: RTCDataChannel | null
  takes: RTCDataChannel | null
}

export type Track = {
  meta: TrackMeta
  participant: string
  file: string
  received: Set<number>
  receivedBytes: number
  recorded: number
  recordedBytes: number
  ended: boolean
  finalized: { chunks: number; bytes: number; complete: boolean } | null
}

export type Episode = { session: string; status: 'idle' | 'running' | 'done' | 'error'; progress: number; file?: string; error?: string }

type Api = NonNullable<Window['rundownLocal']>

const fileFor = (track: string, mimeType: string) => `${track}.${mimeType.includes('mp4') ? 'mp4' : 'webm'}`

export function sessionId(at = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}-${randomId(2)}`
}

// Everything the host does on the network and on disk. The React view reads
// its fields and re-renders on `onChange`.
export class HostController {
  readonly guests = new Map<string, Guest>()
  readonly tracks = new Map<string, Track>()
  signalStatus: SignalStatus = 'connecting'
  fatal = ''
  recording: { session: string; since: number } | null = null
  session: string | null = null
  stoppedAt: number | null = null
  episode: Episode | null = null
  private signal: SignalClient
  private recorder: LocalRecorder | null = null
  private writes: Promise<unknown> = Promise.resolve()
  private manifestTimer: ReturnType<typeof setTimeout> | undefined
  private offProgress: () => void
  // Sessions this host started. Guests can only deliver takes into these.
  private sessions = new Set<string>()

  constructor(
    private api: Api,
    readonly signalUrl: string,
    readonly room: string,
    hostKey: string,
    readonly name: string,
    readonly stream: MediaStream,
    private iceServers: RTCIceServer[],
    private onChange: () => void
  ) {
    this.signal = new SignalClient({
      url: signalUrl,
      room,
      role: 'host',
      name,
      key: hostKey,
      onEvent: (e) => this.onSignal(e),
      onStatus: (s) => {
        this.signalStatus = s
        this.onChange()
      }
    })
    this.offProgress = api.onEpisodeProgress((session, ratio) => {
      if (this.episode?.session === session && this.episode.status === 'running') {
        this.episode.progress = ratio
        this.onChange()
      }
    })
  }

  get inviteUrl() {
    return `${this.signalUrl.replace(/\/$/, '')}/join/${this.room}`
  }

  tracksFor(participant: string, session = this.session) {
    return [...this.tracks.values()].filter((t) => t.participant === participant && t.meta.session === session)
  }

  private onSignal(e: SignalEvent) {
    if (e.type === 'welcome') {
      if (e.iceServers?.length) this.iceServers = e.iceServers
      for (const p of e.peers) if (p.role === 'guest') this.connect(p.id, p.name)
    } else if (e.type === 'peer-joined' && e.role === 'guest') {
      this.connect(e.id, e.name)
    } else if (e.type === 'peer-left') {
      const g = this.guests.get(e.id)
      if (g) {
        g.online = false
        g.state = 'waiting'
        g.peer?.close()
        g.peer = g.control = g.takes = null
        g.stream = null
      }
    } else if (e.type === 'signal') {
      void this.guests.get(e.from)?.peer?.handle(e.data).catch((err) => console.warn('signal', err))
    } else if (e.type === 'error') {
      this.fatal = e.reason === 'host-key'
        ? 'This room is already hosted with a different key. Start a new room.'
        : e.reason === 'replaced' ? 'This room was opened in another window.' : `Signaling error: ${e.reason}`
    }
    this.onChange()
  }

  private connect(id: string, name: string) {
    let g = this.guests.get(id)
    if (!g) {
      g = { id, name, online: true, state: 'new', stream: null, peer: null, control: null, takes: null }
      this.guests.set(id, g)
    }
    g.peer?.close()
    g.name = name || g.name
    g.online = true
    g.state = 'new'
    g.stream = null
    const guest = g
    const peer = new Peer(id, this.signal, this.iceServers, this.stream, {
      onTrack: (s) => {
        if (guest.peer !== peer) return
        guest.stream = s
        this.onChange()
      },
      onState: (state) => {
        if (guest.peer !== peer) return
        guest.state = state
        // A failed ICE path gets a fresh connection attempt while the guest
        // is still in the room.
        if (state === 'failed') setTimeout(() => guest.peer === peer && guest.online && this.connect(id, guest.name), 1000)
        this.onChange()
      }
    })
    g.peer = peer
    void peer.offer(true).then((channels) => {
      if (!channels || guest.peer !== peer) return
      const { control, takes } = channels
      guest.control = control
      guest.takes = takes
      control.onopen = () => sendJson(control, { type: 'state', recording: this.recording })
      control.onmessage = (e) => {
        if (typeof e.data !== 'string') return
        try {
          this.onGuestMessage(guest, JSON.parse(e.data) as GuestMessage)
        } catch (err) {
          console.warn('bad control message', err)
        }
      }
      const receiver = new ChunkReceiver(
        (header, bytes) => this.onChunk(guest, header, bytes),
        (reason) => console.warn(`takes from ${guest.name}: ${reason}`)
      )
      takes.onmessage = (e) => receiver.handle(e.data)
    }).catch((err) => console.error('offer failed', err))
  }

  private onGuestMessage(g: Guest, msg: GuestMessage) {
    switch (msg.type) {
      case 'ping':
        sendJson(g.control, { type: 'pong', t0: msg.t0, t1: now() })
        return
      case 'hello':
        g.name = String(msg.name || g.name).slice(0, 60)
        for (const meta of msg.tracks ?? []) this.upsertTrack(g.id, meta)
        break
      case 'track':
        this.upsertTrack(g.id, msg.meta)
        break
      case 'status': {
        const t = this.tracks.get(msg.track)
        if (t && t.participant === g.id) {
          t.recorded = Math.max(t.recorded, msg.recorded)
          t.recordedBytes = Math.max(t.recordedBytes, msg.recordedBytes)
        }
        break
      }
      case 'track-end': {
        const t = this.tracks.get(msg.track)
        if (t && t.participant === g.id) {
          t.ended = true
          t.meta.chunks = msg.chunks
          t.meta.endedAtHost = msg.endedAtHost
          t.recorded = Math.max(t.recorded, msg.chunks)
          this.scheduleManifest(t.meta.session)
          void this.maybeFinalize(t)
        }
        break
      }
    }
    this.onChange()
  }

  private owns(participant: string, session: string, track: string) {
    return this.sessions.has(session) && SAFE_ID.test(track) && track.startsWith(`${participant}-`)
  }

  private upsertTrack(participant: string, meta: TrackMeta) {
    if (!meta || !this.owns(participant, meta.session, meta.track)) return null
    let t = this.tracks.get(meta.track)
    if (t && t.participant !== participant) return null
    if (!t) {
      t = { meta, participant, file: fileFor(meta.track, meta.mimeType || ''), received: new Set(), receivedBytes: 0, recorded: 0, recordedBytes: 0, ended: false, finalized: null }
      this.tracks.set(meta.track, t)
    } else if (meta.mimeType) {
      t.meta = { ...t.meta, ...meta }
      t.file = fileFor(meta.track, meta.mimeType)
    }
    if (Number.isInteger(meta.chunks) && meta.endedAtHost) {
      t.ended = true
      t.recorded = Math.max(t.recorded, meta.chunks!)
    }
    this.scheduleManifest(meta.session)
    void this.maybeFinalize(t)
    return t
  }

  // Writes are serialized so two copies of one chunk (a resend racing the
  // original) never interleave. The ack goes out only after the main process
  // has verified the hash and the bytes are on disk.
  private onChunk(g: Guest, header: ChunkHeader, bytes: ArrayBuffer) {
    const ref: ChunkRef = { session: header.session, track: header.track, seq: header.seq }
    // Chunks of a take from an earlier host run stay on the guest.
    if (!this.owns(g.id, header.session, header.track)) return
    let t = this.tracks.get(header.track)
    if (t && t.participant !== g.id) return void sendJson(g.control, { type: 'nack', ...ref })
    if (!t) t = this.upsertTrack(g.id, { session: header.session, track: header.track, name: g.name, mimeType: '', startedAtHost: NaN, offsetMs: 0, rttMs: 0, hasVideo: true, hasAudio: true })!
    const track = t
    this.writes = this.writes.then(async () => {
      try {
        const res = track.received.has(ref.seq) ? { ok: true } : await this.api.writePart(ref.session, ref.track, ref.seq, header.sha256, bytes)
        if (!res.ok) return void sendJson(g.control, { type: 'nack', ...ref })
        if (!track.received.has(ref.seq)) {
          track.received.add(ref.seq)
          track.receivedBytes += bytes.byteLength
        }
        sendJson(g.control, { type: 'ack', ...ref })
        this.onChange()
        await this.maybeFinalize(track)
      } catch (err) {
        console.error('write failed', chunkKey(ref), err)
        sendJson(g.control, { type: 'nack', ...ref })
      }
    })
  }

  private async maybeFinalize(t: Track) {
    const total = t.meta.chunks
    if (!t.ended || !Number.isInteger(total) || t.finalized?.complete) return
    for (let i = 0; i < total!; i++) if (!t.received.has(i)) return
    await this.finalize(t)
  }

  private async finalize(t: Track) {
    t.finalized = await this.api.finalize(t.meta.session, t.meta.track, t.file, Number.isInteger(t.meta.chunks) ? t.meta.chunks! : null)
    this.scheduleManifest(t.meta.session)
    this.onChange()
  }

  async startRecording() {
    if (this.recording) return
    const session = sessionId()
    this.sessions.add(session)
    this.session = session
    this.stoppedAt = null
    this.episode = null
    this.recording = { session, since: now() }
    const track = `host-${randomId(3)}`
    const recorder = new LocalRecorder(this.stream, async (chunk) => {
      const sha = await sha256(chunk.bytes)
      const res = await this.api.writePart(session, track, chunk.seq, sha, chunk.bytes)
      if (!res.ok) throw new Error(res.reason)
      t.received.add(chunk.seq)
      t.receivedBytes += chunk.bytes.byteLength
      t.recorded = Math.max(t.recorded, chunk.seq + 1)
      t.recordedBytes += chunk.bytes.byteLength
      this.onChange()
    })
    this.recorder = recorder
    const t: Track = {
      meta: { session, track, name: this.name, mimeType: recorder.mimeType, startedAtHost: NaN, offsetMs: 0, rttMs: 0, hasVideo: recorder.hasVideo, hasAudio: recorder.hasAudio },
      participant: 'host',
      file: fileFor(track, recorder.mimeType),
      received: new Set(),
      receivedBytes: 0,
      recorded: 0,
      recordedBytes: 0,
      ended: false,
      finalized: null
    }
    this.tracks.set(track, t)
    recorder.start(2000)
    for (const g of this.guests.values()) sendJson(g.control, { type: 'record-start', session, hostAt: now() })
    t.meta.startedAtHost = await recorder.started
    this.recording.since = t.meta.startedAtHost
    this.scheduleManifest(session)
    this.onChange()
  }

  async stopRecording() {
    const rec = this.recording
    const recorder = this.recorder
    if (!rec || !recorder) return
    this.recording = null
    this.recorder = null
    this.stoppedAt = now()
    for (const g of this.guests.values()) sendJson(g.control, { type: 'record-stop', session: rec.session })
    this.onChange()
    const chunks = await recorder.stop()
    const t = this.tracksFor('host', rec.session)[0]
    if (t) {
      t.ended = true
      t.meta.chunks = chunks
      t.meta.endedAtHost = this.stoppedAt
      await this.writes
      await this.finalize(t)
    }
    await this.writeManifest(rec.session)
  }

  manifest(session: string) {
    const tracks = [...this.tracks.values()].filter((t) => t.meta.session === session)
    const ids = ['host', ...new Set(tracks.map((t) => t.participant).filter((p) => p !== 'host'))]
    return {
      version: 1,
      app: 'rundown-local',
      room: this.room,
      session,
      clock: 'host epoch milliseconds',
      stoppedAt: session === this.session ? this.stoppedAt : null,
      participants: ids.map((id) => ({ id, name: id === 'host' ? this.name : this.guests.get(id)?.name || tracks.find((t) => t.participant === id)?.meta.name || id, role: id === 'host' ? 'host' : 'guest' })),
      tracks: tracks.map((t) => ({
        participant: t.participant,
        name: t.participant === 'host' ? this.name : this.guests.get(t.participant)?.name || t.meta.name,
        track: t.meta.track,
        file: t.file,
        mimeType: t.meta.mimeType,
        startedAtHost: Number.isFinite(t.meta.startedAtHost) ? t.meta.startedAtHost : null,
        endedAtHost: t.meta.endedAtHost ?? null,
        offsetMs: t.meta.offsetMs,
        rttMs: t.meta.rttMs,
        hasVideo: t.meta.hasVideo,
        hasAudio: t.meta.hasAudio,
        chunks: t.meta.chunks ?? null,
        receivedChunks: t.received.size,
        bytes: t.finalized?.bytes ?? 0,
        complete: !!t.finalized?.complete
      }))
    }
  }

  private scheduleManifest(session: string) {
    clearTimeout(this.manifestTimer)
    this.manifestTimer = setTimeout(() => void this.writeManifest(session), 300)
  }

  private async writeManifest(session: string) {
    clearTimeout(this.manifestTimer)
    await this.api.writeManifest(session, this.manifest(session)).catch((err) => console.error('manifest', err))
  }

  // Joins whatever has arrived so far for tracks that are still incomplete
  // (their parts are kept so a late resend can complete them), then renders.
  async createEpisode(layout: 'grid' | 'side-by-side') {
    const session = this.session
    if (!session || this.recording || this.episode?.status === 'running') return
    this.episode = { session, status: 'running', progress: 0 }
    this.onChange()
    try {
      await this.writes
      for (const t of this.tracks.values()) if (t.meta.session === session && !t.finalized?.complete && t.received.size) await this.finalize(t)
      await this.writeManifest(session)
      const res = await this.api.createEpisode(session, { layout })
      this.episode = { session, status: 'done', progress: 1, file: res.file }
    } catch (err) {
      this.episode = { session, status: 'error', progress: 0, error: err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': /, '') : String(err) }
    }
    this.onChange()
  }

  close() {
    this.offProgress()
    this.signal.close()
    for (const g of this.guests.values()) g.peer?.close()
  }
}
