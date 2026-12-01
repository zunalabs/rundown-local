// Control messages sent as JSON strings over the "takes" data channel.
// Chunk bytes follow a `chunk` header as binary pieces on the same ordered channel.
export const PIECE_SIZE = 64 * 1024

export type Control =
  | { type: 'hello'; name: string }
  | { type: 'ping'; t0: number }
  | { type: 'pong'; t0: number; t1: number }
  | { type: 'record-start'; session: string; hostAt: number }
  | { type: 'record-stop' }
  | { type: 'track'; track: string; mimeType: string; startedAtHost: number }
  | { type: 'chunk'; track: string; seq: number; size: number; sha256: string }
  | { type: 'track-end'; track: string; chunks: number }
  | { type: 'ack'; track: string; seq: number }

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function sendControl(channel: RTCDataChannel, msg: Control) {
  channel.send(JSON.stringify(msg))
}

export function waitForDrain(channel: RTCDataChannel, limit = 1024 * 1024): Promise<void> {
  if (channel.bufferedAmount < limit) return Promise.resolve()
  channel.bufferedAmountLowThreshold = limit / 2
  return new Promise((resolve) => {
    channel.addEventListener('bufferedamountlow', () => resolve(), { once: true })
  })
}
