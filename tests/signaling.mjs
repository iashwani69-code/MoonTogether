import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'

const origin = 'http://127.0.0.1:3721'
const endpoint = 'ws://127.0.0.1:3721/signal'
const token = () => randomBytes(32).toString('hex')
const invite = (secret) => createHash('sha256').update(secret).digest('hex')
const join = (key, host = false, pin = '1234', resume = token()) => ({
  type: 'join',
  token: key,
  host,
  pin,
  resume,
})

test(
  'private rooms, lock, PIN, slot reservation, signaling isolation and cleanup',
  { timeout: 15000 },
  async (t) => {
    const server = spawn(process.execPath, ['server.mjs'], {
      env: {
        ...process.env,
        PORT: '3721',
        BIND_ADDR: '127.0.0.1',
        ORIGIN: origin,
        STUN_URL: '',
        TURN_URL: '',
      },
      stdio: 'inherit',
    })
    const sockets = []
    t.after(() => {
      for (const ws of sockets) ws.terminate()
      server.kill()
    })
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) assert.fail('server exited')
      const res = await fetch(origin + '/health').catch(() => null)
      if (res?.status === 204) {
        assert.match(
          res.headers.get('content-security-policy'),
          /frame-ancestors 'none'/,
        )
        break
      }
      await delay(40)
    }
    const crossOrigin = new WebSocket(endpoint, {
      origin: 'https://example.invalid',
    })
    await once(crossOrigin, 'error')

    async function open(payload, reject = false) {
      const ws = new WebSocket(endpoint, { origin })
      sockets.push(ws)
      ws.received = []
      ws.on('message', (data) => ws.received.push(JSON.parse(data)))
      ws.write = (value) => ws.send(JSON.stringify(value))
      ws.read = async (type) => {
        for (let i = 0; !ws.received.length && i < 150; i++) await delay(10)
        const msg = ws.received.shift()
        assert.equal(msg?.type, type)
        return msg
      }
      await once(ws, 'open')
      ws.write(payload)
      if (reject) {
        const [code] = await once(ws, 'close')
        assert.equal(code, 4003)
      } else await ws.read('joined')
      return ws
    }

    const secret = token()
    const key = invite(secret)
    await open(join(key), true)
    await open(join('bad', true), true)
    const host = await open(join(secret, true))
    const other = await open(join(token(), true))
    await open(join(key, false, '0000'), true)
    await open(join(secret, true), true)
    host.write({ type: 'lock', value: true })
    await open(join(key), true)
    host.write({ type: 'lock', value: false })
    const payload = join(key)
    const guest = await open(payload)
    const { generation } = await guest.read('start')
    assert.equal((await host.read('start')).generation, generation)
    await open(join(key), true)
    host.write({ type: 'offer', sdp: 'stale', generation: generation - 1 })
    host.write({ type: 'offer', sdp: 'current', generation })
    assert.equal((await guest.read('offer')).sdp, 'current')
    host.write({ type: 'offer', sdp: 'duplicate', generation })
    host.write({
      type: 'ice',
      generation,
      candidate: {
        candidate: 'test',
        sdpMid: '0',
        sdpMLineIndex: 0,
        unknown: { extra: 'data' },
      },
    })
    assert.deepEqual((await guest.read('ice')).candidate, {
      candidate: 'test',
      sdpMid: '0',
      sdpMLineIndex: 0,
    })
    guest.write({ type: 'offer', sdp: 'wrong role', generation })
    guest.write({ type: 'answer', sdp: 'valid', generation })
    assert.equal((await host.read('answer')).sdp, 'valid')
    assert.equal(other.received.length, 0)

    guest.terminate()
    await host.read('away')
    await open(join(key), true)
    const resumed = await open(payload)
    assert.ok((await resumed.read('start')).generation > generation)
    await host.read('start')
    host.write({ type: 'leave' })
    assert.equal((await once(resumed, 'close'))[0], 4001)
    await open(payload, true)

    const ownerKey = token()
    const owner = await open(join(ownerKey, true))
    const visitor = await open(join(invite(ownerKey)))
    await visitor.read('start')
    await owner.read('start')
    visitor.write({ type: 'leave' })
    await owner.read('departed')
    await open(join(invite(ownerKey)), true)
    owner.write({ type: 'lock', value: false })
    const nextGuest = await open(join(invite(ownerKey)))
    await nextGuest.read('start')
    owner.write({ type: 'leave' })

    const protectedSecret = token()
    const protectedKey = invite(protectedSecret)
    const protectedHost = await open(join(protectedSecret, true))
    for (let i = 0; i < 5; i++)
      await open(join(protectedKey, false, '0000'), true)
    await open(join(protectedKey), true)
    protectedHost.write({ type: 'leave' })

    const full = 'x'.repeat(60000)
    for (let i = 0; i < 18; i++) other.write({ type: 'invalid', full })
    assert.equal((await once(other, 'close'))[0], 4008)
  },
)
