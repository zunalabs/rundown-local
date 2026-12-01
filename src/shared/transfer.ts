import { chunkKey, isChunkHeader, PIECE_SIZE, sha256, waitForDrain, type ChunkHeader, type ChunkRef, type Wire } from './protocol'

// Guest side. Every recorded chunk stays "unacked" until the host confirms it
// wrote a verified copy. Whenever a new channel attaches (first connect or
// after a drop), all unacked chunks are queued again in order.
export class ChunkSender {
  private unacked = new Map<string, ChunkRef>()
  private queue: ChunkRef[] = []
  private wire: Wire | null = null
  private pumping = false

  constructor(
    private read: (ref: ChunkRef) => Promise<ArrayBuffer | null>,
    private onChange: () => void = () => {}
  ) {}

  get pending() {
    return this.unacked.size
  }

  pendingFor(track: string) {
    let n = 0
    for (const ref of this.unacked.values()) if (ref.track === track) n++
    return n
  }

  add(ref: ChunkRef) {
    this.unacked.set(chunkKey(ref), ref)
    this.queue.push(ref)
    this.onChange()
    void this.pump()
  }

  attach(wire: Wire) {
    this.wire = wire
    this.queue = [...this.unacked.values()].sort((a, b) => chunkKey(a).localeCompare(chunkKey(b)))
    void this.pump()
  }

  detach(wire?: Wire) {
    if (!wire || this.wire === wire) this.wire = null
  }

  ack(ref: ChunkRef): boolean {
    const had = this.unacked.delete(chunkKey(ref))
    if (had) this.onChange()
    return had
  }

  nack(ref: ChunkRef) {
    const key = chunkKey(ref)
    const known = this.unacked.get(key)
    if (known && !this.queue.some((r) => chunkKey(r) === key)) this.queue.push(known)
    void this.pump()
  }

  private async pump() {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.queue.length) {
        const wire = this.wire
        if (!wire || wire.readyState !== 'open') return
        const ref = this.queue[0]
        if (!this.unacked.has(chunkKey(ref))) {
          this.queue.shift()
          continue
        }
        const bytes = await this.read(ref)
        if (!bytes) {
          // Lost from local storage: nothing left to send for this one.
          this.queue.shift()
          this.unacked.delete(chunkKey(ref))
          this.onChange()
          continue
        }
        const header: ChunkHeader = { type: 'chunk', ...ref, size: bytes.byteLength, sha256: await sha256(bytes) }
        if (!(await this.sendChunk(wire, header, bytes))) return
        if (this.queue[0] === ref) this.queue.shift()
      }
    } finally {
      this.pumping = false
      if (this.queue.length && this.wire?.readyState === 'open') void this.pump()
    }
  }

  private async sendChunk(wire: Wire, header: ChunkHeader, bytes: ArrayBuffer) {
    try {
      await waitForDrain(wire)
      if (wire !== this.wire || wire.readyState !== 'open') return false
      wire.send(JSON.stringify(header))
      for (let offset = 0; offset < bytes.byteLength; offset += PIECE_SIZE) {
        await waitForDrain(wire)
        if (wire !== this.wire || wire.readyState !== 'open') return false
        wire.send(bytes.slice(offset, offset + PIECE_SIZE))
      }
      return true
    } catch {
      return false
    }
  }
}

// Host side, one per "takes" channel: reassembles a chunk from its header and
// pieces. A channel that drops mid-chunk is discarded with its receiver, and
// the guest resends that chunk on the next channel.
export class ChunkReceiver {
  private current: { header: ChunkHeader; pieces: Uint8Array[]; received: number } | null = null

  constructor(
    private onChunk: (header: ChunkHeader, bytes: ArrayBuffer) => void,
    private onError: (reason: string) => void = () => {}
  ) {}

  get inFlight() {
    return this.current ? { ...this.current.header, received: this.current.received } : null
  }

  handle(data: string | ArrayBuffer) {
    if (typeof data === 'string') {
      let header: unknown
      try { header = JSON.parse(data) } catch { return this.onError('bad header') }
      if (!isChunkHeader(header)) return this.onError('bad header')
      if (this.current) this.onError('header before previous chunk finished')
      this.current = { header, pieces: [], received: 0 }
      return
    }
    const cur = this.current
    if (!cur) return this.onError('piece without header')
    cur.pieces.push(new Uint8Array(data))
    cur.received += data.byteLength
    if (cur.received < cur.header.size) return
    this.current = null
    if (cur.received !== cur.header.size) return this.onError('size mismatch')
    const out = new Uint8Array(cur.header.size)
    let offset = 0
    for (const piece of cur.pieces) {
      out.set(piece, offset)
      offset += piece.byteLength
    }
    this.onChunk(cur.header, out.buffer)
  }
}
