import { bindTracks } from './tracks'
import { connect, createHostToken, createToken, generatedPassword, inviteToken } from './rtc'
import { forgetRoom, rememberRoom, savedRoom, type RoomSession } from './room-session'
import { setupMedia } from './media'
import { attachCloudSource } from './cloud-client'
import { chat } from './chat'
import { calls } from './calls'
import { bindCompatibility } from './compat-ui'
import { bindGuestAudio } from './guest-audio'

export function el<T extends HTMLElement = HTMLButtonElement>(id: string) {
  return document.getElementById(id) as T
}
export const input = (id: string) => el<HTMLInputElement>(id)
let timer = 0
export function notice(s: string) {
  el('notice').textContent = s
  clearTimeout(timer)
  timer = window.setTimeout(() => (el('notice').textContent = ''), 6500)
}
const fragment = location.hash.slice(1)
let host = !fragment,
  token = fragment
const movie = el<HTMLVideoElement>('movie'),
  seek = input('seek')
bindTracks(movie, notice)
const guestAudio = bindGuestAudio(movie, () => !host)
let dc: RTCDataChannel | undefined, pc: RTCPeerConnection | undefined
let cloudActive = false, cloudPeer = false, cloudAvailable = false, cloudRestricted = false
let cloudUpload: AbortController | undefined
let cloudPlayback: AbortController | undefined
let compatControls: ReturnType<typeof bindCompatibility> | undefined
function cloudCleanup() {
  cloudPlayback?.abort()
  cloudPlayback = undefined
}
const hasControl = () => cloudActive ? cloudPeer : !!dc
let source: File | null = null,
  cleanup = () => {},
  generation = 0
let solo = false,
  playing = false,
  waiting = true,
  blocked = false,
  offset = 0,
  drift = NaN
let name = '',
  peer = 'Partner',
  revision = 0,
  applied = -1,
  lastPing = 0
const metrics: Record<string, string> = {}
function send(data: Record<string, unknown>) {
  if (cloudActive && ['hello','ping','pong','state','action','buffer'].includes(String(data.type))) return session?.sendCloud(data) ?? false
  if (dc?.readyState !== 'open' || dc.bufferedAmount > 512000) return false
  dc.send(JSON.stringify(data))
  return true
}
const messages = chat(send, () => peer),
  call = calls(send, movie)
