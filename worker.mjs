// Cloudflare Worker + hibernating Durable Object signaling. Media stays peer-to-peer.
// Only a hash of the invitation is used for routing; credentials remain in WebSocket messages.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { DurableObject } from 'cloudflare:workers'
import { configured as tigrisConfigured, uploadLink, downloadLink, tigrisHead, tigrisDelete } from './tigris-cloud.mjs'
import { CHUNK, MAX_CLOUD_BYTES, validManifest, partSize, partKey, readPart, movieResponse, parseRange, cloudControl, fastStart, json, fail } from './cloud-media.mjs'

const HOUR = 3600000
const RESERVE = 15 * 60 * 1000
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
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://moontogether-private-5274.t3.storage.dev; media-src 'self' blob:; img-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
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
    if (url.pathname === '/cloud') {
      const route = url.searchParams.get('room')
      if (!token(route)) return response(403)
      return env.ROOMS.get(env.ROOMS.idFromName(route)).fetch(request)
    }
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
    this.cloudWaiters = new Set()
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
      if(this.room.closed)limits.push(this.room.cleanupAfter)
      else {
        limits.push(this.room.created + 24 * HOUR)
        for (const role of ['host','guest']) if (this.room[role]?.expires) limits.push(this.room[role].expires)
      }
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
    if(this.room?.closed){
      if(this.room.cleanupAfter<=now)await this.finishCloudCleanup()
      return
    }
    if (this.room && (this.room.created + 24 * HOUR <= now || this.room.host?.expires <= now)) {
      await this.endRoom()
    } else if (this.room?.guest?.expires <= now) {
      await this.releaseGuest()
    }
  }
  async fetch(request) {
    return this.serial(async () => {
      const url = new URL(request.url)
      // This internal hostname is never reachable through the public gateway.
      if (url.origin === 'https://internal.moon' && url.pathname === '/budget') return this.budget(request)
      await this.expire()
      const route = url.searchParams.get('room')
      if (url.pathname === '/cloud') return this.cloud(request, url, route)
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
  cloudConfigured() { return this.env.CLOUD_UPLOAD_ENABLED === 'true' && (!!this.env.CLOUD_MEDIA || (tigrisConfigured(this.env)&&token(this.env.CLOUD_HOST_CODE_HASH))) }
  cloudDirect() { return !this.env.CLOUD_MEDIA && tigrisConfigured(this.env) }
  quota(payload) {
    return this.env.ROOMS.get(this.env.ROOMS.idFromName('internal-cloud-budget-v1')).fetch('https://internal.moon/budget',{method:'POST',body:JSON.stringify(payload)})
  }
  async budget(request) {
    if(request.method!=='POST')return fail(405)
    const m=await request.json(), month=new Date().toISOString().slice(0,7)
    const b=await this.ctx.storage.get('cloud-budget')||{month,active:{},writes:0,reads:0}
    if(b.month!==month){b.month=month;b.writes=0;b.reads=0}
    if(typeof m.id!=='string'||!token(m.id))return fail(400)
    if(m.op==='reserve'){
      if(b.active[m.id]||!validManifest(m.size,m.type)||Object.values(b.active).reduce((a,c)=>a+c,0)+m.size>MAX_CLOUD_BYTES)return fail(429)
      const writes=3*Math.ceil(m.size/CHUNK)
      if(b.writes+writes>8000)return fail(429)
      b.active[m.id]=m.size;b.writes+=writes
    }else if(m.op==='retry-write'){
      // The reservation already covers the first three upload URLs per part.
      if(!b.active[m.id]||b.writes>=8000)return fail(429)
      b.writes++
    }else if(m.op==='reads'){
      if(!b.active[m.id]||!Number.isSafeInteger(m.count)||m.count<1||b.reads+m.count>80000)return fail(429)
      b.reads+=m.count
    }else if(m.op==='release'){delete b.active[m.id]}
    else return fail(400)
    await this.ctx.storage.put('cloud-budget',b)
    return json({ok:true})
  }
  async cloud(request,url,route) {
    if(!this.cloudConfigured())return fail(503)
    const room=this.room, action=url.searchParams.get('action'), auth=request.headers.get('Authorization')?.replace(/^Bearer /,'')
    if(!room||room.closed||!token(route))return fail(403)
    const role=auth&&token(auth)&&['host','guest'].find(r=>room[r]?.id&&equal(room[r]?.resume,digest(auth)))
    const store=this.env.CLOUD_MEDIA
    if(action==='read'||action==='part'){
      const key=url.searchParams.get('access'), readRole=token(key)&&['host','guest'].find(r=>room[r]?.id&&room[r]?.cloudRead&&equal(room[r].cloudRead,digest(key)))
      if(!readRole||!(room.cloud?.complete||room.cloud?.playable)||!['GET','HEAD'].includes(request.method))return fail(403)
      if(this.cloudDirect()){
        if(action!=='part'||request.method!=='GET')return fail(405)
        const index=Number(url.searchParams.get('index')),length=partSize(room.cloud,index)
        if(!length)return fail(416)
        if(index>=room.cloud.next)return fail(425)
        if(!(await this.quota({id:room.cloud.id,op:'reads',count:1})).ok)return fail(429)
        return json({url:downloadLink(this.env,partKey(room.cloud.id,index)),length})
      }
      if(action!=='read')return fail(405)
      if(request.method==='GET'){
        const bounds=parseRange(request.headers.get('Range'),room.cloud.size)
        if(bounds){const count=Math.floor(bounds[1]/CHUNK)-Math.floor(bounds[0]/CHUNK)+1;if(!(await this.quota({id:room.cloud.id,op:'reads',count})).ok)return fail(429)}
      }
      return movieResponse(request,room.cloud,store,(index,signal)=>this.waitCloudPart(room.cloud.id,index,signal))
    }
    if(role!=='host'||(request.method!=='GET'&&request.headers.get('Origin')!==url.origin))return fail(403)
    if(action==='init'&&request.method==='POST'){
      if(room.cloud)return fail(409)
      const m=await request.json().catch(()=>null)
      if(!m||!validManifest(m.size,m.type)||!token(m.fingerprint))return fail(400)
      if(this.cloudDirect()&&(typeof m.accessCode!=='string'||m.accessCode.length>128||!equal(digest(m.accessCode),this.env.CLOUD_HOST_CODE_HASH)))return fail(403)
      const id=randomBytes(32).toString('hex')
      if(!(await this.quota({id,op:'reserve',size:m.size,type:m.type})).ok)return fail(429)
      room.cloud={id,size:m.size,type:m.type,fingerprint:m.fingerprint,next:0,complete:false,direct:this.cloudDirect(),issued:0}
      await this.persist();return json({chunk:CHUNK,next:0,fingerprint:m.fingerprint,direct:room.cloud.direct})
    }
    const manifest=room.cloud
    if(!manifest)return fail(404)
    if(action==='status'&&request.method==='GET')return json({next:manifest.next,chunk:CHUNK,complete:manifest.complete,fingerprint:manifest.fingerprint,direct:manifest.direct})
    if(action==='upload-url'&&request.method==='POST'&&this.cloudDirect()){
      const index=Number(url.searchParams.get('index')),length=partSize(manifest,index)
      if(manifest.complete||index!==manifest.next||!length)return fail(429)
      if(manifest.issued>=3&&!(await this.quota({id:manifest.id,op:'retry-write'})).ok)return fail(429)
      manifest.issued++;manifest.lastIssuedAt=Date.now();await this.persist()
      return json({url:uploadLink(this.env,partKey(manifest.id,index),length)})
    }
    if(action==='commit'&&request.method==='POST'&&this.cloudDirect()){
      const index=Number(url.searchParams.get('index')),length=partSize(manifest,index)
      if(manifest.complete||index!==manifest.next||!length||!manifest.issued)return fail(409)
      if(!(await this.quota({id:manifest.id,op:'reads',count:1})).ok)return fail(429)
      const object=await tigrisHead(this.env,partKey(manifest.id,index))
      if(!object.ok||Number(object.headers.get('Content-Length'))!==length)return fail(409)
      let early=false
      if(index===0&&manifest.type==='video/mp4'){
        if(!(await this.quota({id:manifest.id,op:'reads',count:1})).ok)return fail(429)
        const part=await fetch(downloadLink(this.env,partKey(manifest.id,index)))
        if(part.ok)early=fastStart(new Uint8Array(await part.arrayBuffer()))
      }
      manifest.next++;manifest.issued=0;if(early)manifest.playable=true
      await this.persist();if(early)await this.publishCloud();return json({next:manifest.next})
    }
    if(action==='chunk'&&request.method==='PUT'&&!this.cloudDirect()){
      const index=Number(url.searchParams.get('index'))
      if(manifest.complete||index!==manifest.next)return fail(409)
      const expected=partSize(manifest,index), data=await readPart(request,expected)
      if(!data)return fail(400)
      await store.put(partKey(manifest.id,index),data)
      manifest.next++;const early=index===0&&manifest.type==='video/mp4'&&fastStart(data);if(early)manifest.playable=true;await this.persist();for(const notify of this.cloudWaiters)notify();if(early)await this.publishCloud();return json({next:manifest.next})
    }
    if(action==='finish'&&request.method==='POST'){
      if(manifest.next!==Math.ceil(manifest.size/CHUNK))return fail(409)
      manifest.complete=true;await this.persist();if(!manifest.playable)await this.publishCloud();else for(const role of ['host','guest'])send(this.socket(role),{type:'cloud-complete'});return json({ok:true})
    }
    return fail(405)
  }
  async waitCloudPart(id,index,signal) {
    const available=()=>!this.room?.closed&&this.room?.cloud?.id===id&&this.room.cloud.next>index
    if(available())return
    if(signal.aborted||this.room?.cloud?.id!==id)throw Error('Cloud room closed')
    await new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);this.cloudWaiters.delete(check);signal.removeEventListener('abort',abort)}
      const abort=()=>{cleanup();reject(Error('Cloud read interrupted'))}
      const check=()=>{if(available()){cleanup();resolve()}else if(this.room?.closed||this.room?.cloud?.id!==id)abort()}
      const timer=setTimeout(abort,120000)
      this.cloudWaiters.add(check);signal.addEventListener('abort',abort,{once:true});check()
    })
  }
  async publishCloud(onlyRole) {
    if(!(this.room?.cloud?.complete||this.room?.cloud?.playable))return
    for(const role of onlyRole?[onlyRole]:['host','guest']){
      const slot=this.room[role], ws=this.socket(role)
      if(!slot||!ws)continue
      const read=randomBytes(32).toString('hex');slot.cloudRead=digest(read)
      send(ws,{type:'cloud-ready',access:read,size:this.room.cloud.size,mediaType:this.room.cloud.type,direct:this.room.cloud.direct,complete:this.room.cloud.complete})
    }
    await this.persist()
  }
  async clearCloud() {
    const manifest=this.room?.cloud
    if(!manifest)return true
    // Preserve the global reservation until confirmed deletion, even if uploads are disabled.
    try {
      const keys=Array.from({length:Math.ceil(manifest.size/CHUNK)},(_,i)=>partKey(manifest.id,i))
      if(manifest.direct)await tigrisDelete(this.env,keys)
      else await this.env.CLOUD_MEDIA.delete(keys)
      return (await this.quota({id:manifest.id,op:'release'})).ok
    } catch { return false }
  }
  async finishCloudCleanup() {
    if(await this.clearCloud())this.room=undefined
    else this.room.cleanupAfter=Date.now()+10*60000
    await this.persist()
    await this.schedule()
  }
  async endRoom() {
    const ids = [this.room?.host?.id, this.room?.guest?.id]
    if(!this.room)return
    // Revoke room access immediately, but retain quota and objects until all signed PUTs
    // have expired. Otherwise a valid old PUT could recreate a deleted object.
    this.room.closed=true
    this.room.cleanupAfter=Math.max(Date.now(),(this.room.cloud?.lastIssuedAt||0)+130000)
    await this.persist()
    for(const notify of this.cloudWaiters)notify()
    if(this.room.cleanupAfter<=Date.now())await this.finishCloudCleanup()
    else await this.schedule()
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
        // Recovery only authenticates an existing seat. It cannot create a
        // room, claim a vacant guest slot or change a password.
        const recovering = m.type === 'resume'
        if (a.joinBy <= Date.now() || (!recovering && m.type !== 'join') ||
            typeof m.host !== 'boolean' || !roomToken(m.token, !recovering && m.host) ||
            !token(m.resume) || !equal(routeOf(m.token, !recovering && m.host), a.route))
          return close(ws, 4003, denyText)
        const role = m.host ? 'host' : 'guest', slot = this.room?.[role]
        const resume = digest(m.resume)
        if (this.room?.closed || (recovering && !slot) || (slot && !equal(slot.resume, resume)))
          return close(ws, 4003, denyText)
        if (!recovering && (typeof m.pin !== 'string' || m.pin.length < 4 ||
            m.pin.length > 64 || /[\u0000-\u001f\u007f]/.test(m.pin)))
          return close(ws, 4003, denyText)
        const pin = recovering ? undefined : digest((m.host ? guestKey(m.token) : m.token) + m.pin)
        if (!this.room) {
          if (!m.host || recovering) return close(ws, 4003, denyText)
          this.room = { pin, created: Date.now(), locked: false, failures: {}, generation: 0 }
        }
        if (!m.host && !slot) {
          if (this.room.locked || Date.now() - this.room.created > 6 * HOUR) return close(ws, 4003, denyText)
          const allowed = allowance(this.room.failures, 'pin', 5)
          await this.persist()
          if (!allowed) return close(ws, 4003, denyText)
        }
        if (!recovering && !equal(this.room.pin, pin)) return close(ws, 4003, denyText)
        this.room[role] = { id: a.id, resume, iceServers: slot?.iceServers }
        a.role = role
        ws.serializeAttachment(a)
        await this.persist()
        const old = this.session(slot?.id)
        if (old && old !== ws) close(old, 4001, 'Session replaced')
        send(ws, {
          type: 'joined', locked: this.room.locked, canResume: true,
          cloud: this.cloudConfigured(), cloudRestricted: this.cloudConfigured() && this.cloudDirect(),
          uploadPending: m.host && !!this.room.cloud && !this.room.cloud.complete,
        })
        await this.publishCloud(role)
        await this.start()
        await this.schedule()
        return
      }
      const role = a.role, other = role === 'host' ? 'guest' : 'host'
      const room = this.room
      if (!room || room.closed || room[role]?.id !== a.id) return close(ws, 4001, 'Room closed')
      if (m.type === 'probe') return send(ws, { type: 'alive' })
      if (m.type === 'leave') {
        if (role === 'host') await this.endRoom()
        else { await this.releaseGuest(); close(ws, 1000, 'Left') }
        await this.schedule()
      } else if (m.type === 'lock' && role === 'host' && typeof m.value === 'boolean') {
        room.locked = m.value
        await this.persist()
      } else if (m.type === 'cloud-control' && (room.cloud?.complete||room.cloud?.playable)) {
        const payload=cloudControl(m.payload,role==='host')
        if(payload)send(this.socket(other),{type:'cloud-control',payload})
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
    if (a?.role && !this.room?.closed && this.room?.[a.role]?.id === a.id) {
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
