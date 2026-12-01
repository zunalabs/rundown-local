// Minimal self-hostable signaling server. It only relays SDP/ICE between the
// host and guests of a room and serves the built guest page; media and
// recordings never pass through it.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT || 8787)
const DIST = fileURLToPath(new URL('../dist/', import.meta.url))
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const ICE_SERVERS = process.env.ICE_SERVERS
  ? JSON.parse(process.env.ICE_SERVERS)
  : [{ urls: 'stun:stun.l.google.com:19302' }]
const rooms = new Map()

const http = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname === '/ice.json') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
    return res.end(JSON.stringify(ICE_SERVERS))
  }
  const asset = url.pathname.indexOf('/assets/')
  const path = asset !== -1 ? url.pathname.slice(asset) : 'guest.html'
  const file = normalize(join(DIST, path))
  if (!file.startsWith(DIST)) return res.writeHead(403).end()
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end('Not found')
  }
})

const wss = new WebSocketServer({ server: http, maxPayload: 256 * 1024 })

wss.on('connection', (ws) => {
  let room = null
  let id = null

  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(raw) } catch { return }

    if (msg.type === 'join' && typeof msg.room === 'string' && /^[a-z0-9-]{8,64}$/.test(msg.room)) {
      room = msg.room
      id = msg.role === 'host' ? 'host' : `guest-${Math.random().toString(36).slice(2, 8)}`
      if (!rooms.has(room)) rooms.set(room, new Map())
      const peers = rooms.get(room)
      peers.get(id)?.close()
      peers.set(id, ws)
      ws.send(JSON.stringify({ type: 'welcome', id, peers: [...peers.keys()].filter((p) => p !== id) }))
      for (const [pid, peer] of peers) if (pid !== id) peer.send(JSON.stringify({ type: 'peer-joined', id, name: msg.name }))
      return
    }

    if (msg.type === 'signal' && room && typeof msg.to === 'string') {
      rooms.get(room)?.get(msg.to)?.send(JSON.stringify({ type: 'signal', from: id, data: msg.data }))
    }
  })

  ws.on('close', () => {
    const peers = room && rooms.get(room)
    if (!peers || peers.get(id) !== ws) return
    peers.delete(id)
    for (const peer of peers.values()) peer.send(JSON.stringify({ type: 'peer-left', id }))
    if (!peers.size) rooms.delete(room)
  })
})

http.listen(PORT, () => console.log(`signaling + guest page on http://localhost:${PORT}`))
