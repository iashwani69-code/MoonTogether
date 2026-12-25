import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { CHUNK } from '../cloud-media.mjs'

const bucket = 'moontogether-private-5274'
const storage = 'https://' + bucket + '.t3.storage.dev'
const code = 'synthetic-beta-test'
const pin = 'two-viewers-test'

for (const small of [true, false])
test(small ? 'Small private MP4 survives host and guest reload, Back and page restoration'
  : 'Direct cloud MP4 plays before upload finishes and accepts guest controls',
  { timeout: 150000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'moon-direct-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'fixture.mp4')
    execFileSync('ffmpeg', [
      '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', small ? '3' : '25',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '3', '-g', '24',
      '-b:v', '7500k', '-minrate', '7500k', '-maxrate', '7500k', '-bufsize', '15M',
      '-x264-params', 'nal-hrd=cbr', '-c:a', 'aac', '-movflags', '+faststart', file,
    ])
    const movie = readFileSync(file)
    assert.ok(small ? movie.length >= 2e6 && movie.length <= 4e6 : movie.length >= 20 * 2 ** 20 && movie.length <= 30 * 2 ** 20)
    t.diagnostic('Synthetic 1080p H.264/AAC faststart MP4, ' + movie.length + ' bytes')

    // Only the object store is emulated. Run the actual Worker, room, quota,
    // built frontend and service worker, with no external provider traffic.
    const parts = new Map()
    const hold = Promise.withResolvers()
    t.after(() => hold.resolve())
    let expired = 0
    let interrupted = false
    const stale = new Set(['/host', '/guest'])
    const mf = new Miniflare(convertV4MiniflareOptions({
      name: 'moon-direct-player', host: '127.0.0.1', port: 0,
      modules: ['worker.mjs', 'cloud-media.mjs', 'tigris-cloud.mjs'].map(
        path => ({ type: 'ESModule', path }),
      ),
      compatibilityDate: '2026-12-25', compatibilityFlags: ['nodejs_compat'],
      durableObjects: { ROOMS: { className: 'Room', useSQLite: true } },
      bindings: {
        CLOUD_UPLOAD_ENABLED: 'true',
        TIGRIS_BUCKET: bucket, TIGRIS_ACCESS_KEY: 'FAKEACCESS', TIGRIS_SECRET_KEY: 'fixture-only',
        CLOUD_HOST_CODE_HASH: createHash('sha256').update(code).digest('hex'),
      },
      async outboundService(request) {
        const url = new URL(request.url)
        assert.equal(url.origin, storage)
        const bytes = parts.get(url.pathname)
        if (!bytes) return new Response(null, { status: 404 })
        assert.ok(['GET', 'HEAD'].includes(request.method))
        return new Response(request.method === 'HEAD' ? null : bytes, {
          headers: { 'Content-Length': String(bytes.length) },
        })
      },
      serviceBindings: {
        async ASSETS(request) {
          const url = new URL(request.url)
          const path = url.pathname
          if (path.startsWith('/host/') || path.startsWith('/guest/')) {
            assert.ok(url.searchParams.has('X-Amz-Signature'))
            const viewer = path.slice(0, path.indexOf('/', 1))
            const key = path.slice(viewer.length)
            if (request.method === 'PUT') {
              if (key.endsWith('/1')) await hold.promise
              assert.equal(request.headers.get('If-None-Match'), '*')
              parts.set(key, Buffer.from(await request.arrayBuffer()))
              return new Response(null, { status: 200 })
            }
            assert.equal(request.method, 'GET')
            if (stale.delete(viewer)) {
              expired++
              return new Response(null, { status: 403 })
            }
            if (!interrupted && viewer === '/guest' && key.endsWith('/1')) {
              interrupted = true
              return new Response(null, { status: 503 })
            }
            assert.ok(parts.has(key))
            return new Response(parts.get(key))
          }
          const name = path === '/' ? '/index.html' : path
          const type = { html: 'text/html', js: 'text/javascript', css: 'text/css',
            svg: 'image/svg+xml' }[name.split('.').at(-1)]
          if (!type || !/^\/[a-zA-Z0-9_./-]+$/.test(name) || name.includes('..'))
            return new Response(null, { status: 404 })
          return new Response(readFileSync('dist' + name), { headers: { 'Content-Type': type } })
        },
      },
    }))
    t.after(() => mf.dispose())
    const origin = (await mf.ready).origin
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      args: ['--host-resolver-rules=MAP *.storage.dev ~NOTFOUND'],
    })
    t.after(() => browser.close())
    async function viewer(role) {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      })
      page.setDefaultTimeout(20000)
      page.on('response', res => {
        const url = new URL(res.url())
        if (res.status() >= 400 && res.status() !== 425)
          t.diagnostic([role, url.pathname.split('/')[1], url.searchParams.get('action'), res.status()].join(' '))
      })
      page.on('pageerror', err => t.diagnostic(role + ' ' + err.name))
      await page.addInitScript(({ storage, role }) => {
        // Route signed browser requests into the same in-memory store. Preserve
        // the real File/Blob body, headers, abort signals and response streams.
        const nativeFetch = window.fetch.bind(window)
        window.fetch = (input, init) => {
          const url = new URL(input, location.href)
          if (url.origin === storage && init.method === 'PUT' && url.pathname.endsWith('/' + window.pausePart)) {
            window.uploadHeld = true
            return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
          }
          if (url.origin === storage)
            return nativeFetch('/' + role + url.pathname + url.search, init)
          return nativeFetch(input, init)
        }
        window.RTCPeerConnection = class { constructor() { throw Error('No direct peer') } }
        // Inspect only message sizes, leaving the actual transfer list intact.
        window.transfers = []
        const post = MessagePort.prototype.postMessage
        MessagePort.prototype.postMessage = function (data, ...rest) {
          if (data instanceof Uint8Array) window.transfers.push(data.buffer.byteLength)
          return post.call(this, data, ...rest)
        }
      }, { storage, role })
      await page.goto(origin)
      return page
    }
    const host = await viewer('host'), guest = await viewer('guest')
    const both = fn => Promise.all([host, guest].map(page => page.waitForFunction(fn)))
    const playable = () => {
      const video = document.querySelector('#movie')
      return navigator.serviceWorker.controller && video.src.includes('/moon-stream/') &&
        video.readyState >= 2 && video.videoWidth === 1920 && !video.error
    }
    async function rejoin(page, navigation, role) {
      await navigation()
      await page.locator('#resumeRoom').waitFor()
      assert.ok((await page.textContent('#resumeLabel')).endsWith(role))
      assert.equal(new URL(page.url()).hash, '')
      assert.equal(await page.evaluate(([pin, code]) => {
        const data = sessionStorage.getItem('moontogether.room.v1')
        return !!data && !data.includes(pin) && !data.includes(code) &&
          !location.href.includes(JSON.parse(data).resume) &&
          !localStorage.getItem('moontogether.room.v1')
      }, [pin, code]), true)
      await page.tap('#resumeRoom')
      await page.waitForFunction(() => !document.querySelector('#room').hidden)
    }

    await host.fill('#nickname', 'Host')
    if (!small) await host.fill('#pin', pin)
    await host.tap('#create')
    await host.waitForFunction(() => history.state?.moonRoom)
    await host.tap('#share')
    const room = await host.inputValue('#inviteRoomId')
    const password = await host.inputValue('#invitePassword')
    await host.tap('#inviteClose')
    await guest.tap('#joinToggle')
    await guest.fill('#joinNickname', 'Guest')
    await guest.fill('#joinLink', room)
    await guest.fill('#joinPin', password)
    await guest.tap('#joinEntry button[type=submit]')
    await guest.waitForFunction(() => history.state?.moonRoom)
    await host.tap('#lock')
    await host.setInputFiles('#file', file)
    await host.fill('#cloudAccessCode', code)
    // Interrupt before the first PUT for the small movie and between parts
    // for the progressive one. No OS file handle survives a reload.
    await host.evaluate(index => { window.pausePart = index }, small ? 0 : 1)
    await host.tap('#cloudUpload')
    await host.waitForFunction(() => window.uploadHeld)
    assert.equal(parts.size, small ? 0 : 1)
    await rejoin(host, () => host.reload(), 'Host')
    await host.waitForFunction(() => document.querySelector('#uploadStatus').textContent.includes('same movie'))
    assert.equal(await host.getAttribute('#lock', 'aria-pressed'), 'true')
    await host.tap('#share')
    await host.locator('#invitePanel').waitFor()
    assert.ok(await host.inputValue('#inviteRoomId') === room)
    if (small) assert.ok(await host.inputValue('#invitePassword') === password)
    else assert.equal(await host.inputValue('#invitePassword'), '')
    await host.tap('#inviteClose')
    // A different selection must not put any bytes into this upload.
    await host.setInputFiles('#file', {name:'other.mp4', mimeType:'video/mp4', buffer:movie.subarray(0, 1024)})
    await host.fill('#cloudAccessCode', code)
    await host.tap('#cloudUpload')
    await host.waitForFunction(() => document.querySelector('#uploadStatus').textContent.includes('same file'))
    assert.equal(parts.size, small ? 0 : 1)
    await host.setInputFiles('#file', file)
    await host.fill('#cloudAccessCode', code)
    await host.tap('#cloudUpload')
    await both(playable)
    await both(() => !document.querySelector('#play').disabled)
    assert.equal(expired, 2)
    if (small) {
      await host.waitForFunction(() => document.querySelector('#cloudCancel').hidden)
      assert.equal(parts.size, 1)
      assert.ok([...parts.values()][0].equals(movie))
      for (const [page, role] of [[guest, 'Guest'], [host, 'Host']]) {
        await rejoin(page, () => page.goBack(), role)
        await both(playable)
        await both(() => !document.querySelector('#play').disabled)
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}))
          window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))
        })
        await rejoin(page, async () => {}, role)
        await both(playable)
        await both(() => !document.querySelector('#play').disabled)
      }
      await rejoin(guest, () => guest.reload(), 'Guest')
      await both(playable)
      await both(() => !document.querySelector('#play').disabled)
      await guest.tap('#play')
      await both(() => !movie.paused && movie.currentTime > 0.2)
      await host.tap('#leave')
      await host.locator('#create').waitFor()
      await guest.waitForFunction(() => !movie.hasAttribute('src') && movie.paused)
      for (const page of [host, guest])
        assert.equal(await page.evaluate(() => sessionStorage.getItem('moontogether.room.v1') === null), true)
      return
    }
    const readRange = (start, end) => guest.evaluate(async ([start, end]) => {
      const res = await fetch(document.querySelector('#movie').src, {
        headers: { Range: 'bytes=' + start + '-' + end },
      })
      if (res.status !== 206) throw Error('Missing partial response')
      return [...new Uint8Array(await res.arrayBuffer())]
    }, [start, end])
    assert.deepEqual(await readRange(0, 1), [...movie.subarray(0, 2)])
    assert.ok(await guest.evaluate(() => window.transfers.includes(2)))
    await both(() => !document.querySelector('#play').disabled)
    await guest.tap('#play')
    await both(() => !movie.paused && movie.currentTime > 0.5)
    assert.equal(parts.size, 1, 'video must start with only the first part')
    await guest.tap('#play')
    await both(() => movie.paused && document.querySelector('#play').textContent === 'Play')
    t.diagnostic('Both viewers played and paused with only the first 8 MiB committed')

    const waiting = guest.waitForResponse(res => res.status() === 425, { timeout: 10000 })
    const boundary = readRange(CHUNK - 3, CHUNK + 2)
    await waiting.finally(() => hold.resolve())
    assert.deepEqual(await boundary, [...movie.subarray(CHUNK - 3, CHUNK + 3)])
    assert.equal(interrupted, true)
    assert.ok(await guest.evaluate(() => window.transfers.every(size => size <= 1024 * 1024)))
    await host.waitForFunction(() => document.querySelector('#cloudCancel').hidden)
    assert.equal(parts.size, Math.ceil(movie.length / CHUNK))
    assert.ok(Buffer.concat([...parts.values()]).equals(movie))
    await guest.tap('#forward')
    await both(() => movie.paused && !movie.seeking && movie.currentTime >= 10)
    await guest.tap('#play')
    await both(() => !movie.paused && movie.currentTime > 12)
    await host.tap('#leave')
    await guest.waitForFunction(() => !movie.hasAttribute('src') && movie.paused &&
      document.querySelector('#play').disabled)
    t.diagnostic('Cross-part bytes, guest seek and resume, and guest teardown verified')
  })
