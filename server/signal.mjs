// Self-hostable signaling server. It relays SDP/ICE between the members of a
// room, hands out STUN/TURN settings and serves the built guest page. Media and
// recordings never pass through it.
import { createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT || 8787)
const HOST = process.env.HOST || '0.0.0.0'
const MAX_PEERS = Number(process.env.MAX_PEERS || 8)
const DIST = fileURLToPath(new URL('../dist/', import.meta.url))
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png'
}
const ROOM = /^[a-z0-9-]{8,64}$/
const KEY = /^[A-Za-z0-9_-]{16,128}$/
const GUEST_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'"
].join('; ')

// ICE_SERVERS: a JSON RTCIceServer[] served as-is.
// TURN_URLS + TURN_SECRET: coturn's `use-auth-secret` mode; each client that
// joins a room gets credentials that expire after TURN_TTL seconds.
const STATIC_ICE = process.env.ICE_SERVERS ? JSON.parse(process.env.ICE_SERVERS) : [{ urls: 'stun:stun.l.google.com:19302' }]
const TURN_URLS = (process.env.TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean)
const TURN_SECRET = process.env.TURN_SECRET || ''
const ROOM_TTL = Number(process.env.ROOM_TTL || 7 * 24 * 3600)
const TURN_TTL = Number(process.env.TURN_TTL || 6 * 3600)

export function iceServers(now = Date.now()) {
  if (!TURN_URLS.length || !TURN_SECRET) return STATIC_ICE
  const username = `${Math.floor(now / 1000) + TURN_TTL}:rundown-local`
  const credential = createHmac('sha1', TURN_SECRET).update(username).digest('base64')
  return [...STATIC_ICE, { urls: TURN_URLS, username, credential }]
}

const rooms = new Map()

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
}

function cleanName(value, fallback) {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) : ''
  return name || fallback
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  if (url.pathname === '/ice.json') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' })
    // TURN credentials only go to clients that joined a room (see `welcome`).
    return res.end(JSON.stringify(STATIC_ICE))
  }
  if (url.pathname === '/healthz') return res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')

  const asset = url.pathname.indexOf('/assets/')
  const isJoin = /^\/join\/[a-z0-9-]{8,64}\/?$/.test(url.pathname)
  if (asset === -1 && !isJoin) return res.writeHead(404, { 'content-type': 'text/plain' }).end('Rundown Local signaling server')

  const file = normalize(join(DIST, asset !== -1 ? url.pathname.slice(asset) : 'guest.html'))
  if (!file.startsWith(DIST)) return res.writeHead(403).end()
  try {
    const body = await readFile(file)
    const headers = {
      'content-type': TYPES[extname(file)] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': asset !== -1 ? 'public, max-age=31536000, immutable' : 'no-cache'
    }
    if (isJoin) {
      Object.assign(headers, {
        'content-security-policy': GUEST_CSP,
        'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(self), microphone=(self)',
        'x-frame-options': 'DENY'
      })
    }
    res.writeHead(200, headers).end(body)
  } catch {
    res.writeHead(404).end('Not found. Run `npm run build` first.')
  }
})

const wss = new WebSocketServer({ server: http, maxPayload: 64 * 1024 })

wss.on('connection', (ws) => {
  let room = null
  let id = null
  ws.alive = true
  ws.on('pong', () => { ws.alive = true })

  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    if (!msg || typeof msg !== 'object') return

    if (msg.type === 'join' && !room) {
      if (typeof msg.room !== 'string' || !ROOM.test(msg.room) || typeof msg.key !== 'string' || !KEY.test(msg.key)) {
        send(ws, { type: 'error', reason: 'bad-join' })
        return ws.close()
      }
      const role = msg.role === 'host' ? 'host' : 'guest'
      if (!rooms.has(msg.room)) rooms.set(msg.room, { hostKey: null, peers: new Map(), emptySince: 0 })
      const state = rooms.get(msg.room)
      if (role === 'host') {
        // The first host to open a room owns it. Ownership outlives an empty
        // room so an old invite can't be used to claim the host seat later.
        if (state.hostKey && state.hostKey !== msg.key) {
          send(ws, { type: 'error', reason: 'host-key' })
          return ws.close()
        }
        state.hostKey = msg.key
        id = 'host'
      } else {
        // A guest's id is derived from a secret kept in its browser, so a
        // reconnecting guest gets the same id and others can't claim it.
        id = 'g-' + createHash('sha256').update(`${msg.room}:${msg.key}`).digest('hex').slice(0, 16)
      }
      const previous = state.peers.get(id)
      if (!previous && state.peers.size >= MAX_PEERS) {
        send(ws, { type: 'error', reason: 'room-full' })
        return ws.close()
      }
      room = msg.room
      state.emptySince = 0
      const name = cleanName(msg.name, role === 'host' ? 'Host' : 'Guest')
      if (previous) {
        send(previous.ws, { type: 'error', reason: 'replaced' })
        previous.ws.close()
      }
      state.peers.set(id, { ws, name, role })
      const others = [...state.peers].filter(([pid]) => pid !== id).map(([pid, p]) => ({ id: pid, name: p.name, role: p.role }))
      send(ws, { type: 'welcome', id, peers: others, iceServers: iceServers() })
      for (const [pid, peer] of state.peers) if (pid !== id) send(peer.ws, { type: 'peer-joined', id, name, role })
      return
    }

    if (msg.type === 'signal' && room && typeof msg.to === 'string' && msg.data && typeof msg.data === 'object') {
      const target = rooms.get(room)?.peers.get(msg.to)
      if (target) send(target.ws, { type: 'signal', from: id, data: msg.data })
    }
  })

  ws.on('close', () => {
    const state = room && rooms.get(room)
    if (!state || state.peers.get(id)?.ws !== ws) return
    state.peers.delete(id)
    for (const peer of state.peers.values()) send(peer.ws, { type: 'peer-left', id })
    if (!state.peers.size) state.emptySince = Date.now()
  })
})

// Drop sockets that stop answering so the room learns a guest went offline.
const keepalive = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue }
    ws.alive = false
    ws.ping()
  }
  const cutoff = Date.now() - ROOM_TTL * 1000
  for (const [name, state] of rooms) {
    if (!state.peers.size && (!state.hostKey || state.emptySince < cutoff)) rooms.delete(name)
  }
}, 10_000)
wss.on('close', () => clearInterval(keepalive))

http.listen(PORT, HOST, () => console.log(`Rundown Local signaling on http://localhost:${PORT} (guest page at /join/<room>)`))