function configureGuestUi() {
  el('joinToggle').hidden = true
  el('joinEntry').hidden = true
  el('passwordHelp').hidden = true
  input('pin').required = true
  input('pin').placeholder = 'Host password'
  el('ready').textContent = 'Waiting for movie…'
  el('countdown').hidden = true
  el('headline').textContent = 'Your movie date awaits.'
  el('intro').textContent = 'Choose a nickname to watch together.'
  el('create').textContent = 'Join room'
  for (const id of ['share', 'file', 'lock', 'compatPanel']) el(id).hidden = true
  input('hostOnly').disabled = true
}
if (!host) configureGuestUi()
const validRoomPassword = (value: string) => (value.length >= 4 && value.length <= 64 && !/[\u0000-\u001f\u007f]/.test(value))
const shortAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const guestTokenValid = (value: string) => /^(?:[a-f0-9]{64}|v2-[a-f0-9]{20})$/.test(value)
function toRoomId(hex: string) {
  if (hex.startsWith('v2-')) {
    let n = BigInt('0x' + hex.slice(3))
    let code = ''
    for (let i = 0; i < 16; i++) {
      code = shortAlphabet[Number(n & 31n)] + code
      n >>= 5n
    }
    return code.match(/.{4}/g)!.join('-')
  }
  const bytes = hex.match(/../g)!.map(part => parseInt(part, 16))
  return 'MT1-' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function parseRoomId(value: string): string {
  if (guestTokenValid(value)) return value
  const short = value.toUpperCase().replace(/[-\s]/g,'').replace(/O/g,'0').replace(/[IL]/g,'1')
  if (short.length === 16 && [...short].every(ch => shortAlphabet.includes(ch))) {
    let n = 0n
    for (const ch of short) n = (n << 5n) | BigInt(shortAlphabet.indexOf(ch))
    return 'v2-' + n.toString(16).padStart(20,'0')
  }
  if (/^MT1-[A-Za-z0-9_-]{43}$/.test(value)) {
    const encoded = value.slice(4).replace(/-/g, '+').replace(/_/g, '/')
    const hex = Array.from(atob(encoded + '='), ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    if (toRoomId(hex) === value) return hex
  }
  const link = new URL(value)
  if (link.protocol !== location.protocol || link.origin !== location.origin || link.pathname !== location.pathname || link.search || !guestTokenValid(link.hash.slice(1))) throw Error('invalid invitation')
  return link.hash.slice(1)
}
// Opening an invite over an already open home page may only change its hash.
window.addEventListener('hashchange', () => {
  const next = location.hash.slice(1)
  if (!el('home').hidden && el('resumePanel').hidden && guestTokenValid(next)) {
    token = next
    host = false
    configureGuestUi()
  }
})
function state() {
  if (host)
    send({
      type: 'state',
      revision: ++revision,
      time: movie.currentTime,
      at: Date.now(),
      playing,
      paused: movie.paused,
      solo,
    })
}
async function reconcile() {
  if (!playing || waiting || blocked || !hasControl() || movie.readyState < 2) {
    movie.pause()
    state()
    return
  }
  try {
    await movie.play()
  } catch (e) {
    if ((e as Error).name !== 'AbortError') {
      notice('Tap play to enable playback on this device.')
      action('pause')
    }
  }
  state()
}
function action(op: string, time = movie.currentTime) {
  if (!hasControl() || !Number.isFinite(movie.duration))
    return notice('Wait for both viewers and a playable movie.')
  if (!host) {
    if (solo) return notice('Playback is host controlled.')
    send({ type: 'action', op, time })
    return
  }
  if (op === 'seek') {
    movie.currentTime = Math.min(movie.duration, Math.max(0, time))
    waiting = true
  } else playing = op === 'play'
  void reconcile()
}
function availability(ready: boolean) {
  if (host) {
    if (blocked === !ready) return
    blocked = !ready
    void reconcile()
  } else send({ type: 'buffer', ready })
}
movie.onwaiting = () => {
  setTimeout(() => {
    if (movie.readyState < 3 && !movie.ended) availability(false)
  }, 180)
}
movie.oncanplay = () => {
  if (host) availability(true)
  else if (cloudActive) { buffered=true; availability(true) }
}
movie.onended = () => {
  if (host) action('pause')
}
movie.onerror = () => {
  if (movie.error) {
    notice('Playback failed. Try an H.264/AAC MP4 supported by both browsers.')
    availability(false)
  }
}
let buffered = false,
  lastCorrection = 0
movie.addEventListener('moonbuffer', (e) => {
  if (cloudActive) return
  const { ready, seconds, target } = (e as CustomEvent).detail
  buffered =
    ready || (buffered && playing && seconds > 2 && movie.readyState >= 2)
  el('ready').textContent =
    Math.floor(seconds) + ' / ' + Math.ceil(target) + ' s'
  availability(buffered && movie.readyState >= 2)
})
movie.onloadedmetadata = () => {
  metrics.Resolution = movie.videoWidth + ' × ' + movie.videoHeight
}
function receive(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 32000) return
  try {
    const m = JSON.parse(raw)
    switch (m.type) {
      case 'target':
        if (!host && [30, 60, 90, 120, 180].includes(m.seconds))
          input('buffer').value = String(m.seconds)
        break
      case 'hello':
        if (cloudActive) {
          // A reloaded host starts a new sequence of state revisions. Its old
          // socket may be replaced before an 'away' event reaches the guest.
          cloudPeer = true
          if (!m.reply) {
            applied = -1
            send({ type: 'hello', name, reply: true })
          }
          if (host) state()
        }
        peer = String(m.name).slice(0, 32)
        el('status').textContent = 'With ' + peer
        break
      case 'ping':
        send({ type: 'pong', sent: m.sent, at: Date.now() })
        break
      case 'pong':
        if (m.sent === lastPing) {
          const latency = Date.now() - lastPing
          offset = m.at - Date.now() + latency / 2
          metrics['Round trip'] = latency + ' ms'
        }
        break
      case 'action':
        if (
          host &&
          !solo &&
          ['play', 'pause', 'seek'].includes(m.op) &&
          Number.isFinite(m.time)
        )
          action(m.op, m.time)
        break
      case 'buffer':
        if (host && typeof m.ready === 'boolean' && waiting === m.ready) {
          waiting = !m.ready
          el('ready').textContent = waiting ? 'Buffering…' : 'Ready'
          void reconcile()
        }
        break
      case 'state': {
        if (
          host ||
          !Number.isFinite(m.time) ||
          !Number.isFinite(m.at) ||
          m.revision <= applied
        )
          return
        applied = m.revision
        solo = !!m.solo
        input('hostOnly').checked = solo
        playing = !!m.playing
        if (!movie.readyState) break
        const target =
          m.time +
          (m.paused
            ? 0
            : Math.min(2, Math.max(0, (Date.now() + offset - m.at) / 1000)))
        drift = target - movie.currentTime
        if (
          !movie.seeking &&
          (Math.abs(drift) > 2 ||
            (Math.abs(drift) > (m.paused ? 0.12 : 0.45) &&
              performance.now() - lastCorrection > 2500))
        ) {
          movie.currentTime = target
          lastCorrection = performance.now()
          if (Math.abs(drift) > 2) {
            buffered = false
            availability(false)
          }
        }
        movie.playbackRate =
          Math.abs(drift) > 0.045 && !m.paused ? 1 + Math.sign(drift) * 0.04 : 1
        if (m.paused || !buffered) movie.pause()
        else if (movie.paused)
          void movie.play().catch((e) => {
            if (e.name === 'AbortError') return
            notice('Tap play to allow playback.')
            action('pause')
          })
        break
      }
      case 'call':
        call.receive(m)
        break
      case 'count':
        if (!host) count(m.at - offset)
        break
      default:
        messages.receive(m)
    }
  } catch {
    /* Ignore malformed peer data. */
  }
}
let countdown = 0
function count(at: number) {
  clearInterval(countdown)
  countdown = window.setInterval(() => {
    const left = Math.ceil((at - Date.now()) / 1000)
    if (!Number.isFinite(left) || left <= 0 || left > 6) {
      clearInterval(countdown)
      if (host && left === 0) action('play')
      return
    }
    notice('Movie starts in ' + left + '…')
  }, 150)
}
el('countdown').onclick = () => {
  if (!dc) return notice('Invite your partner first.')
  if (!host) return notice('The host can start a countdown.')
  const at = Date.now() + 5000
  send({ type: 'count', at })
  count(at)
}
function disconnect() {
  generation++
  clearInterval(countdown)
  lastCorrection = 0
  drift = NaN
  cleanup()
  cleanup = () => {}
  dc = undefined
  mediaChannel = undefined
  pc = undefined
  if(cloudActive){call.disconnect();return}
  waiting = true
  playing = false
  buffered = false
  movie.pause()
  applied = -1
  call.disconnect()
}
let session: ReturnType<typeof connect> | undefined
let seat: RoomSession | undefined
let leaving = false
let uploadPending = false
let mediaChannel: RTCDataChannel | undefined

function checkpoint() {
  if (!seat || leaving) return
  if (host && movie.readyState && Number.isFinite(movie.currentTime)) seat.position = movie.currentTime
  seat.solo = solo
  rememberRoom(seat)
}

function showRecovery() {
  const saved = savedRoom()
  if (!saved) {
    el('resumePanel').hidden = true
    el('entry').hidden = false
    el('joinToggle').hidden = !host
    el('home').hidden = false
    el('room').hidden = true
    return
  }
  if (location.hash && location.hash.slice(1) !== saved.invitation) return
  el('home').hidden = false
  el('room').hidden = true
  el('resumePanel').hidden = false
  for (const id of ['entry', 'joinEntry', 'joinToggle']) el(id).hidden = true
  el('resumeLabel').textContent = saved.name + ' · ' + (saved.host ? 'Host' : 'Guest')
  el('leaveSaved').textContent = saved.host ? 'End room' : 'Leave room'
}

function uploadStatus(message = '') {
  el('uploadStatus').hidden = !message
  el('uploadStatus').textContent = message
}

function updateUploadControls() {
  const allowed = host && cloudAvailable && (!cloudActive || uploadPending)
  input('file').disabled = !!cloudUpload || (cloudActive && !uploadPending) ||
    (!!dc && !!source && !uploadPending)
  el('cloudUpload').hidden = !allowed || !source
  el('cloudUpload').disabled = !!cloudUpload
  el('cloudUpload').textContent = uploadPending ? 'Resume upload' : 'Upload privately to cloud'
  el('cloudCancel').hidden = !cloudUpload
  input('cloudAccessCode').hidden = !allowed || !source || !cloudRestricted || !!cloudUpload
  compatControls?.update()
}

function startMedia(media: RTCDataChannel) {
  if (cloudActive || (host && (!source || uploadPending))) return
  const id = ++generation
  setupMedia(media, movie, source, () => Number(input('buffer').value),
    m => Object.assign(metrics, m), notice)
    .then(stop => {
      if (id !== generation) stop()
      else cleanup = stop
    })
    .catch(() => notice('Cannot start direct streaming. Check service worker permissions.'))
}

el('entry').onsubmit = (e) => {
  e.preventDefault()
  void enterRoom()
}

async function enterRoom(saved?: RoomSession, end = false) {
  if (session || el('create').disabled) return
  if (saved) {
    token = saved.invitation
    host = saved.host
    solo = saved.solo
    input('hostOnly').checked = solo
    if (!host) configureGuestUi()
  } else if (host) token = createHostToken()
  else if (!guestTokenValid(token)) return notice('Invalid invitation.')
  name = saved?.name ?? input('nickname').value.trim().slice(0, 32)
  if (!name) return notice('Enter your nickname.')
  const resume = saved?.resume ?? createToken()
  const generated = saved?.generated ?? (host && !input('pin').value)
  el('create').disabled = true
  const pin = generated ? await generatedPassword(resume) : saved ? '' : input('pin').value
  el('create').disabled = false
  if (!saved && !validRoomPassword(pin))
    return notice('Use 4 to 64 characters for your room PIN or password.')
  input('pin').value = pin
  el('home').hidden = true
  el('room').hidden = false
  el('resumePanel').hidden = true
  el('leave').disabled = false
  let resumeAt = saved?.position ?? 0
  session = connect({
    token, host, pin, resume, recovering: !!saved,
    joined(invitation, pending, locked) {
      if (leaving) return
      uploadPending = pending
      el('lock').setAttribute('aria-pressed', String(locked))
      if (!seat) {
        seat = { host, invitation, resume, generated, name, position: resumeAt, solo }
        const stored = rememberRoom(seat)
        if (!stored) notice('Tab storage unavailable. Keep this page open.')
        // Back returns to the recovery prompt, even from a standalone phone tab.
        if (location.hash) history.replaceState(null, '', location.pathname)
        if (stored && !history.state?.moonRoom) history.pushState({ moonRoom: true }, '', location.pathname)
      }
      if (pending && !cloudUpload)
        uploadStatus(source ? 'Upload paused. Resume when connected.' : 'Select the same movie to resume your private upload.')
      compatControls?.update()
    },
    cloudAvailable(available, restricted) {
      cloudAvailable = available
      cloudRestricted = restricted
      updateUploadControls()
    },
    cloudReady: async (url, direct, size, type, complete) => {
      const previous = cloudActive ? movie.currentTime : resumeAt
      resumeAt = 0
      uploadPending = host && !complete
      // Stop the peer player before attaching a cloud source. Its buffer
      // notifications and any in-flight setup belong to the previous movie.
      generation++
      cleanup()
      cleanup = () => {}
      cloudCleanup()
      const playback = new AbortController()
      cloudPlayback = playback
      const { signal } = playback
      if (movie.src.startsWith('blob:')) URL.revokeObjectURL(movie.src)
      cloudActive = true
      cloudPeer = false
      waiting = true
      applied = -1
      buffered = false
      movie.pause()
      movie.onloadeddata = null
      movie.removeAttribute('data-local')
      el('ready').textContent = 'Loading private cloud movie…'
      el('status').textContent = 'Cloud playback · waiting for partner'
      updateUploadControls()
      if (host && previous > 0) {
        movie.addEventListener('loadedmetadata', () => {
          movie.currentTime = Math.min(previous, movie.duration)
        }, { once: true, signal })
      }
      movie.addEventListener('loadeddata', () => {
        el('ready').textContent = 'Private cloud movie ready'
      }, { once: true, signal })
      try {
        if (direct) await attachCloudSource(movie, url, size, type, signal)
        else {
          movie.src = url
          movie.load()
        }
      } catch {
        if (!signal.aborted) notice('Private cloud playback unavailable on this browser.')
        return
      }
      if (!signal.aborted) send({ type: 'hello', name })
    },
    cloudComplete() {
      uploadPending = false
      updateUploadControls()
      if (host) uploadStatus('Private upload complete')
    },
    cloudMessage: (payload) => receive(JSON.stringify(payload)),
    status: (s) => {
      if (cloudActive) {
        if (/Waiting|Reconnecting to room|left|closed/i.test(s)) {
          cloudPeer = false
          waiting = true
          movie.pause()
          el('status').textContent = s
        }
        return
      }
      el('status').textContent = s
      if (s === 'Room closed or reservation expired.') {
        compatControls?.discard()
        el('home').hidden = false
        el('room').hidden = true
        el('entry').hidden = false
        el('joinToggle').hidden = !host
        notice(s)
      } else if (!host && s.startsWith('Invalid invitation')) {
        call.close()
        el('room').hidden = true
        el('home').hidden = false
        input('pin').value = ''
        input('pin').focus()
        notice(s)
      }
    },
    disconnected: disconnect,
    ended(locked) {
      call.close()
      clearInterval(countdown)
      if (!locked) {
        compatControls?.discard()
        if (seat || saved) forgetRoom()
        seat = undefined
        session = undefined
        if (leaving) {
          history.replaceState(null, '', location.pathname)
          location.reload()
          return
        }
      }
      if (!locked && cloudActive) {
        cloudCleanup()
        cloudUpload?.abort()
        cloudActive = cloudPeer = playing = buffered = false
        waiting = true
        movie.pause()
        movie.removeAttribute('src')
        movie.load()
        el('ready').textContent = 'Cloud playback ended'
      }
      if (locked) {
        el('lock').setAttribute('aria-pressed', 'true')
        notice('Room locked. Unlock to admit another guest.')
      }
    },
    track: call.track,
    ready(control, media, connection) {
      if (!host && location.hash) history.replaceState(null, '', location.pathname)
      dc = control
      pc = connection
      mediaChannel = media
      updateUploadControls()
      call.attach(connection)
      if(cloudActive){control.onmessage=(e)=>receive(e.data);return}
      control.onmessage = (e) => receive(e.data)
      send({ type: 'hello', name })
      if (host) send({ type: 'target', seconds: +input('buffer').value })
      startMedia(media)
    },
  })
  if (end) leaveRoom()
}
async function selectMovie(f: File): Promise<boolean> {
  if (
    !f.size ||
    f.size > 10 * 1024 ** 3 ||
    !/\.(mov|mp4|mkv|webm|m4v)$/i.test(f.name)
  )
    { notice('Select an MP4, MOV, MKV or WebM up to 10 GiB.'); return false }
  const bytes = new Uint8Array(await f.slice(0, 32).arrayBuffer())
  if (
    !(
      bytes[0] === 26 &&
      bytes[1] === 69 &&
      bytes[2] === 223 &&
      bytes[3] === 163
    ) &&
    !['ftyp', 'moov', 'mdat', 'wide'].includes(
      String.fromCharCode(...bytes.slice(4, 8)),
    )
  )
    { notice('Unrecognized video container.'); return false }
  if (cloudUpload || (dc && source && !uploadPending)) return false
  if (source && movie.src.startsWith('blob:')) URL.revokeObjectURL(movie.src)
  source = f
  updateUploadControls()
  if (uploadPending) uploadStatus('Movie selected. Resume to verify the file and continue uploading.')
  // Reselecting a partial upload must not replace a playable cloud source.
  if (cloudActive) return true
  movie.dataset.local = 'true'
  movie.src = URL.createObjectURL(f)
  movie.load()
  el('ready').textContent = 'Checking movie…'
  movie.onloadeddata = () => (el('ready').textContent = 'Movie ready')
  if (mediaChannel) startMedia(mediaChannel)
  return true
}
input('file').onchange = async () => {
  const f = input('file').files?.[0]
  if (!f) return
  compatControls?.reset()
  await selectMovie(f)
}
compatControls = bindCompatibility({
  host: () => host,
  room: () => seat?.invitation,
  canPrepare: () => !!(host && session && seat && !leaving && !source && !cloudUpload && !cloudActive && !uploadPending),
  canResume: () => !!(host && session && seat && !leaving && !source && !cloudUpload && (!cloudActive || uploadPending)),
  select: selectMovie,
})
el('cloudUpload').onclick = async () => {
  if (!source || !host || !cloudAvailable || cloudUpload || !session) return
  const code = input('cloudAccessCode').value
  if (cloudRestricted && !code) return notice('Enter your private beta cloud access code.')
  input('cloudAccessCode').value = ''
  const file = source
  const controller = new AbortController()
  cloudUpload = controller
  updateUploadControls()
  uploadStatus(uploadPending ? 'Checking saved upload…' : 'Starting private upload…')
  try {
    await session.uploadCloud(file, bytes => {
      if (controller !== cloudUpload) return
      uploadPending = true
      uploadStatus('Private upload ' + Math.floor(bytes / file.size * 100) + '%')
    }, controller.signal, code)
    if (controller !== cloudUpload) return
    uploadPending = false
    uploadStatus('Private upload complete')
  } catch (e) {
    if (controller !== cloudUpload) return
    uploadStatus(controller.signal.aborted ? 'Upload paused. Retry in this room.' : (e as Error).message)
  } finally {
    if (controller === cloudUpload) {
      cloudUpload = undefined
      updateUploadControls()
    }
  }
}
el('cloudCancel').onclick = () => cloudUpload?.abort()
el('joinToggle').onclick = () => {
  const entry = el('joinEntry')
  entry.hidden = !entry.hidden
  el('joinToggle').setAttribute('aria-expanded', String(!entry.hidden))
  if (!entry.hidden) input('joinLink').focus()
}
el<HTMLFormElement>('joinEntry').onsubmit = (event) => {
  event.preventDefault()
  try {
    const guestName = input('joinNickname').value.trim()
    const pin = input('joinPin').value
    if (!guestName || !validRoomPassword(pin)) throw Error('invalid credentials')
    const guestToken = parseRoomId(input('joinLink').value.trim())
    host = false
    token = guestToken
    configureGuestUi()
    input('nickname').value = guestName
    input('pin').value = pin
    input('joinPin').value = ''
    input('joinLink').value = ''
    el<HTMLFormElement>('entry').requestSubmit()
  } catch {
    el('joinError').textContent = 'Enter your name, a valid Room ID or private invitation, and the host’s PIN or password.'
  }
}

async function copyInvite() {
  try {
    await navigator.clipboard.writeText(input('inviteLink').value)
    el('inviteStatus').textContent = 'Private invitation copied.'
    notice('Private invitation copied.')
  } catch {
    input('inviteLink').focus()
    input('inviteLink').select()
    el('inviteStatus').textContent = 'Select and copy this link manually.'
  }
}
el('inviteCopy').onclick = () => { void copyInvite() }
el('inviteCopyId').onclick = async () => {
  try {
    await navigator.clipboard.writeText(input('inviteRoomId').value)
    el('inviteStatus').textContent = 'Room ID copied. Share the password separately.'
  } catch {
    input('inviteRoomId').focus()
    input('inviteRoomId').select()
    el('inviteStatus').textContent = 'Select and copy the Room ID manually.'
  }
}
el('inviteRevealPassword').onclick = () => {
  const password = input('invitePassword')
  const show = password.type === 'password'
  password.type = show ? 'text' : 'password'
  el('inviteRevealPassword').setAttribute('aria-pressed', String(show))
  el('inviteRevealPassword').textContent = show ? 'Hide password' : 'Show password'
}
el('inviteCopyPassword').onclick = async () => {
  try {
    await navigator.clipboard.writeText(input('invitePassword').value)
    el('inviteStatus').textContent = 'Password copied. Share separately.'
  } catch {
    input('invitePassword').type = 'text'
    el('inviteRevealPassword').setAttribute('aria-pressed', 'true')
    el('inviteRevealPassword').textContent = 'Hide password'
    input('invitePassword').focus()
    input('invitePassword').select()
  }
}
el('inviteClose').onclick = () => {
  el('invitePanel').hidden = true
  input('inviteLink').value = ''
  input('inviteRoomId').value = ''
  input('invitePassword').value = ''
  input('invitePassword').type = 'password'
  el('inviteRevealPassword').setAttribute('aria-pressed', 'false')
  el('inviteRevealPassword').textContent = 'Show password'
  el('inviteStatus').textContent = ''
}
el('share').onclick = async () => {
  if (!host) return
  if (source && movie.readyState < 1)
    return notice('Wait for the selected movie to load, or start a screen-only room.')
  const guestToken = seat?.invitation ?? await inviteToken(token)
  const url = location.origin + location.pathname + '#' + guestToken
  input('inviteLink').value = url
  input('inviteRoomId').value = toRoomId(guestToken)
  input('invitePassword').value = input('pin').value
  input('invitePassword').placeholder = 'Use your original room password'
  el('inviteRevealPassword').disabled = el('inviteCopyPassword').disabled = !input('pin').value
  el('invitePanel').hidden = false
  // Keep the original share action, but also display the link for manual copying.
  if (navigator.share) {
    try { await navigator.share({ url, title: 'MoonTogether' }) }
    catch (e) { if ((e as Error).name !== 'AbortError') await copyInvite() }
  } else await copyInvite()
}

function stopViewing() {
  guestAudio.reset()
  cloudUpload?.abort()
  cloudUpload = undefined
  cloudCleanup()
  call.close()
  disconnect()
  cloudPeer = cloudActive = cloudAvailable = playing = buffered = blocked = false
  waiting = true
  applied = -1
  movie.pause()
  if (movie.src.startsWith('blob:')) URL.revokeObjectURL(movie.src)
  movie.onloadeddata = null
  movie.removeAttribute('src')
  movie.removeAttribute('data-local')
  movie.load()
  source = null
  compatControls?.reset()
  input('file').value = input('pin').value = input('cloudAccessCode').value = ''
  el('inviteClose').click()
  uploadStatus()
  updateUploadControls()
}

function suspendRoom() {
  if (!session || leaving) return
  checkpoint()
  session.suspend()
  session = undefined
  seat = undefined
  stopViewing()
  showRecovery()
}

function leaveRoom() {
  if (leaving) return
  if (!session) {
    history.replaceState(null, '', location.pathname)
    location.reload()
    return
  }
  leaving = true
  compatControls?.discard()
  forgetRoom()
  seat = undefined
  el('leave').disabled = true
  el('status').textContent = 'Leaving room…'
  session.leave()
  stopViewing()
}

function restore(end = false) {
  const saved = savedRoom()
  if (saved) return void enterRoom(saved, end)
  el('resumePanel').hidden = true
  el('entry').hidden = false
  el('joinToggle').hidden = !host
  notice('Your reservation expired. Create or join a room.')
}
el('resumeRoom').onclick = () => restore()
el('leaveSaved').onclick = () => restore(true)
el('leave').onclick = leaveRoom
window.addEventListener('pagehide', suspendRoom)
window.addEventListener('pageshow', e => {
  if (e.persisted && !session) showRecovery()
})
window.addEventListener('popstate', () => {
  if (seat && !history.state?.moonRoom) suspendRoom()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) checkpoint()
  else session?.checkConnection()
})
window.addEventListener('online', () => session?.checkConnection())
window.setInterval(checkpoint, 30000)
showRecovery()
el('lock').onclick = () => session?.lock(toggle('lock'))
export function toggle(id: string) {
  const b = el(id),
    next = b.getAttribute('aria-pressed') !== 'true'
  b.setAttribute('aria-pressed', String(next))
  return next
}
input('buffer').onchange = () => {
  if (host) send({ type: 'target', seconds: +input('buffer').value })
}
input('hostOnly').onchange = () => {
  solo = input('hostOnly').checked
  state()
}
el('play').onclick = () => {
  if (!host && movie.paused && !solo && movie.readyState >= 2) {
    void movie.play().catch(() => {})
    movie.pause()
  }
  action(playing ? 'pause' : 'play')
}
el('back').onclick = () => action('seek', movie.currentTime - 10)
el('forward').onclick = () => action('seek', movie.currentTime + 10)
seek.onchange = () => action('seek', +seek.value)
let chatWasOpen = false
el('theater').onclick = () => {
  const active = toggle('theater')
  el('room').classList.toggle('theater', active)
  if (active) {
    chatWasOpen = !el('chat').hidden
    if (matchMedia('(max-width: 900px)').matches) el('chat').hidden = true
  } else el('chat').hidden = !chatWasOpen
}
el('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else {
      const target = call.fullscreenVideo()
      if (document.fullscreenEnabled && target.requestFullscreen) {
        await target.requestFullscreen()
      } else {
        const video = target as HTMLVideoElement & { webkitEnterFullscreen?: () => void }
        if (!video.webkitEnterFullscreen) throw Error('No native fullscreen')
        video.webkitEnterFullscreen()
      }
    }
  } catch {
    if (!el('room').classList.contains('theater')) el('theater').click()
    notice('Fullscreen unavailable. Using theater mode.')
  }
}
const clock = (t: number) =>
  new Date((t || 0) * 1000).toISOString().slice(11, 19)
