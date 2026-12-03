// Peer-to-peer networking for Rundown Local, built on Holepunch's stack.
//
// - Hyperswarm finds the other computers on the room's topic and opens an
//   encrypted, hole-punched connection. There is no signaling server.
// - One Protomux channel per connection carries control messages (JSON) and
//   live media frames.
// - Each guest's take is a Hypercore. The host replicates it over the same
//   connection and writes the blocks, in order, into the take file. Hypercore
//   signs and verifies every block and resumes after a dropped connection.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const Hyperswarm = require('hyperswarm')
const Corestore = require('corestore')
const Protomux = require('protomux')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const b4a = require('b4a')
const z32 = require('z32')

const BLOCK = 256 * 1024
const MAX_FRAME = 1024 * 1024
const ROOM_ID = /^[0-9a-f]{16}$/
const HEX_KEY = /^[0-9a-f]{64}$/

const idOf = (publicKey) => b4a.toString(publicKey, 'hex').slice(0, 16)

function parseCode(code) {
  let raw
  try {
    raw = z32.decode(String(code).trim().replace(/^rl-/, ''))
  } catch {
    throw new Error('That room code is not valid.')
  }
  if (raw.length !== 40) throw new Error('That room code is not valid.')
  return { hostKey: raw.subarray(0, 32), roomId: raw.subarray(32) }
}

const topicFor = (hostKey, roomId) => crypto.hash(b4a.concat([b4a.from('rundown-local/room/v1'), hostKey, roomId]))

function parseBootstrap(value) {
  if (!value) return undefined
  return value.split(',').map((s) => {
    const [host, port] = s.trim().split(':')
    return { host, port: Number(port) }
  })
}

class P2P {
  constructor({ storageDir, bootstrap, emit }) {
    this.storageDir = storageDir
    this.bootstrap = parseBootstrap(bootstrap)
    this.emit = emit
    this.peers = new Map()
    this.takes = new Map()
    this.local = new Map()
    this.role = null
    this.topic = null
    this.hostKey = null
    this.ready = this._open()
  }

  async _open() {
    await fsp.mkdir(this.storageDir, { recursive: true })
    const file = path.join(this.storageDir, 'identity.json')
    let keyPair
    try {
      const saved = JSON.parse(await fsp.readFile(file, 'utf8'))
      keyPair = { publicKey: b4a.from(saved.publicKey, 'hex'), secretKey: b4a.from(saved.secretKey, 'hex') }
    } catch {
      keyPair = crypto.keyPair()
      await fsp.writeFile(file, JSON.stringify({ publicKey: b4a.toString(keyPair.publicKey, 'hex'), secretKey: b4a.toString(keyPair.secretKey, 'hex') }), { mode: 0o600 })
    }
    this.keyPair = keyPair
    this.id = idOf(keyPair.publicKey)
    this.store = new Corestore(path.join(this.storageDir, 'cores'))
    await this.store.ready()
    this.swarm = new Hyperswarm({ keyPair, bootstrap: this.bootstrap })
    this.swarm.on('connection', (conn) => this._onConnection(conn))
  }

  // Host: the room code is the host's public key plus a room id, so a guest
  // only ever talks to the computer that made the code.
  async host(roomId) {
    await this.ready
    if (!ROOM_ID.test(roomId)) throw new Error('Invalid room id')
    this.role = 'host'
    this.hostKey = this.keyPair.publicKey
    this.topic = topicFor(this.hostKey, b4a.from(roomId, 'hex'))
    const discovery = this.swarm.join(this.topic, { server: true, client: false })
    await discovery.flushed()
    return { self: this.id, code: z32.encode(b4a.concat([this.hostKey, b4a.from(roomId, 'hex')])) }
  }

  async join(code) {
    await this.ready
    const { hostKey, roomId } = parseCode(code)
    if (b4a.equals(hostKey, this.keyPair.publicKey)) throw new Error('This is your own room code.')
    this.role = 'guest'
    this.hostKey = hostKey
    this.topic = topicFor(hostKey, roomId)
    this.swarm.join(this.topic, { server: false, client: true })
    return { self: this.id, host: idOf(hostKey) }
  }

  _onConnection(conn) {
    // Guests accept only the host; the host accepts every guest. Guests
    // never talk to each other.
    if (!this.role || (this.role === 'guest' && !b4a.equals(conn.remotePublicKey, this.hostKey))) return conn.destroy()
    const id = idOf(conn.remotePublicKey)
    conn.on('error', () => {})
    this.store.replicate(conn)
    const mux = Protomux.from(conn)
    const peer = { id, conn, channel: null, json: null, media: null, open: false }
    const protocol = 'rundown-local/v1'
    const topic = this.topic
    // The channel id is the room topic, so only peers that know the current
    // room code can open it. The host never opens first: it only answers a
    // guest that already sent the right topic, so it reveals nothing.
    const setup = () => {
      if (peer.channel || this.topic !== topic) return
      const channel = mux.createChannel({
        protocol,
        id: topic,
        onopen: () => {
          clearTimeout(admit)
          peer.open = true
          this.emit('peer', { id, open: true })
        },
        onclose: () => {
          if (this.peers.get(id) === peer) this.peers.delete(id)
          if (peer.open) this.emit('peer', { id, open: false })
          conn.destroy()
        }
      })
      if (!channel) return
      peer.channel = channel
      peer.json = channel.addMessage({ encoding: c.json, onmessage: (msg) => msg && typeof msg === 'object' && this.emit('control', id, msg) })
      peer.media = channel.addMessage({ encoding: c.buffer, onmessage: (buf) => this.emit('media', id, buf) })
      this.peers.get(id)?.conn.destroy()
      this.peers.set(id, peer)
      channel.open()
    }
    const admit = setTimeout(() => conn.destroy(), 15_000)
    conn.on('close', () => {
      clearTimeout(admit)
      peer.channel?.close()
    })
    if (this.role === 'host') mux.pair({ protocol, id: topic }, setup)
    else setup()
  }

