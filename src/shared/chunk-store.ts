// Guest-side store: chunks stay here until the host acknowledges them, because
// there is no cloud copy. Uses the origin private file system (OPFS) when the
// browser supports writing to it, so a closed or crashed tab keeps them.
export class ChunkStore {
  private memory = new Map<string, ArrayBuffer>()
  private dir: Promise<FileSystemDirectoryHandle | null>

  constructor(readonly name: string) {
    this.dir = (async () => {
      try {
        const root = await navigator.storage.getDirectory()
        const dir = await root.getDirectoryHandle(`rundown-local-${name}`, { create: true })
        const probe = await dir.getFileHandle('.probe', { create: true })
        if (typeof probe.createWritable !== 'function') return null
        void navigator.storage.persist?.().catch(() => false)
        return dir
      } catch {
        return null
      }
    })()
  }

  async persistent() {
    return (await this.dir) !== null
  }

  // Chunks held only in memory: closing the tab loses them.
  get volatile() {
    return this.memory.size
  }

  async put(key: string, bytes: ArrayBuffer) {
    const dir = await this.dir
    if (!dir) return void this.memory.set(key, bytes)
    try {
      const handle = await dir.getFileHandle(key, { create: true })
      const writable = await handle.createWritable()
      await writable.write(bytes)
      await writable.close()
      this.memory.delete(key)
    } catch (err) {
      // Disk full or revoked: keep the chunk in memory so it still reaches the host.
      console.warn('chunk store write failed, keeping in memory', err)
      this.memory.set(key, bytes)
    }
  }

  async get(key: string): Promise<ArrayBuffer | null> {
    const dir = await this.dir
    if (!dir || this.memory.has(key)) return this.memory.get(key) ?? null
    try {
      return await (await (await dir.getFileHandle(key)).getFile()).arrayBuffer()
    } catch {
      return null
    }
  }

  async delete(key: string) {
    const dir = await this.dir
    this.memory.delete(key)
    if (dir) await dir.removeEntry(key).catch(() => {})
  }

  async keys(): Promise<string[]> {
    const dir = await this.dir
    if (!dir) return [...this.memory.keys()]
    const out = new Set(this.memory.keys())
    for await (const key of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) if (!key.startsWith('.')) out.add(key)
    return [...out].sort()
  }
}