setInterval(() => {
  if (el('room').hidden) return
  guestAudio.update()
  for (const key of ['play', 'back', 'forward', 'seek']) {
    el(key).disabled = !hasControl() || !movie.readyState || (!host && solo)
  }
  const duration = Number.isFinite(movie.duration) ? movie.duration : 0
  seek.max = String(duration)
  if (!seek.matches(':active')) seek.value = String(movie.currentTime)
  el('time').textContent = clock(movie.currentTime) + ' / ' + clock(duration)
  if (el('play').getAttribute('aria-pressed') !== String(playing)) {
    el('play').setAttribute('aria-pressed', String(playing))
    el('play').textContent = el('play').ariaLabel = playing ? 'Pause' : 'Play'
  }
  if (hasControl()) {
    if (host && movie.readyState >= 3 && blocked) availability(true)
    if (
      host &&
      playing &&
      !waiting &&
      !blocked &&
      movie.paused &&
      movie.readyState >= 3 &&
      !movie.ended
    )
      void reconcile()
    else state()
    if (!host) {
      // A seek within already buffered data need not fire another canplay.
      if (cloudActive) buffered = !movie.seeking && movie.readyState >= 2
      availability(buffered && movie.readyState >= 2)
    }
  }
}, 500)
let frames = 0,
  previousDrops = 0,
  prev = performance.now()