  send(id, msg) {
    const peer = this.peers.get(id)
    if (!peer?.open) return false
    peer.json.send(msg)
    return true
  }

  // Live frames are disposable: while a connection is backed up, frames that
  // later frames depend on still go out, the rest are dropped.
  media(id, frame) {
    if (!(frame instanceof Uint8Array) || frame.byteLength > MAX_FRAME) return
    const key = frame[0] === 1 || (frame[1] & 1) === 1
    for (const peer of id ? [this.peers.get(id)] : this.peers.values()) {
      if (!peer?.open) continue
      if (!key && !peer.channel.drained) continue
      peer.media.send(frame)
    }
  }

  // Guest: a take is a Hypercore named after its track.
  async openTake(track) {
    await this.ready
    let core = this.local.get(track)
    if (!core) {
      core = this.store.get({ name: `take-${track}` })
      await core.ready()
      this.local.set(track, core)
    }
    return { key: b4a.toString(core.key, 'hex'), length: core.length, bytes: core.byteLength }
  }

  async appendTake(track, bytes) {
    const core = this.local.get(track)
    if (!core) throw new Error('Take is not open')
    const buf = b4a.from(bytes)
    const blocks = []
    for (let i = 0; i < buf.length; i += BLOCK) blocks.push(buf.subarray(i, i + BLOCK))
    if (blocks.length) await core.append(blocks)
    return { length: core.length, bytes: core.byteLength }
  }

  // Frees the guest's copy once the host has saved the take.
  async clearTake(track) {
    const core = this.local.get(track) || this.store.get({ name: `take-${track}` })
    await core.ready()
    if (core.length) await core.clear(0, core.length)
    this.local.delete(track)
    await core.close()
  }

  // Host: replicate a guest's take and write it, block by block, to `target`.
  async receiveTake(track, key, target) {
    await this.ready
    if (!HEX_KEY.test(key)) throw new Error('Invalid take key')
    if (this.takes.has(track)) return
    const core = this.store.get({ key: b4a.from(key, 'hex') })
    await core.ready()
    core.download({ start: 0, end: -1 })
    const take = { core, target, written: 0, bytes: 0, expected: null, wake: null, lastEmit: 0, closed: false }
    this.takes.set(track, take)
    void this._pump(track, take).catch((err) => {
      if (!take.closed) this.emit('take', { track, error: err.message })
    })
  }

  finishTake(track, length) {
    const take = this.takes.get(track)
    if (!take || !Number.isInteger(length) || length < 0) return
    take.expected = length
    take.wake?.()
  }

  async _pump(track, take) {
    const part = `${take.target}.part`
    const out = fs.createWriteStream(part)
    let failed = null
    out.on('error', (err) => (failed = err))
    const closed = new Promise((resolve) => out.once('close', resolve))
    const write = (buf) => new Promise((resolve, reject) => out.write(buf, (err) => (err ? reject(err) : resolve())))
    const progress = (force) => {
      const t = Date.now()
      if (!force && t - take.lastEmit < 250) return
      take.lastEmit = t
      this.emit('take', { track, blocks: take.written, bytes: take.bytes })
    }
    while (!take.closed) {
      if (take.expected !== null && take.written >= take.expected) break
      if (take.written >= take.core.length) {
        await new Promise((resolve) => {
          take.wake = resolve
          take.core.once('append', resolve)
        })
        take.wake = null
        continue
      }
      const block = await take.core.get(take.written)
      if (take.closed) break
      await write(block)
      take.written++
      take.bytes += block.byteLength
      progress(false)
    }
    // 'close' comes after any write or close error, so a failed file is never reported saved.
    out.end()
    await closed
    if (failed) throw failed
    if (take.closed) return
    await fsp.rename(part, take.target)
    this.emit('take', { track, blocks: take.written, bytes: take.bytes, done: true })
    // The file is the copy that matters; free the replicated blocks.
    if (take.core.length) await take.core.clear(0, take.core.length).catch(() => {})
    await take.core.close().catch(() => {})
  }

  // Test hook: cut every connection and stop looking for `ms`.
  drop(ms) {
    if (!this.topic) return
    const topic = this.topic
    void this.swarm.leave(topic)
    for (const peer of this.peers.values()) peer.conn.destroy()
    setTimeout(() => {
      if (this.topic === topic) this.swarm.join(topic, { server: this.role === 'host', client: this.role === 'guest' })
    }, ms)
  }

  async leave() {
    if (this.topic) await this.swarm.leave(this.topic).catch(() => {})
    this.topic = null
    this.role = null
    for (const peer of this.peers.values()) peer.conn.destroy()
    for (const take of this.takes.values()) {
      take.closed = true
      take.wake?.()
    }
    this.takes.clear()
  }

  async close() {
    await this.leave()
    await this.swarm?.destroy()
    await this.store?.close()
  }
}

module.exports = { P2P, parseCode, topicFor, BLOCK }
