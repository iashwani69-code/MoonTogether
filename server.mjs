// Single-process signaling. Never log messages, credentials, candidates or room IDs.
import { createServer } from 'node:http'
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'

const {
  PORT = '3000',
  ORIGIN = process.env.RENDER_EXTERNAL_URL,
  TURN_URL,
  TURN_SECRET,
  STUN_URL = 'stun:stun.l.google.com:19302',
} = process.env
const HOUR = 3600000
const RESERVE = 15 * 60 * 1000
const root = resolve('dist')
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
}
const headers = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; img-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'microphone=(self), camera=(self), geolocation=(), display-capture=(self)',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
}
const server = createServer((req, res) => {
  const end = (code) => res.writeHead(code, headers).end()
  if (!['GET', 'HEAD'].includes(req.method)) return end(405)
  const path = req.url.split('?')[0]
  if (path === '/health') return end(204)
  const file = resolve(root, path === '/' ? 'index.html' : '.' + path)
  const type = mime[extname(file)]
  if (!type || !file.startsWith(root + sep) || path.includes('\0'))
    return end(404)
  const stat = statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile()) return end(404)
  res.writeHead(200, {
    ...headers,
    ...(path === '/compat-aac-worker.js' ? { 'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'" } : {}),
    'Content-Type': type,
    'Content-Length': stat.size,
  })
  if (req.method === 'HEAD') return res.end()
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res)
})

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 65536,
  perMessageDeflate: false,
})
const rooms = new Map()
const attempts = new Map()
function allow(map, key, max, cost = 1) {
  const now = Date.now()
  let entry = map.get(key)
  if (!entry || entry.until < now) {
    entry = { count: 0, until: now + 60000 }
    map.set(key, entry)
  }
  entry.count += cost
  return entry.count <= max
}
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy())
  const local = 'http://' + req.headers.host
  const expected =
    ORIGIN ||
    (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(local)
      ? local
      : 'https://' + req.headers.host)
  if (
    req.url.split('?')[0] !== '/signal' ||
    req.headers.origin !== expected ||
    wss.clients.size >= 2000 ||
    !allow(attempts, socket.remoteAddress, 120)
  ) {
    return socket.destroy()
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws))
})
function iceServers(created) {
  const servers = STUN_URL ? [{ urls: STUN_URL }] : []
  if (TURN_URL && TURN_SECRET) {
    const username =
      Math.floor((created + 24 * HOUR) / 1000) +
      ':' +
      randomBytes(12).toString('hex')
    const credential = createHmac('sha1', TURN_SECRET)
      .update(username)
      .digest('base64')
    servers.push({ urls: TURN_URL.split(','), username, credential })
  }
  return servers
}
function send(ws, payload) {
  if (ws?.readyState !== WebSocket.OPEN) return
  if (ws.bufferedAmount > 262144) return ws.terminate()
  ws.send(JSON.stringify(payload))
}
function endRoom(room) {
  rooms.delete(room.key)
  for (const slot of [room.host, room.guest])
    slot?.ws?.close(4001, 'Room closed')
}
const digest = (value) => createHash('sha256').update(value).digest()
const token = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const roomToken = (value, host) => typeof value === 'string' && (token(value) || (host ? /^v2-[a-f0-9]{64}$/ : /^v2-[a-f0-9]{20}$/).test(value))
const guestKey = (value) => {
  const hashed = digest(value).toString('hex')
  return value.startsWith('v2-') ? 'v2-' + hashed.slice(0,20) : hashed
}
// Only the reserved guest can resume automatically. Once the reservation
// is released, require the host to unlock before admitting another guest.
function releaseGuest(room) {
  room.guest = undefined
  room.locked = true
  send(room.host.ws, { type: 'departed' })
}
function start(room) {
  if (!room.host.ws || !room.guest?.ws) return
  room.generation++
  for (const slot of [room.host, room.guest]) {
    send(slot.ws, {
      type: 'start',
      generation: room.generation,
      // Reuse credentials across ICE retries. They expire with the room.
      iceServers: (slot.iceServers ??= iceServers(room.created)),
    })
  }
}
wss.on('connection', (ws) => {
  let room, role, other
  const rate = new Map()
  const timeout = setTimeout(() => ws.terminate(), 10000)
  const deny = () =>
    ws.close(4003, 'Invalid invitation or PIN, room unavailable or locked')
  ws.alive = true
  ws.on('pong', () => {
    ws.alive = true
  })
  ws.on('error', () => ws.terminate())
  ws.on('message', (data, binary) => {
    if (ws.readyState !== WebSocket.OPEN) return
    if (
      binary ||
      !allow(rate, 'signal', 600) ||
      !allow(rate, 'bytes', 1024 * 1024, data.length)
    )
      return ws.close(4008, 'Signal limit reached')
    let m
    try {
      m = JSON.parse(data.toString())
    } catch {
      return deny()
    }
    if (!m || typeof m.type !== 'string') return deny()
    if (!room) {
      const recovering = m.type === 'resume'
      if ((!recovering && m.type !== 'join') || typeof m.host !== 'boolean' ||
          !roomToken(m.token, !recovering && m.host) || !token(m.resume)) return deny()
      const key = !recovering && m.host ? guestKey(m.token) : m.token
      const now = Date.now()
      let target = rooms.get(key)
      if (target && (target.host.expires <= now || now - target.created >= 24 * HOUR)) {
        endRoom(target)
        return deny()
      }
      if (target?.guest?.expires <= now) releaseGuest(target)
      role = m.host ? 'host' : 'guest'
      other = m.host ? 'guest' : 'host'
      const slot = target?.[role]
      const resume = digest(m.resume)
      if ((recovering && !slot) || (slot && !timingSafeEqual(slot.resume, resume))) return deny()
      if (!recovering && (typeof m.pin !== 'string' || m.pin.length < 4 ||
          m.pin.length > 64 || /[\u0000-\u001f\u007f]/.test(m.pin))) return deny()
      const pin = recovering ? undefined : digest(key + m.pin)
      if (!target) {
        if (!m.host || recovering || rooms.size >= 1000) return deny()
        target = { key, pin, created: now, locked: false, failures: new Map(), generation: 0 }
        rooms.set(key, target)
      }
      if (
        !m.host &&
        !slot &&
        (target.locked ||
          now - target.created > 6 * HOUR ||
          !allow(target.failures, 'pin', 5))
      )
        return deny()
      if (!recovering && !timingSafeEqual(target.pin, pin)) return deny()
      clearTimeout(timeout)
      room = target
      room[role] = { ws, resume, iceServers: slot?.iceServers }
      slot?.ws?.close(4001, 'Session replaced')
      send(ws, { type: 'joined', locked: room.locked, canResume: true })
      start(room)
      return
    }
    if (room[role]?.ws !== ws || !rooms.has(room.key)) return
    if (m.type === 'probe') return send(ws, { type: 'alive' })
    if (m.type === 'leave') {
      if (role === 'host') endRoom(room)
      else {
        releaseGuest(room)
        ws.close(1000)
      }
    } else if (
      m.type === 'lock' &&
      role === 'host' &&
      typeof m.value === 'boolean'
    ) {
      room.locked = m.value
    } else if (m.generation === room.generation) {
      if (m.type === 'restart') {
        if (!allow(rate, 'restart', 10))
          return ws.close(4008, 'Restart limit reached')
        start(room)
      }
      if (
        m.type === 'ice' &&
        typeof m.candidate?.candidate === 'string' &&
        m.candidate.candidate.length < 4096
      ) {
        // Only relay RTCIceCandidateInit scalars, never arbitrary nested data.
        const { candidate, sdpMid, sdpMLineIndex, usernameFragment } =
          m.candidate
        if (
          (sdpMid != null &&
            (typeof sdpMid !== 'string' || sdpMid.length > 256)) ||
          (sdpMLineIndex != null &&
            (!Number.isInteger(sdpMLineIndex) ||
              sdpMLineIndex < 0 ||
              sdpMLineIndex > 65535)) ||
          (usernameFragment != null &&
            (typeof usernameFragment !== 'string' ||
              usernameFragment.length > 256))
        )
          return deny()
        send(room[other]?.ws, {
          type: 'ice',
          generation: room.generation,
          candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment },
        })
      }
      if (
        m.type === (role === 'host' ? 'offer' : 'answer') &&
        typeof m.sdp === 'string' &&
        room[role].sentSdp !== room.generation
      ) {
        room[role].sentSdp = room.generation
        send(room[other]?.ws, {
          type: m.type,
          generation: room.generation,
          sdp: m.sdp,
        })
      }
    }
  })
  ws.on('close', () => {
    clearTimeout(timeout)
    if (room?.[role]?.ws !== ws) return
    room[role].ws = null
    room[role].expires = Date.now() + RESERVE
    send(room[other]?.ws, { type: 'away' })
  })
})
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) ws.terminate()
    else {
      ws.alive = false
      ws.ping()
    }
  }
}, 20000).unref()
setInterval(() => {
  const now = Date.now()
  for (const [ip, item] of attempts) if (item.until < now) attempts.delete(ip)
  for (const room of rooms.values()) {
    if (room.host.expires <= now || now - room.created >= 24 * HOUR)
      endRoom(room)
    else if (room.guest?.expires <= now) releaseGuest(room)
  }
}, 5000).unref()
server.listen(Number(PORT), process.env.BIND_ADDR)
