// Control messages between the host and each guest, sent as JSON on the
// Protomux channel of their Hyperswarm connection.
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
  // Hypercore key of a guest's take (hex). The host replicates it.
  coreKey?: string
  endedAtHost?: number
  // Number of Hypercore blocks in the finished take.
  blocks?: number
}

export type GuestMessage =
  | { type: 'hello'; name: string; tracks: TrackMeta[] }
  | { type: 'ping'; t0: number }
  | { type: 'keyframe' }
  | { type: 'track'; meta: TrackMeta }
  | { type: 'status'; session: string; track: string; recordedBytes: number }
  | { type: 'track-end'; session: string; track: string; blocks: number; endedAtHost: number; lost?: number }

export type HostMessage =
  | { type: 'hello'; name: string }
  | { type: 'pong'; t0: number; t1: number }
  | { type: 'keyframe' }
  | { type: 'state'; recording: { session: string; since: number } | null }
  | { type: 'record-start'; session: string; hostAt: number }
  | { type: 'record-stop'; session: string }
  | { type: 'received'; track: string; bytes: number }
  | { type: 'saved'; track: string; bytes: number }

export function randomId(bytes = 16) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
