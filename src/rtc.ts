type Options = {
  token: string
  host: boolean
  pin: string
  resume: string
  recovering: boolean
  joined: (invitation: string, pending: boolean, locked: boolean) => void
  status: (message: string) => void
  ready: (
    control: RTCDataChannel,
    media: RTCDataChannel,
    pc: RTCPeerConnection,
  ) => void
  track: (track: MediaStreamTrack) => void
  disconnected: () => void
  ended: (locked: boolean) => void
  cloudAvailable?: (available: boolean, restricted:boolean) => void
  cloudReady?: (url: string, direct: boolean, size: number, type: string, complete: boolean) => void
  cloudComplete?: () => void
  cloudMessage?: (payload: unknown) => void
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
export const createToken = () => hex(crypto.getRandomValues(new Uint8Array(32)))
export const createHostToken = () => 'v2-' + createToken()
async function hashToken(value: string) {
  return hex(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(value),
      ),
    ),
  )
}

// Recreate an automatic password after reload without storing the PIN.
// The host's random 256-bit seat secret never goes into an invitation.
export async function generatedPassword(resume: string) {
  return 'MT-' + (await hashToken('moon-host-pin-v1:' + resume)).slice(0, 24)
}

export async function inviteToken(hostSecret: string) {
  const digest = await hashToken(hostSecret)
  return hostSecret.startsWith('v2-') ? 'v2-' + digest.slice(0,20) : digest
}