setInterval(async () => {
  if (el('room').hidden) return
  if (hasControl()) {
    lastPing = Date.now()
    send({ type: 'ping', sent: lastPing })
  }
  const q = movie.getVideoPlaybackQuality?.(),
    now = performance.now()
  if (q) {
    const shown = q.totalVideoFrames - q.droppedVideoFrames
    metrics['Playback FPS'] = Math.max(
      0,
      ((shown - frames) * 1000) / (now - prev),
    ).toFixed(1)
    frames = shown
    prev = now
    metrics.Dropped = String(q.droppedVideoFrames)
  }
  metrics.Drift = Number.isFinite(drift)
    ? Math.round(drift * 1000) + ' ms'
    : 'Guest only'
  metrics['Source FPS'] = 'Unavailable'
  metrics['Camera capture'] = call.cameraInfo()
  if(cloudActive)metrics.Quality='Private cloud · original bytes'
  if (!metrics.Quality && source) metrics.Quality = 'Local original'
  if (source && movie.duration)
    metrics['Mean file bitrate'] =
      ((source.size * 8) / movie.duration / 1e6).toFixed(2) + ' Mbps'
  const stats = await pc?.getStats().catch(() => undefined)
  stats?.forEach((r) => {
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
      metrics.Path = [r.localCandidateId, r.remoteCandidateId].some(
        (id) => stats.get(id)?.candidateType === 'relay',
      )
        ? 'Relay'
        : 'Direct'
      call.adapt(
        r.availableOutgoingBitrate,
        (playing && (blocked || (host && waiting) || movie.readyState < 3)) ||
          (!!q && q.droppedVideoFrames > previousDrops + 2),
      )
      previousDrops = q?.droppedVideoFrames ?? 0
    }
    if (r.type === 'inbound-rtp') {
      metrics[r.kind + ' packets lost'] = String(r.packetsLost)
      metrics[r.kind + ' jitter'] = Number.isFinite(r.jitter)
        ? Math.round(r.jitter * 1000) + ' ms'
        : 'Unavailable'
    }
  })
  el('stats').textContent = Object.entries(metrics)
    .map(([k, v]) => k + ' · ' + v)
    .join('\n')
}, 2000)
