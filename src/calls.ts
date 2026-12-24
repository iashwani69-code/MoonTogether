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
  // Empty streams can prevent window.load from firing in Chromium.
  let epoch = 0
  let constrained: MediaStreamTrack | undefined
  // Reserve CPU for high-resolution decoding before the first dropped-frame sample.
  const limited = () =>
    navigator.hardwareConcurrency <= 4 && movie.videoHeight >= 1440
  function capture(low: boolean): MediaTrackConstraints {
    return {
      width: { ideal: low ? 320 : 1280 },
      height: { ideal: low ? 180 : 720 },
      frameRate: { ideal: low ? 12 : 24, max: low ? 15 : 30 },
      facingMode: front ? 'user' : 'environment',
    }
  }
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
    const request = epoch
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
            : { video: capture(limited()) },
        )
        const track = s.getTracks()[0]
        if (request !== epoch) {
          track.stop()
          return
        }
        try {
          await sender(kind)?.replaceTrack(track)
          if (request !== epoch) {
            track.stop()
            return
          }
          stream.addTrack(track)
          if (kind === 'video') local.srcObject = stream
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
      if (remote.srcObject !== inbound) remote.srcObject = inbound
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
      remote.srcObject = null
      inbound = new MediaStream()
      show()
    },
    cameraInfo() {
      const settings = stream.getVideoTracks()[0]?.getSettings()
      if (!settings) return 'Off'
      return settings.width && settings.height
        ? settings.width +
            ' × ' +
            settings.height +
            (settings.frameRate
              ? ' · ' + Math.round(settings.frameRate) + ' FPS'
              : '')
        : 'On'
    },
    close() {
      epoch++
      stream.getTracks().forEach((t) => {
        t.stop()
        stream.removeTrack(t)
      })
      local.srcObject = null
      for (const key of ['mic', 'cam'])
        el(key).setAttribute('aria-pressed', 'false')
      show()
    },
    adapt(rate: number, overloaded: boolean) {
      const tx = sender('video')
      if (!tx?.track) return
      if (overloaded || rate < 1500000) reducedUntil = performance.now() + 15000
      // Adapt camera *capture* as well as RTP. Scaling only after capture
      // keeps the high-resolution preview and sensor running under load.
      const low = limited() || performance.now() < reducedUntil
      const camera = tx.track
      if (low !== (constrained === camera)) {
        constrained = low ? camera : undefined
        void camera.applyConstraints(capture(low)).catch(() => {})
      }
      const params = tx.getParameters(),
        encoding = params.encodings[0]
      const cap = low ? 150000 : 1200000
      if (encoding && encoding.maxBitrate !== cap) {
        encoding.maxBitrate = cap
        encoding.maxFramerate = cap < 200000 ? 12 : 24
        encoding.scaleResolutionDownBy = 1
        void tx.setParameters(params).catch(() => {})
      }
    },
  }
}
