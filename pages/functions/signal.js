// Same-origin signaling on the neutral Pages address. The movie data remains peer-to-peer.
const roomKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const reject = status => new Response(null, { status, headers: {'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'} })
export async function onRequest({request,env}) {
  const url = new URL(request.url)
  const route = url.searchParams.get('room')
  // Preview builds cannot reach the production room namespace, and browser cross-origin handshakes fail closed.
  if (!env.PAGES_ORIGIN || url.origin !== env.PAGES_ORIGIN ||
      request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
      request.headers.get('Origin') !== url.origin || !roomKey(route)) return reject(403)
  if (!env.ROOMS) return reject(503)
  return env.ROOMS.get(env.ROOMS.idFromName(route)).fetch(request)
}
