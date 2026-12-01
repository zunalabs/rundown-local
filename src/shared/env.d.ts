/// <reference types="vite/client" />

interface Window {
  rundownLocal?: {
    copy: (text: string) => Promise<void>
    writeChunk: (session: string, file: string, bytes: ArrayBuffer) => Promise<void>
    writeFile: (session: string, file: string, text: string) => Promise<void>
    openRecordings: () => Promise<string>
  }
}
