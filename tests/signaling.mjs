import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as pathJoin } from 'node:path'

const origin = 'http://127.0.0.1:3721'
const endpoint = 'ws://127.0.0.1:3721/signal'
const cloudflare = process.env.MOON_CLOUDFLARE_TEST === '1'
const routedEndpoint = (payload) => !cloudflare ? endpoint : endpoint + '?room=' + (typeof payload.token === 'string' && /^(?:[a-f0-9]{64}|v2-[a-f0-9]{20}|v2-[a-f0-9]{64})$/.test(payload.token) ? invite(payload.host ? guestKey(payload.token) : payload.token) : token())
const token = () => randomBytes(32).toString('hex')
const invite = (secret) => createHash('sha256').update(secret).digest('hex')
const guestKey = secret => secret.startsWith('v2-') ? 'v2-' + invite(secret).slice(0,20) : invite(secret)
const join = (key, host = false, pin = '1234', resume = token()) => ({
  type: 'join',
  token: key,
  host,
  pin,
  resume,
})

test(
  (cloudflare ? 'Cloudflare Worker' : 'Node server') + ': private rooms, lock, PIN, slot reservation, signaling isolation and cleanup',
  { timeout: cloudflare ? 45000 : 15000 },
  async (t) => {
    const temp = mkdtempSync(pathJoin(tmpdir(), 'moon-signaling-'))
    const args = cloudflare ? (process.env.MOON_WRANGLER_TEST ? ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--ip', '127.0.0.1', '--port', '3721', '--persist-to', temp] : ['test-support/workerd-server.mjs']) : ['server.mjs']
    const server = spawn(process.execPath, args, {
      env: {
        ...process.env,
        PORT: '3721',
        BIND_ADDR: '127.0.0.1',
        ORIGIN: origin,
        STUN_URL: '',
        TURN_URL: '',
        CLOUDFLARE_SEND_METRICS: 'false',
        WRANGLER_LOG: 'error',
      },
      stdio: 'inherit',
    })
    const sockets = []
    t.after(() => {
      for (const ws of sockets) ws.terminate()
      server.kill()
      rmSync(temp, {recursive: true, force: true})
    })
    for (let i = 0; i < (cloudflare ? 250 : 100); i++) {
      if (server.exitCode !== null) assert.fail('server exited')
      const res = await fetch(origin + '/health').catch(() => null)
      if (res?.status === 204) {
        assert.match(
          res.headers.get('content-security-policy'),
          /frame-ancestors 'none'/,
        )
        if (cloudflare && process.env.MOON_WRANGLER_TEST) {
          const page = await fetch(origin + '/')
          assert.equal(page.status, 200)
          assert.match(await page.text(), /MoonTogether/)
        }
        break
      }
      await delay(40)
    }
    const crossOrigin = new WebSocket(cloudflare ? endpoint + '?room=' + token() : endpoint, {
      origin: 'https://example.invalid',
    })
    await once(crossOrigin, 'error')

    async function open(payload, reject = false, overrideEndpoint) {
      const ws = new WebSocket(overrideEndpoint || routedEndpoint(payload), { origin })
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
    if (cloudflare) await open(join(secret, true), true, endpoint + '?room=' + token())
    const host = await open(join(secret, true))
    const other = await open(join(token(), true))
    await open(join(key, false, '0000'), true)
    await open(join(secret, true), true)
    host.write({ type: 'lock', value: true })
    await open(join(key), true)
    host.write({ type: 'lock', value: false })
    if (cloudflare) await open(join(key), true, endpoint + '?room=' + token())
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

    const noPasswordSecret = token()
    await open(join(noPasswordSecret, true, ''), true)
    const customSecret = token()
    const customPassword = 'Moon-Lake 74!'
    const customHost = await open(join(customSecret, true, customPassword))
    await open(join(invite(customSecret), false, 'moon-Lake 74!'), true)
    const customGuest = await open(join(invite(customSecret), false, customPassword))
    await customGuest.read('start')
    await customHost.read('start')
    customHost.write({ type: 'leave' })

    // Version 2 short guest token is distinct from the full host and resume secrets.
    const shortHostSecret = 'v2-' + token()
    const shortGuestKey = guestKey(shortHostSecret)
    const shortPassword = 'Private Moon 63!'
    const shortHost = await open(join(shortHostSecret, true, shortPassword))
    await open(join(shortGuestKey, true, shortPassword), true)
    await open(join(shortGuestKey, false, 'wrong'), true)
    const shortGuest = await open(join(shortGuestKey, false, shortPassword))
    await shortGuest.read('start')
    await shortHost.read('start')
    await open(join(shortGuestKey, false, shortPassword), true)
    shortHost.write({ type: 'leave' })

    // The resume message never carries a PIN or the host's creation token.
    const ownerToken = 'v2-' + token(), invitation = guestKey(ownerToken)
    const ownerResume = token(), partnerResume = token()
    const recover = (host, resume) => ({ type: 'resume', host, token: invitation, resume })
    const route = cloudflare ? endpoint + '?room=' + invite(invitation) : endpoint
    const restore = (host, resume, reject) => open(recover(host, resume), reject, route)
    await restore(true, ownerResume, true)
    const creator = await open(join(ownerToken, true, 'test-pin', ownerResume))
    await restore(false, partnerResume, true)
    const partner = await open(join(invitation, false, 'test-pin', partnerResume))
    await partner.read('start')
    await creator.read('start')
    creator.write({type:'lock', value:true})
    await restore(true, partnerResume, true)
    await restore(false, ownerResume, true)
    partner.terminate()
    await creator.read('away')
    await restore(false, token(), true)
    await open(join(invitation, false, 'test-pin'), true)
    const returned = await restore(false, partnerResume)
    await returned.read('start')
    await creator.read('start')
    creator.terminate()
    await returned.read('away')
    const recovered = await restore(true, ownerResume)
    await recovered.read('start')
    await returned.read('start')
    const replaced = once(returned,'close')
    const replacement = await restore(false, partnerResume)
    assert.equal((await replaced)[0],4001)
    await replacement.read('start')
    await recovered.read('start')
    replacement.write({type:'leave'})
    await recovered.read('departed')
    await restore(false, partnerResume, true)
    recovered.write({type:'lock',value:false})
    const afterUnlock = await open(join(invitation, false, 'test-pin'))
    await afterUnlock.read('start')
    await recovered.read('start')
    const closed = once(afterUnlock,'close')
    recovered.write({type:'leave'})
    assert.equal((await closed)[0],4001)
    await restore(true, ownerResume, true)

    const full = 'x'.repeat(60000)
    for (let i = 0; i < 18; i++) other.write({ type: 'invalid', full })
    assert.equal((await once(other, 'close'))[0], 4008)
  },
)
