// Guest-side store: chunks stay here until the host acknowledges them, because
// there is no cloud copy. Uses OPFS when available so a tab crash keeps them.
export class ChunkStore {
  private memory = new Map<string, ArrayBuffer>()
  private dir: Promise<FileSystemDirectoryHandle | null>

  constructor(session: string) {
    this.dir = (async () => {
      try {
        const root = await navigator.storage.getDirectory()
        return await root.getDirectoryHandle(`rundown-local-${session}`, { create: true })
      } catch {
        return null
      }
    })()
  }

  async put(key: string, bytes: ArrayBuffer) {
    const dir = await this.dir
    if (!dir) return void this.memory.set(key, bytes)
    const handle = await dir.getFileHandle(key, { create: true })
    const writable = await handle.createWritable()
    await writable.write(bytes)
    await writable.close()
  }

  async get(key: string): Promise<ArrayBuffer | null> {
    const dir = await this.dir
    if (!dir) return this.memory.get(key) ?? null
    try {
      return await (await (await dir.getFileHandle(key)).getFile()).arrayBuffer()
    } catch {
      return null
    }
  }

  async delete(key: string) {
    const dir = await this.dir
    if (!dir) return void this.memory.delete(key)
    await dir.removeEntry(key).catch(() => {})
  }
}
