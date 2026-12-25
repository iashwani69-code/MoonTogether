// Direct-to-Tigris range player. The existing same-origin service worker asks
// this page for bytes. The page reads short-lived, quota-accounted S3 URLs.
const CHUNK = 8 * 1024 * 1024
const UPLOAD_WAIT_MS = 120_000

export async function attachCloudSource(
  video: HTMLVideoElement,
  endpoint: string,
  size: number,
  type: string,
  signal: AbortSignal,
) {
  if (!navigator.serviceWorker)
    throw Error('This browser cannot do private cloud playback.')
  await navigator.serviceWorker.register('./sw.js')
  await navigator.serviceWorker.ready
  for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++)
    await new Promise(resolve => setTimeout(resolve, 50))
  if (signal.aborted) return
  if (!navigator.serviceWorker.controller)
    throw Error('Reload to enable private cloud playback.')

  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const source = new URL('./moon-stream/' + id, location.href).href
  const cache = new Map<number, ArrayBuffer>()
  const pending = new Map<number, Promise<ArrayBuffer>>()

  async function downloadPart(index: number) {
    const url = new URL(endpoint)
    url.searchParams.set('action', 'part')
    url.searchParams.set('index', String(index))
    const until = Date.now() + UPLOAD_WAIT_MS
    let refreshed = false
    while (!signal.aborted) {
      const info = await fetch(url, { signal, cache: 'no-store' })
      if (info.status === 425) {
        if (Date.now() >= until) throw Error('Waiting for the next part')
        await new Promise(resolve => setTimeout(resolve, 1500))
        continue
      }
      if (!info.ok) throw Error('Private cloud part unavailable')
      const { url: download, length } = await info.json()
      if (new URL(download).origin !== 'https://moontogether-private-5274.t3.storage.dev')
        throw Error('Untrusted cloud source')
      let bytes: ArrayBuffer
      try {
        const res = await fetch(download, {
          signal, cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error',
        })
        if (!res.ok) {
          await res.body?.cancel()
          if (res.status === 401 || res.status === 403 || res.status >= 500)
            throw new TypeError('Temporary cloud download failure')
          throw Error('Cloud download denied')
        }
        bytes = await res.arrayBuffer()
      } catch (error) {
        // A mobile network change can interrupt the body after a successful
        // GET. Reauthorize once through the same room and quota checks.
        if (signal.aborted || refreshed || !(error instanceof TypeError)) throw error
        refreshed = true
        continue
      }
      if (signal.aborted || bytes.byteLength !== length ||
          length !== Math.min(CHUNK, size - index * CHUNK))
        throw Error('Cloud data length mismatch')
      if (cache.size >= 3) cache.delete(cache.keys().next().value!)
      cache.set(index, bytes)
      return bytes
    }
    throw Error('Cloud playback stopped')
  }

  function part(index: number) {
    const old = cache.get(index)
    if (old) {
      cache.delete(index)
      cache.set(index, old)
      return old
    }
    let task = pending.get(index)
    if (!task) {
      task = downloadPart(index).finally(() => pending.delete(index))
      pending.set(index, task)
    }
    return task
  }

  function serve(e: MessageEvent) {
    if (e.data?.stream !== id || !e.ports[0]) return
    const port = e.ports[0]
    port.postMessage({ size, type, boundedReads: true })
    port.onmessage = async ({ data: request }) => {
      try {
        // Already-installed workers still send a bare offset.
        const { offset, end } = typeof request === 'number'
          ? { offset: request, end: size - 1 }
          : request
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) ||
            offset < 0 || offset > end || end >= size || signal.aborted)
          throw Error('Invalid range')
        const data = await part(Math.floor(offset / CHUNK))
        if (signal.aborted) throw Error('Cloud playback stopped')
        const start = offset % CHUNK
        // Copy only the bytes requested within this part. Keep the cache
        // intact when transferring ownership to the worker.
        const length = Math.min(end - offset + 1, 1024 * 1024)
        const slice = data.slice(start, start + length)
        port.postMessage(new Uint8Array(slice), [slice])
      } catch {
        port.postMessage(null)
        port.close()
      }
    }
  }

  navigator.serviceWorker.addEventListener('message', serve)
  signal.addEventListener('abort', () => {
    cache.clear()
    navigator.serviceWorker.removeEventListener('message', serve)
    if (video.src === source) {
      video.removeAttribute('src')
      video.load()
    }
  }, { once: true })
  video.src = source
  video.load()
}
