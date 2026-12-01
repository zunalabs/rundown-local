/// <reference types="vite/client" />

type EpisodeResult = { file: string; stems: string[]; duration: number; dir: string }

interface Window {
  rundownLocal?: {
    config: () => Promise<{ signalUrl: string; recordingsDir: string; platform: string }>
    copy: (text: string) => Promise<void>
    writePart: (session: string, track: string, seq: number, sha256: string, bytes: ArrayBuffer) => Promise<{ ok: boolean; reason?: string }>
    listParts: (session: string, track: string) => Promise<number[]>
    finalize: (session: string, track: string, file: string, total: number | null) => Promise<{ chunks: number; bytes: number; complete: boolean }>
    writeManifest: (session: string, manifest: unknown) => Promise<void>
    readManifest: (session: string) => Promise<unknown>
    createEpisode: (session: string, options: { layout: 'grid' | 'side-by-side' }) => Promise<EpisodeResult>
    reveal: (session?: string, file?: string) => Promise<unknown>
    onEpisodeProgress: (callback: (session: string, ratio: number) => void) => () => void
  }
}
