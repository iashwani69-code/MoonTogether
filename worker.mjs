// Cloudflare Worker + hibernating Durable Object signaling. Media stays peer-to-peer.
// Only a hash of the invitation is used for routing; credentials remain in WebSocket messages.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { DurableObject } from 'cloudflare:workers'

const HOUR = 3600000
const RESERVE = 90000
const token = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const digest = value => createHash('sha256').update(value).digest('hex')
const equal = (a, b) => token(a) && token(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
const roomToken = (value, host) => typeof value === 'string' && (token(value) || (host ? /^v2-[a-f0-9]{64}$/ : /^v2-[a-f0-9]{20}$/).test(value))
const guestKey = value => {
  const hashed = digest(value)
  return value.startsWith('v2-') ? 'v2-' + hashed.slice(0,20) : hashed
}
const routeOf = (secret, host) => digest(host ? guestKey(secret) : secret)
const denyText = 'Invalid invitation or PIN, room unavailable or locked'
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; img-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(), display-capture=(self)',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
}
function response(code) { return new Response(null, { status: code, headers: securityHeaders }) }
function allowance(rate, key, max, cost = 1, now = Date.now()) {
  const old = rate[key]
  const next = old && old.until > now ? old : { count: 0, until: now + 60000 }
  next.count += cost
  rate[key] = next
  return next.count <= max
}
function send(ws, payload) {
  if (ws?.readyState !== 1) return
  try {
    if (typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > 262144) {
      ws.close(4008, 'Signal limit reached')
      return
    }
    ws.send(JSON.stringify(payload))
  } catch { /* a closed connection will be handled by the runtime */ }
}
function close(ws, code, reason) { try { ws.close(code, reason) } catch { /* already closed */ } }

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/health') return ['GET', 'HEAD'].includes(request.method) ? response(204) : response(405)
    if (url.pathname !== '/signal') return env.ASSETS.fetch(request)
    const route = url.searchParams.get('room')
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
        request.headers.get('Origin') !== url.origin || !token(route)) return response(403)
    // The opaque route is not an invitation. Each Durable Object admits only the matching signed-in room.
    return env.ROOMS.get(env.ROOMS.idFromName(route)).fetch(request)
  },
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.ctx = ctx
    this.env = env
    this.room = undefined
    this.queue = Promise.resolve()
    ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get('room')
    })
  }
  serial(fn) {
    const result = this.queue.then(fn)
    this.queue = result.catch(() => {})
    return result
  }
  sockets() { return this.ctx.getWebSockets().filter(ws => ws.readyState === 1) }
  session(id) { return id && this.sockets().find(ws => ws.deserializeAttachment()?.id === id) }
  socket(role) { return this.session(this.room?.[role]?.id) }
  async persist() {
    if (this.room) await this.ctx.storage.put('room', this.room)
    else await this.ctx.storage.delete('room')
  }
  async schedule() {
    const now = Date.now()
    const limits = this.sockets().map(ws => ws.deserializeAttachment()).filter(a => a && !a.role).map(a => a.joinBy)
    if (this.room) {
      limits.push(this.room.created + 24 * HOUR)
      for (const role of ['host','guest']) if (this.room[role]?.expires) limits.push(this.room[role].expires)
    }
    if (!limits.length) return this.ctx.storage.deleteAlarm()
    const next = Math.max(now + 100, Math.min(...limits))
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current !== next) await this.ctx.storage.setAlarm(next)
  }
  async expire() {
    const now = Date.now()
    for (const ws of this.sockets()) {
      const a = ws.deserializeAttachment()
      if (a && !a.role && a.joinBy <= now) close(ws, 4003, denyText)
    }
    if (this.room && (this.room.created + 24 * HOUR <= now || this.room.host?.expires <= now)) {
      await this.endRoom()
    } else if (this.room?.guest?.expires <= now) {
      await this.releaseGuest()
    }
  }
  async fetch(request) {
    return this.serial(async () => {
      await this.expire()
      const url = new URL(request.url), route = url.searchParams.get('room')
      if (!token(route) || request.headers.get('Origin') !== url.origin ||
          request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return response(403)
      if (this.sockets().length >= 12) return response(429)
      const [client, server] = Object.values(new WebSocketPair())
      this.ctx.acceptWebSocket(server)
      server.serializeAttachment({ id: randomBytes(16).toString('hex'), route, joinBy: Date.now() + 10000, rate: {} })
      await this.schedule()
      return new Response(null, { status: 101, webSocket: client })
    })
  }
  async endRoom() {
    const ids = [this.room?.host?.id, this.room?.guest?.id]
    this.room = undefined
    await this.persist()
    for (const id of ids) {
      const ws = this.session(id)
      if (ws) close(ws, 4001, 'Room closed')
    }
  }
  async releaseGuest() {
    if (!this.room) return
    this.room.guest = undefined
    this.room.locked = true
    await this.persist()
    send(this.socket('host'), { type: 'departed' })
  }
  iceServers() {
    // STUN is free. No default relay or automatic paid fallback.
    const servers = [{ urls: this.env.STUN_URL || 'stun:stun.cloudflare.com:3478' }]
    if (this.env.TURN_URL && this.env.TURN_SECRET && this.env.ENABLE_VERIFIED_FREE_TURN === 'true') {
      const username = Math.floor((this.room.created + 24 * HOUR) / 1000) + ':' + randomBytes(12).toString('hex')
      servers.push({ urls: this.env.TURN_URL.split(','), username, credential: createHmac('sha1', this.env.TURN_SECRET).update(username).digest('base64') })
    }
    return servers
  }
  async start() {
    const host = this.socket('host'), guest = this.socket('guest')
    if (!host || !guest) return
    this.room.generation++
    // Persist before publishing the generation, so stale offers cannot overwrite a newer session.
    for (const role of ['host','guest']) this.room[role].iceServers ??= this.iceServers()
    await this.persist()
    for (const role of ['host','guest']) send(this.socket(role), {
      type: 'start', generation: this.room.generation, iceServers: this.room[role].iceServers
    })
  }
  webSocketMessage(ws, data) {
    return this.serial(async () => {
      await this.expire()
      if (ws.readyState !== 1) return
      const a = ws.deserializeAttachment()
      if (!a) return close(ws, 4003, denyText)
      if (typeof data !== 'string' || Buffer.byteLength(data) > 65536 ||
          !allowance(a.rate, 'signal', 600) || !allowance(a.rate, 'bytes', 1024 * 1024, Buffer.byteLength(data))) {
        return close(ws, 4008, 'Signal limit reached')
      }
      ws.serializeAttachment(a)
      let m
      try { m = JSON.parse(data) } catch { return close(ws, 4003, denyText) }
      if (!m || typeof m.type !== 'string') return close(ws, 4003, denyText)
      if (!a.role) {
        if (a.joinBy <= Date.now() || m.type !== 'join' || !roomToken(m.token, m.host) || !token(m.resume) ||
            typeof m.host !== 'boolean' || typeof m.pin !== 'string' ||
            (m.pin.length < 4 || m.pin.length > 64 || /[\u0000-\u001f\u007f]/.test(m.pin)) || !equal(routeOf(m.token, m.host), a.route)) return close(ws, 4003, denyText)
        const key = m.host ? guestKey(m.token) : m.token
        const pin = digest(key + m.pin), resume = digest(m.resume)
        if (!this.room) {
          if (!m.host) return close(ws, 4003, denyText)
          this.room = { pin, created: Date.now(), locked: false, failures: {}, generation: 0 }
        }
        const role = m.host ? 'host' : 'guest', slot = this.room[role]
        if (slot && !equal(slot.resume, resume)) return close(ws, 4003, denyText)
        if (!m.host && !slot) {
          if (this.room.locked || Date.now() - this.room.created > 6 * HOUR) return close(ws, 4003, denyText)
          const allowed = allowance(this.room.failures, 'pin', 5)
          await this.persist()
          if (!allowed) return close(ws, 4003, denyText)
        }
        if (!equal(this.room.pin, pin)) return close(ws, 4003, denyText)
        this.room[role] = { id: a.id, resume, iceServers: slot?.iceServers }
        a.role = role
        ws.serializeAttachment(a)
        await this.persist()
        const old = this.session(slot?.id)
        if (old && old !== ws) close(old, 4001, 'Session replaced')
        send(ws, { type: 'joined', locked: this.room.locked })
        await this.start()
        await this.schedule()
        return
      }
      const role = a.role, other = role === 'host' ? 'guest' : 'host'
      const room = this.room
      if (!room || room[role]?.id !== a.id) return close(ws, 4001, 'Room closed')
      if (m.type === 'leave') {
        if (role === 'host') await this.endRoom()
        else { await this.releaseGuest(); close(ws, 1000, 'Left') }
        await this.schedule()
      } else if (m.type === 'lock' && role === 'host' && typeof m.value === 'boolean') {
        room.locked = m.value
        await this.persist()
      } else if (m.generation === room.generation) {
        if (m.type === 'restart') {
          if (!allowance(a.rate, 'restart', 10)) return close(ws, 4008, 'Restart limit reached')
          ws.serializeAttachment(a)
          await this.start()
        } else if (m.type === 'ice' && typeof m.candidate?.candidate === 'string' && m.candidate.candidate.length < 4096) {
          const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = m.candidate
          if ((sdpMid != null && (typeof sdpMid !== 'string' || sdpMid.length > 256)) ||
              (sdpMLineIndex != null && (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 65535)) ||
              (usernameFragment != null && (typeof usernameFragment !== 'string' || usernameFragment.length > 256))) return close(ws, 4003, denyText)
          send(this.socket(other), { type: 'ice', generation: room.generation, candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } })
        } else if (m.type === (role === 'host' ? 'offer' : 'answer') && typeof m.sdp === 'string' && room[role].sentSdp !== room.generation) {
          room[role].sentSdp = room.generation
          await this.persist()
          send(this.socket(other), { type: m.type, generation: room.generation, sdp: m.sdp })
        }
      }
    })
  }
  webSocketClose(ws) { return this.serial(async () => {
    const a = ws.deserializeAttachment()
    if (a?.role && this.room?.[a.role]?.id === a.id) {
      this.room[a.role].id = null
      this.room[a.role].expires = Date.now() + RESERVE
      await this.persist()
      send(this.socket(a.role === 'host' ? 'guest' : 'host'), { type: 'away' })
    }
    await this.schedule()
  }) }
  webSocketError(ws) { close(ws, 1011, 'Connection interrupted'); return this.webSocketClose(ws) }
  alarm() { return this.serial(async () => { await this.expire(); await this.schedule() }) }
}
