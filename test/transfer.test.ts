import { describe, expect, it } from 'vitest'
import { estimateOffset } from '../src/shared/clock'
import { ChunkReceiver, ChunkSender } from '../src/shared/transfer'
import { PIECE_SIZE, type ChunkHeader, type Wire } from '../src/shared/protocol'

class FakeWire extends EventTarget {
  readyState: RTCDataChannelState = 'open'
  bufferedAmount = 0
  bufferedAmountLowThreshold = 0
  sent: (string | ArrayBuffer)[] = []
  constructor(private sink?: (d: string | ArrayBuffer) => void) { super() }
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('closed')
    this.sent.push(data)
    this.sink?.(data)
  }
  close() {
    this.readyState = 'closed'
    this.dispatchEvent(new Event('close'))
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0))
const bytesOf = (n: number, fill: number) => new Uint8Array(n).fill(fill).buffer

describe('ChunkSender + ChunkReceiver', () => {
  it('delivers chunks split into pieces and keeps them until acked', async () => {
    const store = new Map([[0, bytesOf(PIECE_SIZE * 2 + 10, 1)], [1, bytesOf(5, 2)]])
    const got: { header: ChunkHeader; bytes: ArrayBuffer }[] = []
    const receiver = new ChunkReceiver((header, bytes) => got.push({ header, bytes }))
    const sender = new ChunkSender(async (ref) => store.get(ref.seq) ?? null)
    const wire = new FakeWire((d) => receiver.handle(d))
    sender.attach(wire as unknown as Wire)
    sender.add({ session: 's1', track: 't1', seq: 0 })
    sender.add({ session: 's1', track: 't1', seq: 1 })
    for (let i = 0; i < 20; i++) await tick()
    expect(got.map((g) => [g.header.seq, g.bytes.byteLength])).toEqual([[0, PIECE_SIZE * 2 + 10], [1, 5]])
    expect(sender.pending).toBe(2)
    sender.ack({ session: 's1', track: 't1', seq: 0 })
    expect(sender.pending).toBe(1)
  })

  it('resends unacked chunks on a new channel after a drop mid-chunk', async () => {
    const store = new Map([[0, bytesOf(PIECE_SIZE * 3, 7)]])
    const sender = new ChunkSender(async (ref) => store.get(ref.seq) ?? null)
    let first = 0
    const wire1 = new FakeWire(() => { if (++first === 2) wire1.close() })
    sender.attach(wire1 as unknown as Wire)
    sender.add({ session: 's', track: 't', seq: 0 })
    for (let i = 0; i < 20; i++) await tick()
    expect(wire1.sent.length).toBe(2)

    const got: ChunkHeader[] = []
    const receiver = new ChunkReceiver((h) => got.push(h))
    const wire2 = new FakeWire((d) => receiver.handle(d))
    sender.attach(wire2 as unknown as Wire)
    for (let i = 0; i < 20; i++) await tick()
    expect(got).toHaveLength(1)
    expect(got[0].size).toBe(PIECE_SIZE * 3)
  })

  it('rejects malformed headers', () => {
    const errors: string[] = []
    const receiver = new ChunkReceiver(() => {}, (e) => errors.push(e))
    receiver.handle(JSON.stringify({ type: 'chunk', session: '../x', track: 't', seq: 0, size: 1, sha256: 'a'.repeat(64) }))
    receiver.handle(new ArrayBuffer(1))
    expect(errors).toEqual(['bad header', 'piece without header'])
  })
})

describe('estimateOffset', () => {
  it('uses the sample with the shortest round trip', () => {
    // Remote clock is 1000 ms ahead; second sample has the least queuing.
    const est = estimateOffset([
      { t0: 0, t1: 1030, t2: 40 },
      { t0: 100, t1: 1105, t2: 110 },
      { t0: 200, t1: 1260, t2: 300 }
    ])
    expect(est).toEqual({ offsetMs: 1000, rttMs: 10 })
  })
})