export function connect(opts: Options) {
  const { host, token, pin, resume, status } = opts
  let recovering = opts.recovering
  let joined = false
  let leaving = false
  const invitation = host && !recovering ? inviteToken(token) : Promise.resolve(token)
  const baseUrl = import.meta.env.VITE_SIGNAL_URL ||
    new URL('/signal', location.href).href.replace(/^http/, 'ws')
  // Route to one Durable Object without sending the guest or host token in the URL.
  const routeUrl = (async () => {
    const url = new URL(baseUrl)
    url.searchParams.set('room', await hashToken(await invitation))
    return url.href
  })()
  let cloudMode = false
  let cloudAvailable = false
  let socket: WebSocket
  let peer: RTCPeerConnection | undefined
  let generation = 0
  let stopped = false
  let retries = 0
  let locked: boolean | undefined
  let retryTimer = 0
  let watchdog = 0
  let probeTimer = 0
  let peerAttempts = 0
  let pending: RTCIceCandidateInit[] = []

  function send(data: object) {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ ...data, generation }))
  }

  function reset() {
    window.clearTimeout(watchdog)
    pending = []
    if (peer) {
      const old = peer
      peer = undefined
      old.close()
      opts.disconnected()
    }
  }

  function restart(pc: RTCPeerConnection) {
    if (pc !== peer) return
    reset()
    // Keep the cloud movie running while retrying calls and chat after a
    // brief network loss. Bound retries on networks without a direct path.
    if (peerAttempts >= 3) {
      status(cloudAvailable ? 'Direct connection unavailable. Private cloud is still available.' : 'Direct connection unavailable.')
      return
    }
    status(peerAttempts >= 2 ? 'Direct connection unavailable · retrying' : 'Reconnecting peers…')
    send({ type: 'restart' })
  }

  async function begin(iceServers: RTCIceServer[]) {
    reset()
    peerAttempts++
    status(peerAttempts >= 3 ? 'Direct connection unavailable · retrying' : 'Connecting peers…')
    let pc: RTCPeerConnection
    try {
      pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' })
    } catch {
      status(cloudAvailable ? 'Direct connection unavailable. Private cloud is still available.' : 'Direct connection unavailable.')
      return
    }
    peer = pc
    watchdog = window.setTimeout(() => restart(pc), 30000)
    pc.onicecandidate = ({ candidate }) => {
      if (pc === peer && candidate) send({ type: 'ice', candidate })
    }
    pc.ontrack = (event) => {
      if (pc === peer) opts.track(event.track)
    }
    pc.onconnectionstatechange = () => {
      if (pc !== peer) return
      if (pc.connectionState === 'failed') restart(pc)
      if (pc.connectionState === 'disconnected') {
        window.setTimeout(() => {
          if (pc.connectionState === 'disconnected') restart(pc)
        }, 4500)
      }
    }
    const control = pc.createDataChannel('control', {
      negotiated: true,
      id: 0,
      ordered: true,
    })
    const media = pc.createDataChannel('media', {
      negotiated: true,
      id: 1,
      ordered: true,
    })
    let opened = false
    for (const dc of [control, media]) {
      dc.onclose = () => restart(pc)
      dc.onopen = () => {
        if (
          !opened &&
          pc === peer &&
          media.readyState === 'open' &&
          control.readyState === 'open'
        ) {
          opened = true
          window.clearTimeout(watchdog)
          peerAttempts = 0
          status('Connected')
          opts.ready(control, media, pc)
        }
      }
    }
    if (host) {
      pc.addTransceiver('audio', { direction: 'sendrecv' })
      pc.addTransceiver('video', { direction: 'sendrecv' })
      await pc.setLocalDescription(await pc.createOffer())
      if (pc === peer) send({ type: 'offer', sdp: pc.localDescription?.sdp })
    }
  }

  type Signal = {
    type: string
    locked?: boolean
    generation: number
    iceServers: RTCIceServer[]
    candidate: RTCIceCandidateInit
    sdp: string
    cloud?: boolean
    cloudRestricted?: boolean
    canResume?: boolean
    uploadPending?: boolean
    access?: string
    payload?: unknown
    direct?: boolean
    size?: number
    mediaType?: string
    complete?: boolean
  }
  async function receive(m: Signal) {
    if (m.type === 'alive' || (leaving && m.type !== 'joined')) return
    if (m.type === 'joined') {
      retries = 0
      joined = true
      if (leaving) {
        send({ type: 'leave' })
        return
      }
      // Old backends can continue using their original join protocol.
      recovering = m.canResume === true
      if (recovering) opts.joined(await invitation, m.uploadPending === true, m.locked === true)
      cloudAvailable = m.cloud === true
      opts.cloudAvailable?.(cloudAvailable, m.cloudRestricted === true)
      if (host && m.locked && locked !== true) {
        locked = true
        opts.ended(true)
      } else if (host && locked !== undefined)
        send({ type: 'lock', value: locked })
      status(host ? 'Waiting for guest' : 'Waiting for host')
      return
    }
    if (m.type === 'cloud-ready' && typeof m.access === 'string' && /^[a-f0-9]{64}$/.test(m.access)) {
      cloudMode = true
      const route = new URL(await routeUrl).searchParams.get('room')!
      const url = new URL('/cloud', location.href)
      url.searchParams.set('room',route);url.searchParams.set('action','read');url.searchParams.set('access',m.access)
      opts.cloudReady?.(url.href,m.direct===true,m.size??0,m.mediaType??'video/mp4',m.complete !== false)
      return
    }
    if (m.type === 'cloud-complete') { opts.cloudComplete?.();return }
    if (m.type === 'cloud-control') { opts.cloudMessage?.(m.payload);return }
    if (m.type === 'departed') {
      peerAttempts = 0
      reset()
      locked = true
      status('Guest left · room locked')
      opts.ended(true)
      return
    }
    if (m.type === 'away') {
      peerAttempts = 0
      reset()
      status(host ? 'Waiting for guest' : 'Waiting for host')
      return
    }
    if (m.type === 'start') {
      generation = m.generation
      await begin(m.iceServers)
      return
    }
    const pc = peer
    if (!pc || generation !== m.generation) return
    if (m.type === 'ice') {
      if (pc.remoteDescription) await pc.addIceCandidate(m.candidate)
      else pending.push(m.candidate)
    } else if (m.type === 'offer' || m.type === 'answer') {
      await pc.setRemoteDescription({ type: m.type, sdp: m.sdp })
      if (pc !== peer) return
      for (const candidate of pending.splice(0))
        await pc.addIceCandidate(candidate)
      if (!host) {
        for (const t of pc.getTransceivers()) t.direction = 'sendrecv'
        await pc.setLocalDescription(await pc.createAnswer())
        if (pc === peer) send({ type: 'answer', sdp: pc.localDescription?.sdp })
      }
    }
  }

  async function open() {
    if (stopped) return
    status('Connecting to room…')
    const url = await routeUrl
    if (stopped) return
    const ws = new WebSocket(url)
    socket = ws
    let queue = Promise.resolve()
    const key = await invitation
    ws.onopen = () => {
      if (stopped || socket !== ws) return
      send(recovering
        ? { type: 'resume', token: key, host, resume }
        : { type: 'join', token, host, pin, resume })
    }
    ws.onmessage = (e) => {
      if (socket === ws) window.clearTimeout(probeTimer)
      queue = queue
        .then(async () => {
          if (socket === ws && !stopped && ws.readyState === WebSocket.OPEN) {
            await receive(JSON.parse(e.data))
          }
        })
        .catch(() => {
          if (socket === ws && peer) restart(peer)
        })
    }
    ws.onclose = (e) => {
      if (stopped || socket !== ws) return
      window.clearTimeout(probeTimer)
      joined = false
      reset()
      if (leaving || (e.code >= 4000 && e.code !== 4008)) {
        stopped = true
        opts.ended(false)
        status(e.code === 4003 && recovering ? 'Room closed or reservation expired.' : e.reason || 'Room unavailable')
        return
      }
      status('Reconnecting to room…')
      retryTimer = window.setTimeout(
        open,
        Math.min(10000, 700 * 2 ** retries++),
      )
    }
  }
  open()
  return {
    sendCloud(payload: Record<string,unknown>) {
      if (!cloudMode || socket?.readyState !== WebSocket.OPEN) return false
      send({type:'cloud-control',payload});return true
    },
    async uploadCloud(file: File, progress: (bytes: number)=>void, signal:AbortSignal, accessCode:string) {
      const route = new URL(await routeUrl).searchParams.get('room')!
      async function request(action:string, init:RequestInit={}, index?:number) {
        const url=new URL('/cloud',location.href);url.searchParams.set('room',route);url.searchParams.set('action',action);if(index!==undefined)url.searchParams.set('index',String(index))
        return fetch(url,{...init,signal,headers:{...init.headers,Authorization:'Bearer '+resume}})
      }
      const fingerprint = hex(new Uint8Array(await crypto.subtle.digest('SHA-256',await new Blob([String(file.size),file.slice(0,65536),file.slice(Math.max(0,file.size-65536))]).arrayBuffer())))
      // Android file providers sometimes label an MP4 as generic binary.
      const type = /\.(mp4|m4v)$/i.test(file.name) ? 'video/mp4' : file.type
      let res=await request('init',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({size:file.size,type,fingerprint,accessCode})})
      if(res.status===409)res=await request('status')
      if (res.status === 403) throw Error('Check the beta code and your room connection, then retry.')
      if (res.status === 429) throw Error('Private storage or monthly quota is full. Try again later.')
      if (!res.ok) throw Error('Private upload unavailable. Check the room connection and movie format.')
      let {next,chunk,complete,fingerprint:storedFingerprint,direct}=await res.json()
      if(storedFingerprint!==fingerprint)throw Error('Resume requires the same file')
      if(complete)throw Error('A cloud movie is already ready')
      progress(Math.min(file.size, next * chunk))
      for(let i=next;i<Math.ceil(file.size/chunk);i++){
        let ok=false
        for(let attempt=0;attempt<3;attempt++){
          if (attempt) {
            await new Promise(resolve => setTimeout(resolve, 750 * attempt))
            if (signal.aborted) throw Error('Upload paused')
          }
          try{const bytes=file.slice(i*chunk,Math.min(file.size,(i+1)*chunk));let part:Response
            if(direct){const signed=await request('upload-url',{method:'POST'},i);if(!signed.ok)throw Error('Cloud upload limit reached');const {url}=await signed.json();if(new URL(url).origin!=='https://moontogether-private-5274.t3.storage.dev')throw Error('Untrusted cloud destination');await fetch(url,{method:'PUT',body:bytes,headers:{'If-None-Match':'*'},signal,referrerPolicy:'no-referrer'}).catch(e=>{if(signal.aborted)throw e});part=await request('commit',{method:'POST'},i)}else part=await request('chunk',{method:'PUT',body:bytes},i)
            if(part.ok){ok=true;break}
            if(part.status===409){const check=await request('status');if(check.ok&&(await check.json()).next===i+1){ok=true;break}}
            if(part.status<500)throw Error('Upload denied')
          }catch(e){if(signal.aborted)throw e}
        }
        if(!ok)throw Error('Upload interrupted. Retry in this room when connected.')
        progress(Math.min(file.size,(i+1)*chunk))
      }
      if(!(await request('finish',{method:'POST'})).ok)throw Error('Cloud upload not finalized')
    },
    // Navigation only releases the transport, never the server reservation.
    suspend() {
      stopped = true
      window.clearTimeout(retryTimer)
      window.clearTimeout(probeTimer)
      socket?.close()
      reset()
    },
    leave() {
      leaving = true
      if (joined && socket?.readyState === WebSocket.OPEN) send({ type: 'leave' })
      // If reconnecting, the joined handler sends leave once authenticated.
    },
    checkConnection() {
      if (stopped || !joined || !recovering || socket.readyState !== WebSocket.OPEN) return
      send({ type: 'probe' })
      window.clearTimeout(probeTimer)
      const current = socket
      probeTimer = window.setTimeout(() => current.close(), 12000)
    },
    lock(value: boolean) {
      locked = value
      send({ type: 'lock', value })
    },
  }
}
