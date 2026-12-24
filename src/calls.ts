import { el, input, notice } from './main'
export function calls(
  send: (m: Record<string, unknown>) => boolean,
  movie: HTMLVideoElement,
) {
  const remote = el<HTMLVideoElement>('remote'),
    local = el<HTMLVideoElement>('local'),
    box = el('float')
  const stream = new MediaStream()
  let reducedUntil = 0,
    inbound = new MediaStream(),
    pc: RTCPeerConnection | undefined,
    front = true,
    partner = false
  remote.srcObject = inbound
  local.srcObject = stream
  const sender = (kind: string) =>
    pc?.getTransceivers().find((t) => t.receiver.track.kind === kind)?.sender
  function show() {
    box.hidden =
      !partner &&
      !stream.getVideoTracks().length &&
      !inbound.getAudioTracks().some((t) => !t.muted)
    local.hidden = !stream.getVideoTracks().length
    send({ type: 'call', video: !local.hidden })
    movie.volume =
      +input('volume').value *
      (input('duck').checked && inbound.getAudioTracks().some((t) => !t.muted)
        ? 0.35
        : 1)
  }
  async function change(kind: 'audio' | 'video', flip = false) {
    const btn = el(kind === 'audio' ? 'mic' : 'cam')
    if (btn.disabled) return
    btn.disabled = true
    try {
      const old = stream.getTracks().find((t) => t.kind === kind)
      if (old) {
        old.stop()
        stream.removeTrack(old)
        await sender(kind)?.replaceTrack(null)
      }
      if (!old || flip) {
        const s = await navigator.mediaDevices.getUserMedia(
          kind === 'audio'
            ? {
                audio: {
                  echoCancellation: true,
                  noiseSuppression: true,
                  autoGainControl: true,
                },
              }
            : {
                video: {
                  width: { ideal: 1280 },
                  height: { ideal: 720 },
                  facingMode: front ? 'user' : 'environment',
                },
              },
        )
        const track = s.getTracks()[0]
        try {
          await sender(kind)?.replaceTrack(track)
          stream.addTrack(track)
        } catch (e) {
          track.stop()
          throw e
        }
        track.onended = () => {
          stream.removeTrack(track)
          btn.setAttribute('aria-pressed', 'false')
          show()
        }
      }
    } catch {
      notice('Check ' + kind + ' permission and device availability.')
    } finally {
      btn.disabled = false
      btn.setAttribute(
        'aria-pressed',
        String(stream.getTracks().some((t) => t.kind === kind)),
      )
      show()
    }
  }
  el('mic').onclick = () => change('audio')
  el('cam').onclick = () => change('video')
  el('flip').onclick = () => {
    front = !front
    void change('video', true)
  }
  el('pip').hidden = !document.pictureInPictureEnabled
  el('pip').onclick = () =>
    (document.pictureInPictureElement
      ? document.exitPictureInPicture()
      : remote.requestPictureInPicture()
    ).catch(() => notice('Wait for partner video.'))
  input('volume').oninput = show
  input('duck').onchange = show
  input('callVolume').oninput = () =>
    (remote.volume = +input('callVolume').value)
  document.addEventListener('click', () => {
    if (remote.paused && inbound.active) void remote.play().catch(() => {})
  })
  box.onpointerdown = (e) => {
    if (e.offsetX > box.clientWidth - 20 && e.offsetY > box.clientHeight - 20)
      return
    const x = e.clientX - box.offsetLeft,
      y = e.clientY - box.offsetTop
    box.setPointerCapture(e.pointerId)
    box.onpointermove = (p) => {
      box.style.left =
        Math.max(
          0,
          Math.min(el('stage').clientWidth - box.offsetWidth, p.clientX - x),
        ) + 'px'
      box.style.top =
        Math.max(
          0,
          Math.min(el('stage').clientHeight - box.offsetHeight, p.clientY - y),
        ) + 'px'
      box.style.right = box.style.bottom = 'auto'
    }
    box.onlostpointercapture = () => (box.onpointermove = null)
  }
  return {
    track(t: MediaStreamTrack) {
      inbound.addTrack(t)
      t.onunmute = t.onmute = show
    },
    attach(connection: RTCPeerConnection) {
      pc = connection
      for (const t of stream.getTracks())
        sender(t.kind)
          ?.replaceTrack(t)
          .catch(() => notice('Toggle call device to retry.'))
      show()
    },
    receive(m: { video: boolean }) {
      partner = m.video === true
      box.hidden =
        !partner &&
        !stream.getVideoTracks().length &&
        !inbound.getAudioTracks().some((t) => !t.muted)
    },
    disconnect() {
      pc = undefined
      partner = false
      remote.srcObject = inbound = new MediaStream()
      show()
    },
    close() {
      stream.getTracks().forEach((t) => t.stop())
    },
    adapt(rate: number, overloaded: boolean) {
      const tx = sender('video')
      if (!tx?.track) return
      if (overloaded || rate < 1500000) reducedUntil = performance.now() + 15000
      const params = tx.getParameters(),
        encoding = params.encodings[0]
      const cap = performance.now() < reducedUntil ? 150000 : 1200000
      if (encoding && encoding.maxBitrate !== cap) {
        encoding.maxBitrate = cap
        encoding.maxFramerate = cap < 200000 ? 12 : 24
        encoding.scaleResolutionDownBy = cap < 200000 ? 3 : 1
        void tx.setParameters(params).catch(() => {})
      }
    },
  }
}
