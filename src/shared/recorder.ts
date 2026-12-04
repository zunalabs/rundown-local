import { now } from './clock'

const TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
const AUDIO_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']

export function pickMimeType(hasVideo: boolean) {
  return (hasVideo ? TYPES : AUDIO_TYPES).find((t) => MediaRecorder.isTypeSupported(t)) ?? ''
}

export type Chunk = { seq: number; bytes: ArrayBuffer; at: number }

// Records the full-quality local stream in small timesliced chunks so a crash or
// disconnect only loses the current few seconds.
export class LocalRecorder {
  private recorder: MediaRecorder
  private seq = 0
  private pending: Promise<void> = Promise.resolve()
  // Chunks that could not be written after every retry.
  lost = 0
  readonly mimeType: string
  readonly hasVideo: boolean
  readonly hasAudio: boolean
  readonly started: Promise<number>

  constructor(stream: MediaStream, onChunk: (chunk: Chunk) => Promise<void> | void) {
    this.hasVideo = stream.getVideoTracks().length > 0
    this.hasAudio = stream.getAudioTracks().length > 0
    this.mimeType = pickMimeType(this.hasVideo)
    this.recorder = new MediaRecorder(stream, {
      mimeType: this.mimeType || undefined,
      videoBitsPerSecond: 8_000_000,
      audioBitsPerSecond: 192_000
    })
    this.started = new Promise((resolve) => this.recorder.addEventListener('start', () => resolve(now()), { once: true }))
    this.recorder.ondataavailable = (e) => {
      if (!e.data.size) return
      const seq = this.seq++
      const at = now()
      this.pending = this.pending.then(async () => {
        // A gap would truncate the take at this chunk, so retry before giving up.
        // Never reject: a rejected queue would drop every later chunk.
        for (let attempt = 1; ; attempt++) {
          try {
            return await onChunk({ seq, bytes: await e.data.arrayBuffer(), at })
          } catch (err) {
            if (attempt >= 3) {
              this.lost++
              return console.error(`chunk ${seq} write failed`, err)
            }
            await new Promise((r) => setTimeout(r, 250 * attempt))
          }
        }
      })
    }
  }

  get state() {
    return this.recorder.state
  }

  start(timesliceMs = 2000) {
    this.recorder.start(timesliceMs)
  }

  // Resolves with the number of chunks once the last one has been handled.
  async stop(): Promise<number> {
    if (this.recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        this.recorder.addEventListener('stop', () => resolve(), { once: true })
        this.recorder.stop()
      })
    }
    await this.pending
    return this.seq
  }
}
