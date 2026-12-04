import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const createTestnet = require('hyperdht/testnet')
const { P2P } = require('../electron/p2p.cjs')

const cleanup = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()()
})

function events() {
  const log = []
  const waiters = []
  const emit = (type, ...args) => {
    log.push([type, ...args])
    for (const w of [...waiters]) if (w.match(type, ...args)) waiters.splice(waiters.indexOf(w), 1) && w.resolve(args)
  }
  const wait = (match, ms = 15000) =>
    new Promise((resolve, reject) => {
      const hit = log.find(([t, ...a]) => match(t, ...a))
      if (hit) return resolve(hit.slice(1))
      const w = { match, resolve }
      waiters.push(w)
      setTimeout(() => reject(new Error('timed out')), ms)
    })
  return { emit, wait, log }
}

async function pair() {
  const testnet = await createTestnet(3)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const dir = mkdtempSync(join(tmpdir(), 'rl-p2p-'))
  const he = events()
  const ge = events()
  const host = new P2P({ storageDir: join(dir, 'host'), bootstrap, emit: he.emit })
  const guest = new P2P({ storageDir: join(dir, 'guest'), bootstrap, emit: ge.emit })
  cleanup.push(async () => {
    await Promise.all([host.close(), guest.close()])
    await testnet.destroy()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, host, guest, he, ge }
}

describe('P2P', () => {
  it('rejects malformed room codes', async () => {
    const { guest } = await pair()
    await expect(guest.join('not a code')).rejects.toThrow(/not valid/)
  })

  it('connects by room code and carries control, media and a take', async () => {
    const { dir, host, guest, he, ge } = await pair()
    const { code, self: hostId } = await host.host('0123456789abcdef')
    const joined = await guest.join(code)
    expect(joined.host).toBe(hostId)

    const [{ id: guestId }] = await he.wait((t, e) => t === 'peer' && e.open)
    await ge.wait((t, e) => t === 'peer' && e.open && e.id === hostId)

    guest.send(hostId, { type: 'hello', name: 'Ada' })
    const [, msg] = await he.wait((t, id, m) => t === 'control' && id === guestId)
    expect(msg).toEqual({ type: 'hello', name: 'Ada' })

    host.media(null, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 42]))
    const [, frame] = await ge.wait((t) => t === 'media')
    expect([...frame].at(-1)).toBe(42)

    const first = Buffer.alloc(300 * 1024, 1)
    const { key } = await guest.openTake('g-take')
    await guest.appendTake('g-take', first)

    const target = join(dir, 'take.webm')
    await host.receiveTake('g-take', key, target)

    // A drop mid-take: the guest keeps appending, the host catches up.
    guest.drop(1500)
    const second = Buffer.alloc(100 * 1024, 2)
    const { length } = await guest.appendTake('g-take', second)
    host.finishTake('g-take', length)

    const [done] = await he.wait((t, e) => t === 'take' && e.done, 30000)
    expect(done.blocks).toBe(length)
    expect(readFileSync(target).equals(Buffer.concat([first, second]))).toBe(true)
  }, 60000)
})
