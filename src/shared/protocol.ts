// Messages on the two data channels between the host and each guest.
// "control" carries the JSON messages below; "takes" carries a `chunk` header
// as a JSON string followed by the chunk bytes in PIECE_SIZE binary messages.
export const PIECE_SIZE = 64 * 1024
export const MAX_CHUNK = 64 * 1024 * 1024
export const SAFE_ID = /^[A-Za-z0-9][\w-]{0,79}$/

export type TrackMeta = {
  session: string
  track: string
  name: string
  mimeType: string
  startedAtHost: number
  offsetMs: number
  rttMs: number
  hasVideo: boolean
  hasAudio: boolean
  endedAtHost?: number
  chunks?: number
}

export type ChunkRef = { session: string; track: string; seq: number }
export type ChunkHeader = ChunkRef & { type: 'chunk'; size: number; sha256: string }

export type GuestMessage =
  | { type: 'hello'; name: string; tracks: TrackMeta[] }
  | { type: 'ping'; t0: number }
  | { type: 'track'; meta: TrackMeta }
  | { type: 'status'; session: string; track: string; recorded: number; recordedBytes: number }
  | { type: 'track-end'; session: string; track: string; chunks: number; endedAtHost: number }

export type HostMessage =
  | { type: 'pong'; t0: number; t1: number }
  | { type: 'state'; recording: { session: string; since: number } | null }
  | { type: 'record-start'; session: string; hostAt: number }
  | { type: 'record-stop'; session: string }
  | ({ type: 'ack' } & ChunkRef)
  | ({ type: 'nack' } & ChunkRef)

export function chunkKey(ref: ChunkRef) {
  return `${ref.session}~${ref.track}~${String(ref.seq).padStart(7, '0')}`
}

export function parseChunkKey(key: string): ChunkRef | null {
  const [session, track, seq] = key.split('~')
  if (!session || !track || !/^\d+$/.test(seq ?? '')) return null
  return { session, track, seq: Number(seq) }
}

export function isChunkHeader(value: unknown): value is ChunkHeader {
  const v = value as ChunkHeader
  return (
    !!v && v.type === 'chunk' &&
    typeof v.session === 'string' && SAFE_ID.test(v.session) &&
    typeof v.track === 'string' && SAFE_ID.test(v.track) &&
    Number.isInteger(v.seq) && v.seq >= 0 &&
    Number.isInteger(v.size) && v.size > 0 && v.size <= MAX_CHUNK &&
    typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256)
  )
}

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function sendJson(channel: RTCDataChannel | null | undefined, msg: GuestMessage | HostMessage) {
  if (channel?.readyState !== 'open') return false
  try {
    channel.send(JSON.stringify(msg))
    return true
  } catch {
    return false
  }
}

export type Wire = Pick<RTCDataChannel, 'send' | 'readyState' | 'bufferedAmount' | 'bufferedAmountLowThreshold' | 'addEventListener' | 'removeEventListener'>

// Resolves once the channel's send buffer is below `limit`, or it closes.
export function waitForDrain(channel: Wire, limit = 1024 * 1024): Promise<void> {
  if (channel.bufferedAmount < limit || channel.readyState !== 'open') return Promise.resolve()
  channel.bufferedAmountLowThreshold = limit / 2
  return new Promise((resolve) => {
    const done = () => {
      channel.removeEventListener('bufferedamountlow', done)
      channel.removeEventListener('close', done)
      resolve()
    }
    channel.addEventListener('bufferedamountlow', done)
    channel.addEventListener('close', done)
  })
}
