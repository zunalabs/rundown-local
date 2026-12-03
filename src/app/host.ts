import { now } from '../shared/clock'
import { MediaReceiver, MediaSender } from '../shared/media-link'
import { randomId, SAFE_ID, sha256, type GuestMessage, type HostMessage, type TrackMeta } from '../shared/protocol'
import { LocalRecorder } from '../shared/recorder'

export type Guest = {
  id: string
  name: string
  online: boolean
  state: 'connected' | 'waiting'
  stream: MediaStream | null
  receiver: MediaReceiver | null
}

export type Track = {
  meta: TrackMeta
  participant: string
  file: string
  recordedBytes: number
  receivedBytes: number
  ended: boolean
  receiving: Promise<unknown> | null
  // The guest failed to store part of this take, so the file has a gap.
  lost?: boolean
  finalized: { bytes: number; complete: boolean } | null
}

export type Episode = { session: string; status: 'idle' | 'running' | 'done' | 'error'; progress: number; file?: string; error?: string }

type Api = NonNullable<Window['rundownLocal']>

const fileFor = (track: string, mimeType: string) => `${track}.${mimeType.includes('mp4') ? 'mp4' : 'webm'}`
const message = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))

export function sessionId(at = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}-${randomId(2)}`
}

// Everything the host does on the network and on disk. The React view reads
// its fields and re-renders on `onChange`.
export class HostController {
  readonly guests = new Map<string, Guest>()
  readonly tracks = new Map<string, Track>()
  status: 'starting' | 'online' | 'error' = 'starting'
  fatal = ''
  code = ''
  recording: { session: string; since: number } | null = null
  session: string | null = null
  stoppedAt: number | null = null
  episode: Episode | null = null
  private sender: MediaSender
  private recorder: LocalRecorder | null = null
  private writes: Promise<unknown> = Promise.resolve()
  private manifestTimer: ReturnType<typeof setTimeout> | undefined
  private lastReceived = new Map<string, number>()
  private off: (() => void)[]
  // Sessions this host started. Guests can only deliver takes into these.
  private sessions = new Set<string>()

  constructor(private api: Api, readonly roomId: string, readonly name: string, readonly stream: MediaStream, private onChange: () => void) {
    const p2p = api.p2p
    this.sender = new MediaSender(stream, (frame) => p2p.media(null, frame))
    this.off = [
      p2p.onPeer((e) => this.onPeer(e.id, e.open)),
      p2p.onControl((id, msg) => this.onGuestMessage(id, msg as GuestMessage)),
      p2p.onMedia((id, frame) => this.guests.get(id)?.receiver?.push(frame)),
      p2p.onTake((e) => this.onTake(e)),
      api.onEpisodeProgress((session, ratio) => {
        if (this.episode?.session === session && this.episode.status === 'running') {
          this.episode.progress = ratio
          this.onChange()
        }
      })
    ]
    p2p.host(roomId).then(
      ({ code }) => {
        this.code = code
        this.status = 'online'
        this.onChange()
      },
      (err) => {
        this.status = 'error'
        this.fatal = message(err)
        this.onChange()
      }
    )
  }

  tracksFor(participant: string, session = this.session) {
    return [...this.tracks.values()].filter((t) => t.participant === participant && t.meta.session === session)
  }

  private send(id: string, msg: HostMessage) {
    void this.api.p2p.send(id, msg)
  }

  private onPeer(id: string, open: boolean) {
    let g = this.guests.get(id)
    if (open) {
      if (!g) {
        g = { id, name: 'Guest', online: true, state: 'connected', stream: null, receiver: null }
        this.guests.set(id, g)
      }
      g.receiver?.close()
      const receiver = new MediaReceiver(() => this.send(id, { type: 'keyframe' }))
      g.receiver = receiver
      g.stream = receiver.stream
      g.online = true
      g.state = 'connected'
      this.send(id, { type: 'hello', name: this.name })
      this.send(id, { type: 'state', recording: this.recording })
      this.send(id, { type: 'keyframe' })
      this.sender.requestKeyFrame()
    } else if (g) {
      g.online = false
      g.state = 'waiting'
      g.receiver?.close()
      g.receiver = null
      g.stream = null
    }
    this.onChange()
  }

  private onGuestMessage(id: string, msg: GuestMessage) {
    const g = this.guests.get(id)
    if (!g || !msg) return
    switch (msg.type) {
      case 'ping':
        this.send(id, { type: 'pong', t0: msg.t0, t1: now() })
        return
      case 'keyframe':
        this.sender.requestKeyFrame()
        return
      case 'hello':
        g.name = String(msg.name || g.name).slice(0, 60)
        for (const meta of msg.tracks ?? []) this.upsertTrack(id, meta)
        break
      case 'track':
        this.upsertTrack(id, msg.meta)
        break
      case 'status': {
        const t = this.tracks.get(msg.track)
        if (t && t.participant === id) t.recordedBytes = Math.max(t.recordedBytes, Number(msg.recordedBytes) || 0)
        break
      }
      case 'track-end': {
        const t = this.tracks.get(msg.track)
        if (t && t.participant === id && Number.isInteger(msg.blocks)) {
          t.meta.endedAtHost = msg.endedAtHost
          t.lost = !!msg.lost
          this.finishTake(t, msg.blocks)
          this.scheduleManifest(t.meta.session)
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
      t = { meta, participant, file: fileFor(meta.track, meta.mimeType || ''), recordedBytes: 0, receivedBytes: 0, ended: false, receiving: null, finalized: null }
      this.tracks.set(meta.track, t)
    } else {
      t.meta = { ...t.meta, ...meta, coreKey: t.meta.coreKey ?? meta.coreKey }
    }
    if (meta.coreKey && !t.receiving) {
      const track = t
      t.receiving = this.api.p2p.receiveTake(meta.session, meta.track, meta.coreKey, t.file).catch((err) => {
        track.receiving = null
        console.error('receive take', err)
      })
    }
    if (Number.isInteger(meta.blocks) && meta.endedAtHost) this.finishTake(t, meta.blocks!)
    this.scheduleManifest(meta.session)
    return t
  }

  // The final length only counts once the receiver for the take exists.
  private finishTake(t: Track, blocks: number) {
    t.ended = true
    t.meta.blocks = blocks
    void (t.receiving ?? Promise.resolve()).then(() => this.api.p2p.finishTake(t.meta.track, blocks))
  }

  private onTake(e: TakeProgress) {
    const t = this.tracks.get(e.track)
    if (!t) return
    if (e.error) return console.error('take', e.track, e.error)
    t.receivedBytes = e.bytes ?? t.receivedBytes
    t.recordedBytes = Math.max(t.recordedBytes, t.receivedBytes)
    const sentAt = this.lastReceived.get(e.track) ?? 0
    if (e.done) {
      t.finalized = { bytes: t.receivedBytes, complete: !t.lost }
      this.send(t.participant, { type: 'saved', track: e.track, bytes: t.receivedBytes })
      this.scheduleManifest(t.meta.session)
    } else if (Date.now() - sentAt > 500) {
      this.lastReceived.set(e.track, Date.now())
      this.send(t.participant, { type: 'received', track: e.track, bytes: t.receivedBytes })
    }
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
      t.recordedBytes += chunk.bytes.byteLength
      t.receivedBytes = t.recordedBytes
      this.onChange()
    })
    this.recorder = recorder
    const t: Track = {
      meta: { session, track, name: this.name, mimeType: recorder.mimeType, startedAtHost: NaN, offsetMs: 0, rttMs: 0, hasVideo: recorder.hasVideo, hasAudio: recorder.hasAudio },
      participant: 'host',
      file: fileFor(track, recorder.mimeType),
      recordedBytes: 0,
      receivedBytes: 0,
      ended: false,
      receiving: null,
      finalized: null
    }
    this.tracks.set(track, t)
    recorder.start(2000)
    for (const g of this.guests.values()) if (g.online) this.send(g.id, { type: 'record-start', session, hostAt: now() })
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
    for (const g of this.guests.values()) if (g.online) this.send(g.id, { type: 'record-stop', session: rec.session })
    this.onChange()
    const chunks = await recorder.stop()
    const t = this.tracksFor('host', rec.session)[0]
    if (t) {
      t.ended = true
      t.meta.blocks = chunks
      t.meta.endedAtHost = this.stoppedAt
      await this.writes
      const res = await this.api.finalize(rec.session, t.meta.track, t.file, chunks)
      t.finalized = { bytes: res.bytes, complete: res.complete }
    }
    await this.writeManifest(rec.session)
    this.onChange()
  }

  manifest(session: string) {
    const tracks = [...this.tracks.values()].filter((t) => t.meta.session === session)
    const ids = ['host', ...new Set(tracks.map((t) => t.participant).filter((p) => p !== 'host'))]
    const nameOf = (t: Track) => (t.participant === 'host' ? this.name : this.guests.get(t.participant)?.name || t.meta.name)
    return {
      version: 2,
      app: 'rundown-local',
      transport: 'hyperswarm',
      room: this.roomId,
      session,
      clock: 'host epoch milliseconds',
      stoppedAt: session === this.session ? this.stoppedAt : null,
      participants: ids.map((id) => ({ id, name: id === 'host' ? this.name : this.guests.get(id)?.name || tracks.find((t) => t.participant === id)?.meta.name || id, role: id === 'host' ? 'host' : 'guest' })),
      tracks: tracks.map((t) => ({
        participant: t.participant,
        name: nameOf(t),
        track: t.meta.track,
        file: t.file,
        mimeType: t.meta.mimeType,
        startedAtHost: Number.isFinite(t.meta.startedAtHost) ? t.meta.startedAtHost : null,
        endedAtHost: t.meta.endedAtHost ?? null,
        offsetMs: t.meta.offsetMs,
        rttMs: t.meta.rttMs,
        hasVideo: t.meta.hasVideo,
        hasAudio: t.meta.hasAudio,
        coreKey: t.meta.coreKey ?? null,
        blocks: t.meta.blocks ?? null,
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

  // Takes that are still arriving are left out of the episode.
  async createEpisode(layout: 'grid' | 'side-by-side') {
    const session = this.session
    if (!session || this.recording || this.episode?.status === 'running') return
    this.episode = { session, status: 'running', progress: 0 }
    this.onChange()
    try {
      await this.writes
      await this.writeManifest(session)
      const res = await this.api.createEpisode(session, { layout })
      this.episode = { session, status: 'done', progress: 1, file: res.file }
    } catch (err) {
      this.episode = { session, status: 'error', progress: 0, error: message(err) }
    }
    this.onChange()
  }

  close() {
    for (const off of this.off) off()
    this.sender.stop()
    for (const g of this.guests.values()) g.receiver?.close()
    void this.api.p2p.leave()
  }
}
