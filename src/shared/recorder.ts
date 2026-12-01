const TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']

export function pickMimeType() {
  return TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? ''
}

export type Chunk = { seq: number; bytes: ArrayBuffer }

// Records the full-quality local stream in small timesliced chunks so a crash or
// disconnect only loses the current few seconds.
export class LocalRecorder {
  private recorder: MediaRecorder
  private seq = 0
  private pending: Promise<void> = Promise.resolve()
  readonly mimeType: string

  constructor(stream: MediaStream, onChunk: (chunk: Chunk) => Promise<void> | void) {
    this.mimeType = pickMimeType()
    this.recorder = new MediaRecorder(stream, {
      mimeType: this.mimeType || undefined,
      videoBitsPerSecond: 8_000_000,
      audioBitsPerSecond: 192_000
    })
    this.recorder.ondataavailable = (e) => {
      if (!e.data.size) return
      const seq = this.seq++
      this.pending = this.pending.then(async () => onChunk({ seq, bytes: await e.data.arrayBuffer() }))
    }
  }

  start(timesliceMs = 2000) {
    this.recorder.start(timesliceMs)
  }

  async stop(): Promise<number> {
    if (this.recorder.state === 'inactive') return this.seq
    await new Promise<void>((resolve) => {
      this.recorder.addEventListener('stop', () => resolve(), { once: true })
      this.recorder.stop()
    })
    await this.pending
    return this.seq
  }
}
