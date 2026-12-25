// Reliable ordered channel. One descriptor followed by a block of binary frames.
const BLOCK = 256 * 1024
const FRAME = 16 * 1024
const MAX = 10 * 1024 ** 3
const types: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
}
async function digest(data: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('')
}
function buffered(video: HTMLVideoElement) {
  const ranges = video.buffered
  for (let i = 0; i < ranges.length; i++) {
    if (
      ranges.start(i) <= video.currentTime + 0.05 &&
      ranges.end(i) >= video.currentTime
    )
      return ranges.end(i) - video.currentTime
  }
  return 0
}
async function control() {
  if (!navigator.serviceWorker)
    throw Error('Private streaming requires HTTPS and service worker support.')
  await navigator.serviceWorker.register('./sw.js')
  await navigator.serviceWorker.ready
  for (let i = 0; i < 100; i++) {
    if (navigator.serviceWorker.controller) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw Error('Reload to activate private streaming.')
}

export async function setupMedia(
  dc: RTCDataChannel,
  video: HTMLVideoElement,
  file: File | null,
  seconds: () => number,
  report: (metrics: Record<string, string>) => void,
  error: (msg: string) => void,
): Promise<() => void> {
  let closed = false,
    src = '',
    size = 0,
    type = '',
    total = 0,
    last = 0,
    rate = 0
  let lastTime = performance.now()
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  const capacity = navigator.maxTouchPoints ? 96 : 256 // 24 / 64 MiB plus browser decoder
  const cache = new Map<number, ArrayBuffer>()
  const inflight = new Set<number>()
  const queue = new Set<number>()
  const verifying = new Set<number>()
  const waiters = new Map<number, Set<(data: ArrayBuffer | null) => void>>()
  let cursor = 0,
    busy = false
  const length = (id: number) => Math.min(BLOCK, size - id * BLOCK)
  function send(msg: object) {
    if (!closed && dc.readyState === 'open') dc.send(JSON.stringify(msg))
  }
  function fail() {
    if (closed) return
    cleanup()
    error('Movie transfer interrupted or invalid. Reconnect to try again.')
  }
  function decodeError() {
    error(
      'Cannot play this stream. Check the connection and try a browser-compatible MP4 (H.264/AAC).',
    )
  }
  function cleanup() {
    if (closed) return
    closed = true
    clearInterval(timer)
    dc.onmessage = null
    dc.onbufferedamountlow = null
    navigator.serviceWorker?.removeEventListener('message', serve)
    video.removeEventListener('error', decodeError)
    for (const list of waiters.values())
      for (const resolve of list) resolve(null)
    waiters.clear()
    cache.clear()
    if (src && video.src === src) {
      video.removeAttribute('src')
      video.load()
    }
    if (file && src) URL.revokeObjectURL(src)
  }
  // Bound sender's queue even when the receiver is malicious or unresponsive.
  async function pump() {
    if (busy || !file) return
    busy = true
    try {
      while (!closed && queue.size && dc.bufferedAmount < 512 * 1024) {
        const id = queue.values().next().value!
        queue.delete(id)
        const data = await file
          .slice(id * BLOCK, (id + 1) * BLOCK)
          .arrayBuffer()
        const hash = await digest(data)
        if (closed || dc.readyState !== 'open') break
        send({ id, hash })
        for (let offset = 0; offset < data.byteLength; offset += FRAME)
          dc.send(
            new Uint8Array(
              data,
              offset,
              Math.min(FRAME, data.byteLength - offset),
            ),
          )
        total += data.byteLength
      }
    } catch {
      fail()
    } finally {
      busy = false
    }
  }
  function request(id: number) {
    if (
      inflight.has(id) ||
      cache.has(id) ||
      length(id) <= 0 ||
      inflight.size >= 8
    )
      return
    inflight.add(id)
    send({ get: id })
  }
  function ahead() {
    let i = Math.ceil(cursor / BLOCK)
    while (cache.has(i)) i++
    return Math.max(0, Math.min(size, i * BLOCK) - cursor)
  }
  function prefetch() {
    if (file || !size || closed) return
    for (const id of waiters.keys()) request(id)
    // While the demuxer probes a long file, overlap sequential reads
    // without guessing a bitrate or filling the entire cache.
    if (!cursor) return
    const needed =
      Number.isFinite(video.duration) && video.duration
        ? Math.ceil(
            ((seconds() - buffered(video)) * size) / video.duration / BLOCK,
          )
        : 2
    const start = Math.floor(cursor / BLOCK)
    for (
      let id = start;
      id < start + Math.min(capacity - 4, needed + 2) && inflight.size < 8;
      id++
    ) {
      if (length(id) <= 0) break
      request(id)
    }
  }
  function serve(event: MessageEvent) {
    if (closed || event.data?.stream !== key || !event.ports[0]) return
    const port = event.ports[0]
    port.onmessage = async ({ data: offset }) => {
      if (
        closed ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset >= size
      )
        return port.postMessage(null)
      const id = Math.floor(offset / BLOCK)
      const data =
        cache.get(id) ??
        (await new Promise<ArrayBuffer | null>((resolve) => {
          const list = waiters.get(id) ?? new Set()
          if (waiters.size >= 32 || list.size >= 32) return resolve(null)
          list.add(resolve)
          waiters.set(id, list)
          request(id)
        }))
      if (!data || closed) return port.postMessage(null)
      cursor = id * BLOCK + data.byteLength
      const bytes = data.slice(offset % BLOCK)
      port.postMessage(new Uint8Array(bytes), [bytes])
      prefetch()
    }
    port.postMessage({ size, type })
  }
  let block:
    | { id: number; hash: string; data: ArrayBuffer; offset: number }
    | undefined
  async function receive({ data }: MessageEvent) {
    if (closed) return
    if (typeof data === 'string' && data.length <= 256) {
      const msg = JSON.parse(data)
      if (file) {
        if (msg.hello) return send({ size, type })
        if (
          !Number.isInteger(msg.get) ||
          msg.get < 0 ||
          length(msg.get) <= 0 ||
          queue.size >= 16
        )
          return fail()
        queue.add(msg.get)
        return pump()
      }
      if (!size) {
        if (
          !Number.isSafeInteger(msg.size) ||
          msg.size <= 0 ||
          msg.size > MAX ||
          !Object.values(types).includes(msg.type)
        )
          return fail()
        size = msg.size
        type = msg.type
        if (!video.canPlayType(type))
          report({ Format: 'Browser support uncertain' })
        src = new URL('./moon-stream/' + key, document.baseURI).href
        video.src = src
        video.load()
        return
      }
      if (msg.size === size && msg.type === type) return
      if (
        block ||
        verifying.has(msg.id) ||
        !inflight.has(msg.id) ||
        typeof msg.hash !== 'string'
      )
        return fail()
      block = {
        id: msg.id,
        hash: msg.hash,
        data: new ArrayBuffer(length(msg.id)),
        offset: 0,
      }
      return
    }
    if (
      !block ||
      !(data instanceof ArrayBuffer) ||
      !data.byteLength ||
      data.byteLength > FRAME
    )
      return fail()
    new Uint8Array(block.data).set(new Uint8Array(data), block.offset)
    block.offset += data.byteLength
    if (block.offset === block.data.byteLength) {
      const complete = block
      block = undefined
      verifying.add(complete.id)
      if ((await digest(complete.data)) !== complete.hash) return fail()
      if (closed) return
      const { id } = complete
      verifying.delete(id)
      inflight.delete(id)
      total += complete.data.byteLength
      if (cache.size >= capacity) cache.delete(cache.keys().next().value!)
      cache.set(id, complete.data)
      for (const resolve of waiters.get(id) ?? []) resolve(complete.data)
      waiters.delete(id)
      prefetch()
    }
  }
  function update() {
    if (!size) return send({ hello: true })
    const now = performance.now()
    const current = ((total - last) * 1000) / (now - lastTime)
    rate = rate ? rate * 0.65 + current * 0.35 : current
    lastTime = now
    last = total
    const duration = video.duration
    const bps = Number.isFinite(duration) && duration > 0 ? size / duration : 0
    const native = buffered(video)
    const target = bps
      ? Math.min(
          seconds(),
          duration - video.currentTime,
          ((capacity - 6) * BLOCK) / bps,
        )
      : seconds()
    const estimate =
      bps && cursor > 0 && cursor + ahead() >= size && native > 0
        ? duration - video.currentTime
        : bps
          ? Math.min(duration - video.currentTime, native + ahead() / bps)
          : native
    const ready = video.readyState >= 3 && estimate >= target - 0.15
    if (!file) {
      prefetch()
      video.dispatchEvent(
        new CustomEvent('moonbuffer', {
          detail: { ready, seconds: estimate, target },
        }),
      )
    }
    report({
      Transfer:
        (total / 1048576).toFixed(1) + (file ? ' MiB sent' : ' MiB received'),
      File: (size / 1048576).toFixed(1) + ' MiB',
      Throughput: ((current * 8) / 1e6).toFixed(2) + ' Mbps',
      'Average file bitrate': bps
        ? ((bps * 8) / 1e6).toFixed(2) + ' Mbps'
        : '—',
      Buffer: native.toFixed(1) + ' s',
      Quality: file ? 'Local original' : 'Original bytes · SHA-256',
      ...(!file
        ? {
            'Estimated ahead':
              estimate.toFixed(1) + ' / ' + target.toFixed(1) + ' s',
            'Ready in': ready
              ? 'Ready'
              : bps && rate > 1000
                ? '~' +
                  Math.ceil((Math.max(0, target - estimate) * bps) / rate) +
                  ' s'
                : 'Estimating…',
          }
        : {}),
    })
  }
  if (!file) await control()
  const timer = setInterval(update, 500)
  dc.binaryType = 'arraybuffer'
  dc.onmessage = (e) => {
    void receive(e).catch(fail)
  }
  video.addEventListener('error', decodeError)
  video.preload = 'auto'
  if (file) {
    size = file.size
    type = types[file.name.split('.').pop()!.toLowerCase()] ?? ''
    if (!Object.values(types).includes(type) || size <= 0 || size > MAX) {
      cleanup()
      throw Error('Choose an MP4, MOV, WebM or MKV file up to 10 GiB.')
    }
    // A returning host can pick the movie after the guest already sent hello.
    send({ size, type })
    dc.bufferedAmountLowThreshold = 128 * 1024
    dc.onbufferedamountlow = pump
    if (video.dataset.local !== 'true') {
      src = URL.createObjectURL(file)
      video.src = src
    }
  } else {
    navigator.serviceWorker.addEventListener('message', serve)
    send({ hello: true })
    void navigator.storage
      ?.estimate?.()
      .then(({ quota, usage }) => {
        if (quota && !closed)
          report({
            'Free storage':
              Math.floor((quota - (usage ?? 0)) / 1048576) +
              ' MiB · memory cache only',
          })
      })
      .catch(() => {})
  }
  return cleanup
}
