/// <reference types="vite/client" />

type EpisodeResult = { file: string; stems: string[]; duration: number; dir: string }
type TakeProgress = { track: string; blocks?: number; bytes?: number; done?: boolean; error?: string }

interface P2PApi {
  host: (roomId: string) => Promise<{ self: string; code: string }>
  join: (code: string) => Promise<{ self: string; host: string }>
  leave: () => Promise<void>
  send: (id: string, msg: unknown) => Promise<boolean>
  media: (id: string | null, frame: Uint8Array) => void
  openTake: (track: string) => Promise<{ key: string; length: number; bytes: number }>
  appendTake: (track: string, bytes: ArrayBuffer) => Promise<{ length: number; bytes: number }>
  clearTake: (track: string) => Promise<void>
  receiveTake: (session: string, track: string, key: string, file: string) => Promise<void>
  finishTake: (track: string, length: number) => Promise<void>
  drop: (ms: number) => Promise<void>
  onPeer: (cb: (e: { id: string; open: boolean }) => void) => () => void
  onControl: (cb: (id: string, msg: unknown) => void) => () => void
  onMedia: (cb: (id: string, frame: Uint8Array) => void) => () => void
  onTake: (cb: (e: TakeProgress) => void) => () => void
}

interface Window {
  rundownLocal?: {
    config: () => Promise<{ recordingsDir: string; platform: string; debug: boolean }>
    copy: (text: string) => Promise<void>
    writePart: (session: string, track: string, seq: number, sha256: string, bytes: ArrayBuffer) => Promise<{ ok: boolean; reason?: string }>
    finalize: (session: string, track: string, file: string, total: number | null) => Promise<{ chunks: number; bytes: number; complete: boolean }>
    writeManifest: (session: string, manifest: unknown) => Promise<void>
    createEpisode: (session: string, options: { layout: 'grid' | 'side-by-side' }) => Promise<EpisodeResult>
    reveal: (session?: string, file?: string) => Promise<unknown>
    onEpisodeProgress: (callback: (session: string, ratio: number) => void) => () => void
    p2p: P2PApi
  }
}

// Insertable streams (Chromium): raw frames in and out of MediaStreamTracks.
declare class MediaStreamTrackProcessor<T = VideoFrame | AudioData> {
  constructor(init: { track: MediaStreamTrack })
  readonly readable: ReadableStream<T>
}
declare class MediaStreamTrackGenerator<T = VideoFrame | AudioData> extends MediaStreamTrack {
  constructor(init: { kind: 'video' | 'audio' })
  readonly writable: WritableStream<T>
}
