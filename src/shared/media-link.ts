// Live call media over the Hyperswarm connection, with no WebRTC and no
// servers. Camera and mic frames are encoded with WebCodecs (VP8 and Opus),
// sent as small binary frames, and decoded into MediaStreamTracks on the
// other side so they play in an ordinary <video>.
//
// Frame layout: [kind u8: 0 video, 1 audio] [flags u8] [timestamp f64, µs] [payload]
// flags bit 0: key frame. Audio: bits 1-2 hold the channel count.
const VIDEO: VideoEncoderConfig = { codec: 'vp8', width: 640, height: 360, bitrate: 700_000, framerate: 24, latencyMode: 'realtime' }
const FRAME_US = 1e6 / 24
const KEY_EVERY_MS = 2000
const HEADER = 10

export function packFrame(kind: 0 | 1, flags: number, timestamp: number, data: Uint8Array) {
  const out = new Uint8Array(HEADER + data.byteLength)
  out[0] = kind
  out[1] = flags
  new DataView(out.buffer).setFloat64(2, timestamp)
  out.set(data, HEADER)
  return out
}

export function unpackFrame(buf: Uint8Array) {
  if (buf.byteLength <= HEADER || buf[0] > 1) return null
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  return { kind: buf[0] as 0 | 1, key: (buf[1] & 1) === 1, channels: (buf[1] >> 1) & 3 || 1, timestamp: view.getFloat64(2), data: buf.subarray(HEADER) }
}

export class MediaSender {
  private stopped = false
  private forceKey = true
  private lastKeyAt = 0

  constructor(stream: MediaStream, private send: (frame: Uint8Array) => void) {
    const video = stream.getVideoTracks()[0]
    const audio = stream.getAudioTracks()[0]
    if (video) void this.runVideo(video).catch((err) => console.warn('video send stopped', err))
    if (audio) void this.runAudio(audio).catch((err) => console.warn('audio send stopped', err))
  }

  requestKeyFrame() {
    this.forceKey = true
  }

  private async runVideo(track: MediaStreamTrack) {
    const encoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        this.send(packFrame(0, chunk.type === 'key' ? 1 : 0, chunk.timestamp, data))
      },
      error: (err) => console.warn('video encoder', err)
    })
    encoder.configure(VIDEO)
    const clone = track.clone()
    const reader = new MediaStreamTrackProcessor<VideoFrame>({ track: clone }).readable.getReader()
    let last = -Infinity
    try {
      while (!this.stopped) {
        // A disabled clone yields black frames, so turning the camera off reaches the other side.
        clone.enabled = track.enabled
        const { value: frame, done } = await reader.read()
        if (done || !frame) break
        if (frame.timestamp - last < FRAME_US * 0.9 || encoder.encodeQueueSize > 2 || encoder.state !== 'configured') {
          frame.close()
          continue
        }
        last = frame.timestamp
        const key = this.forceKey || performance.now() - this.lastKeyAt > KEY_EVERY_MS
        if (key) {
          this.forceKey = false
          this.lastKeyAt = performance.now()
        }
        encoder.encode(frame, { keyFrame: key })
        frame.close()
      }
    } finally {
      void reader.cancel().catch(() => {})
      if (encoder.state !== 'closed') encoder.close()
    }
  }

  private async runAudio(track: MediaStreamTrack) {
    const clone = track.clone()
    const reader = new MediaStreamTrackProcessor<AudioData>({ track: clone }).readable.getReader()
    let encoder: AudioEncoder | null = null
    let channels = 1
    try {
      while (!this.stopped) {
        clone.enabled = track.enabled
        const { value: data, done } = await reader.read()
        if (done || !data) break
        if (!encoder) {
          channels = Math.min(data.numberOfChannels, 2)
          encoder = new AudioEncoder({
            output: (chunk) => {
              const buf = new Uint8Array(chunk.byteLength)
              chunk.copyTo(buf)
              this.send(packFrame(1, 1 | (channels << 1), chunk.timestamp, buf))
            },
            error: (err) => console.warn('audio encoder', err)
          })
          encoder.configure({ codec: 'opus', sampleRate: data.sampleRate, numberOfChannels: channels, bitrate: 64_000 })
        }
        if (encoder.state === 'configured' && data.numberOfChannels === channels) encoder.encode(data)
        data.close()
      }
    } finally {
      void reader.cancel().catch(() => {})
      if (encoder && encoder.state !== 'closed') encoder.close()
    }
  }

  stop() {
    this.stopped = true
  }
}

export class MediaReceiver {
  readonly stream: MediaStream
  private video = new MediaStreamTrackGenerator<VideoFrame>({ kind: 'video' })
  private audio = new MediaStreamTrackGenerator<AudioData>({ kind: 'audio' })
  private videoOut = this.video.writable.getWriter()
  private audioOut = this.audio.writable.getWriter()
  private videoDecoder!: VideoDecoder
  private audioDecoder: AudioDecoder | null = null
  private audioChannels = 0
  private waitingForKey = true
  private closed = false

  constructor(private requestKeyFrame: () => void) {
    this.stream = new MediaStream([this.video, this.audio])
    this.resetVideo()
  }

  private resetVideo() {
    if (this.closed) return
    if (this.videoDecoder && this.videoDecoder.state !== 'closed') this.videoDecoder.close()
    this.waitingForKey = true
    this.videoDecoder = new VideoDecoder({
      output: (frame) => void this.videoOut.write(frame).catch(() => frame.close()),
      error: () => {
        this.requestKeyFrame()
        setTimeout(() => this.resetVideo(), 0)
      }
    })
    this.videoDecoder.configure({ codec: 'vp8', optimizeForLatency: true })
  }

  push(buf: Uint8Array) {
    const frame = unpackFrame(buf)
    if (!frame || this.closed) return
    if (frame.kind === 0) {
      if (this.waitingForKey && !frame.key) return
      if (this.videoDecoder.state !== 'configured') return
      this.waitingForKey = false
      // A backed-up decoder means frames are arriving faster than we can show
      // them; skip ahead to the next key frame.
      if (this.videoDecoder.decodeQueueSize > 30) {
        this.resetVideo()
        this.requestKeyFrame()
        return
      }
      this.videoDecoder.decode(new EncodedVideoChunk({ type: frame.key ? 'key' : 'delta', timestamp: frame.timestamp, data: frame.data }))
    } else {
      if (!this.audioDecoder || this.audioChannels !== frame.channels) {
        if (this.audioDecoder && this.audioDecoder.state !== 'closed') this.audioDecoder.close()
        this.audioChannels = frame.channels
        this.audioDecoder = new AudioDecoder({
          output: (data) => void this.audioOut.write(data).catch(() => data.close()),
          error: () => { this.audioDecoder = null }
        })
        this.audioDecoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: frame.channels })
      }
      if (this.audioDecoder.state === 'configured') this.audioDecoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: frame.timestamp, data: frame.data }))
    }
  }

  close() {
    this.closed = true
    if (this.videoDecoder.state !== 'closed') this.videoDecoder.close()
    if (this.audioDecoder && this.audioDecoder.state !== 'closed') this.audioDecoder.close()
    this.video.stop()
    this.audio.stop()
  }
}
