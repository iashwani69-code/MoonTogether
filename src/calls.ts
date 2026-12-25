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
    partner = false,
    partnerScreen = false,
    screenCapture: MediaStream | undefined,
    screenBusy = 0,
    devicePending = 0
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
  const screenButton = el('screenShare')
  const screenStatus = el('screenShareStatus')
  const screenSupported = () =>
    typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  if (!screenSupported())
    el('screenHelp').textContent =
      'Screen sharing is not supported on this browser. Use a supported desktop browser to share; you can still watch a partner’s screen here.'

  function screenControls() {
    const sharing = Boolean(screenCapture)
    const busy = sharing || screenBusy > 0
    for (const key of ['cam', 'mic', 'flip'])
      el(key).disabled = busy || devicePending > 0
    screenButton.disabled = screenBusy > 0 || devicePending > 0
    screenButton.textContent = sharing ? 'Stop sharing' : 'Share screen'
    screenButton.setAttribute('aria-pressed', String(sharing))
    screenStatus.hidden = !sharing
    screenStatus.textContent = sharing
      ? 'Your screen is live · ' +
        (screenCapture!.getAudioTracks().some(t => t.readyState === 'live')
          ? 'shared audio on'
          : 'no shared audio')
      : ''
    local.setAttribute('aria-label', sharing ? 'Your shared screen preview' : 'Your camera')
  }
  function showBox() {
    box.hidden =
      !partner &&
      !stream.getVideoTracks().length &&
      !inbound.getAudioTracks().some((t) => !t.muted)
    local.hidden = !stream.getVideoTracks().length
    // replaceTrack(null) can leave the receiver's last decoded frame visible.
    // Hide video immediately from the peer's explicit state, without muting audio.
    remote.hidden = !partner
    box.classList.toggle('partner-screen', partnerScreen)
    remote.setAttribute('aria-label', partnerScreen ? 'Partner screen share' : 'Partner camera')
    el('partnerShareLabel').hidden = !partnerScreen
  }
  function show() {
    showBox()
    screenControls()
    send({ type: 'call', video: !local.hidden, screen: Boolean(screenCapture) })
    movie.volume =
      +input('volume').value *
      (input('duck').checked && inbound.getAudioTracks().some((t) => !t.muted)
        ? 0.35
        : 1)
  }
  async function change(kind: 'audio' | 'video', flip = false) {
    const request = epoch
    const btn = el(kind === 'audio' ? 'mic' : 'cam')
    if (btn.disabled || screenCapture || screenBusy) return
    devicePending++
    screenControls()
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
          if (kind === 'audio') prioritizeVoice()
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
      devicePending--
      btn.setAttribute(
        'aria-pressed',
        String(stream.getTracks().some((t) => t.kind === kind)),
      )
      show()
    }
  }
  function prioritizeVoice() {
    const tx = sender('audio')
    if (!tx?.track || screenCapture) return
    const params = tx.getParameters()
    const encoding = params.encodings[0]
    if (!encoding || !('priority' in encoding) || encoding.priority === 'high') return
    encoding.priority = 'high'
    void tx.setParameters(params).catch(() => {})
  }
  function dropScreen() {
    const captured = screenCapture
    screenCapture = undefined
    if (!captured) return
    for (const track of captured.getTracks()) {
      track.onended = null
      stream.removeTrack(track)
      track.stop()
    }
    if (!stream.getVideoTracks().length) local.srcObject = null
    for (const key of ['mic', 'cam']) el(key).setAttribute('aria-pressed', 'false')
  }

  async function stopScreen() {
    const connection = pc
    dropScreen() // stop the local display immediately, before any network await
    screenBusy++
    show()
    try {
      if (connection && connection === pc) {
        await Promise.all([sender('video')?.replaceTrack(null), sender('audio')?.replaceTrack(null)])
      }
    } catch {
      notice('Screen capture stopped on this device.')
    } finally {
      screenBusy--
      show()
    }
  }

  async function shareScreen() {
    if (screenCapture) return stopScreen()
    if (screenBusy || devicePending) return
    if (!screenSupported())
      return notice('Screen capture requires a supported desktop browser. You can still watch here.')
    const connection = pc
    if (!connection || connection.connectionState !== 'connected' || !sender('video') || !sender('audio'))
      return notice('Invite your partner and wait for the private room to connect before sharing.')
    const request = epoch
    screenBusy++
    screenControls()
    let captured: MediaStream | undefined
    try {
      // This call is made directly in the user's click handler. The native picker
      // controls permission/source selection. Audio is only used if it returns it.
      captured = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 60 } },
        audio: true,
      })
      const videoTrack = captured.getVideoTracks()[0]
      const audioTrack = captured.getAudioTracks()[0]
      if (request !== epoch || connection !== pc) return
      if (!videoTrack || videoTrack.readyState !== 'live') throw Error('No live display')
      // Successful consent only: stop the camera/microphone, never mix a live mic
      // into screen audio and never restore either device without a new click.
      for (const track of stream.getTracks()) {
        track.onended = null
        track.stop()
        stream.removeTrack(track)
      }
      for (const key of ['mic', 'cam']) el(key).setAttribute('aria-pressed', 'false')
      screenCapture = captured
      for (const track of captured.getTracks())
        if (track !== videoTrack && track !== audioTrack) track.stop()
      stream.addTrack(videoTrack)
      if (audioTrack) stream.addTrack(audioTrack)
      local.srcObject = stream
      try { videoTrack.contentHint = 'detail' } catch { /* platform may not implement contentHint */ }
      videoTrack.onended = () => {
        if (screenCapture === captured) void stopScreen()
      }
      if (audioTrack) audioTrack.onended = () => {
        if (screenCapture !== captured) return
        stream.removeTrack(audioTrack)
        void sender('audio')?.replaceTrack(null).catch(() => {})
        show()
      }
      await sender('audio')!.replaceTrack(audioTrack ?? null)
      if (request !== epoch || connection !== pc || screenCapture !== captured) return
      await sender('video')!.replaceTrack(videoTrack)
      if (request !== epoch || connection !== pc || screenCapture !== captured) return
      if (videoTrack.readyState !== 'live') throw Error('Screen capture ended')
    } catch {
      if (captured && screenCapture === captured) {
        dropScreen()
        if (connection === pc) {
          await Promise.allSettled([sender('video')?.replaceTrack(null), sender('audio')?.replaceTrack(null)])
        }
      }
      if (request === epoch) notice('Screen sharing was cancelled or unavailable. Try a supported desktop browser.')
    } finally {
      if (captured && screenCapture !== captured)
        captured.getTracks().forEach(t => t.stop())
      screenBusy--
      show()
    }
  }
  screenButton.onclick = shareScreen
  screenControls()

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
    if (partnerScreen) return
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
    receive(m: { video: boolean; screen?: boolean }) {
      partner = m.video === true
      partnerScreen = partner && m.screen === true
      showBox()
    },
    fullscreenVideo() {
      return partnerScreen ? remote : movie
    },
    disconnect() {
      epoch++ // invalidate any pending native capture picker
      dropScreen() // never keep capturing or automatically resume after disconnect
      pc = undefined
      partner = false
      partnerScreen = false
      remote.srcObject = null
      inbound = new MediaStream()
      show()
    },
    cameraInfo() {
      const settings = stream.getVideoTracks()[0]?.getSettings()
      if (!settings) return 'Off'
      return settings.width && settings.height
        ? (screenCapture ? 'Screen · ' : '') + settings.width +
            ' × ' +
            settings.height +
            (settings.frameRate
              ? ' · ' + Math.round(settings.frameRate) + ' FPS'
              : '')
        : 'On'
    },
    close() {
      epoch++
      dropScreen()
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
      prioritizeVoice()
      const tx = sender('video')
      if (!tx?.track || tx.track.readyState !== 'live') return
      if (overloaded || rate < 1500000) reducedUntil = performance.now() + 15000
      // Adapt camera *capture* as well as RTP. Scaling only after capture
      // keeps the high-resolution preview and sensor running under load.
      const low = limited() || performance.now() < reducedUntil
      const camera = tx.track
      const display = (screenCapture?.getVideoTracks() as MediaStreamTrack[] | undefined)?.includes(camera)
      if (!display && low !== (constrained === camera)) {
        constrained = low ? camera : undefined
        void camera.applyConstraints(capture(low)).catch(() => {})
      }
      const params = tx.getParameters(),
        encoding = params.encodings[0]
      // Keep the selected display resolution; screen traffic is compressed RTP
      // and can adapt its bitrate/frame rate without forcing camera constraints.
      const cap = display
        ? Math.round(Number.isFinite(rate) && rate > 0 ? Math.max(250000, Math.min(8000000, rate * 0.65)) : 2500000)
        : low ? 150000 : 1200000
      const fps = display ? (cap < 700000 ? 15 : 30) : cap < 200000 ? 12 : 24
      if (encoding && (encoding.maxBitrate !== cap || encoding.maxFramerate !== fps)) {
        encoding.maxBitrate = cap
        encoding.maxFramerate = fps
        encoding.scaleResolutionDownBy = 1
        void tx.setParameters(params).catch(() => {})
      }
    },
  }
}
