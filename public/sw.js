// Stateless byte-range adapter. No movie, credentials or responses are persisted.
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (event) =>
  event.waitUntil(self.clients.claim()),
)

function range(value, size) {
  if (!value) return [0, size - 1]
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim())
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]))
  const end =
    match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? [start, end] : null
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const prefix = new URL('./moon-stream/', self.registration.scope).href
  if (!request.url.startsWith(prefix)) return
  event.respondWith(stream(event, request.url.slice(prefix.length)))
})

async function stream({ clientId, request }, key) {
  const client = clientId && (await self.clients.get(clientId))
  if (
    !client ||
    !/^[a-f0-9]{32}$/.test(key) ||
    !['GET', 'HEAD'].includes(request.method)
  ) {
    return new Response(null, { status: 404 })
  }
  const { port1: port, port2 } = new MessageChannel()
  let timer,
    rejectRead,
    closed = false
  function close() {
    closed = true
    clearTimeout(timer)
    port.close()
    rejectRead?.(new Error('Stream interrupted'))
  }
  // Only newer cloud pages support bounded reads. Peer streams and older
  // pages expect a numeric offset and retain the original timeout.
  let boundedReads = false
  function read(offset, end) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('Stream closed'))
      rejectRead = reject
      // Cloud parts can wait 120 s for commit, then need time to download.
      timer = setTimeout(close, boundedReads ? 150000 : 45000)
      port.onmessage = ({ data }) => {
        clearTimeout(timer)
        rejectRead = null
        if (data == null) {
          close()
          reject(new Error('Movie unavailable'))
        } else resolve(data)
      }
      if (offset === undefined) client.postMessage({ stream: key }, [port2])
      else port.postMessage(boundedReads ? { offset, end } : offset)
    })
  }
  request.signal.addEventListener('abort', close, { once: true })
  const metadata = await read()
  const { size, type } = metadata
  boundedReads = metadata.boundedReads === true
  const value = request.headers.get('Range')
  const bounds = range(value, size)
  if (!bounds) {
    close()
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': 'bytes */' + size },
    })
  }
  const [start, end] = bounds
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type': type,
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  }
  if (value)
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  let cursor = start
  const head = request.method === 'HEAD'
  if (head) close()
  const body = head
    ? null
    : new ReadableStream({
        async pull(controller) {
          const chunk = await read(cursor, end)
          // Both direct-cloud ArrayBuffers and peer-stream Uint8Arrays are valid.
          const bytes = new Uint8Array(
            chunk.buffer || chunk,
            chunk.byteOffset || 0,
            chunk.byteLength,
          ).subarray(0, end - cursor + 1)
          if (!bytes.byteLength) {
            close()
            throw new Error('Empty movie range')
          }
          cursor += bytes.byteLength
          controller.enqueue(bytes)
          if (cursor > end) {
            close()
            controller.close()
          }
        },
        cancel: close,
      })
  return new Response(body, { status: value ? 206 : 200, headers })
}
