import { chromium } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, openSync, closeSync, writeSync } from 'node:fs'
test('two viewers connect, stream, call, chat and share controls', async (t) => {
  const dir = mkdtempSync(tmpdir() + '/moon-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = dir + '/test.mp4'
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=' + (process.env.SOURCE || '640x360:rate=30'),
    '-t',
    process.env.LENGTH || '20',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '32',
    '-threads',
    '4',
    '-movflags',
    'faststart',
    file,
  ])
  const sparse = Number(process.env.SPARSE)
  if (sparse) {
    const fd = openSync(file, 'r+')
    writeSync(fd, Buffer.from('MoonTogether'), 0, 12, sparse - 12)
    closeSync(fd)
  }
  const live = process.env.LIVE_ORIGIN
  if (live) {
    const origin = new URL(live)
    assert.equal(origin.protocol, 'https:')
    assert.equal(live, origin.origin, 'Use an HTTPS origin without a path')
  } else {
    const server = spawn(process.execPath, ['server.mjs'], {
      env: {
        ...process.env,
        PORT: process.env.TEST_PORT || '3131',
        STUN_URL: '',
      },
      stdio: 'inherit',
    })
    t.after(() => server.kill())
  }
  const b = await chromium.launch({
    executablePath: process.env.CHROME,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  })
  t.after(() => b.close())
  const h = await b.newPage({ viewport: { width: 1440, height: 900 } }),
    g = await b.newPage({ viewport: { width: 390, height: 844 } })
  for (const p of [h, g]) {
    p.setDefaultTimeout(45000)
    await p.addInitScript(() => {
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(config) {
          super(config)
          window.testConnection = this
        }
      }
    })
    p.on('pageerror', (e) => console.error(e.message))
    p.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().split('#')[0])
    })
  }
  const url = live
    ? live + '/'
    : 'http://127.0.0.1:' + (process.env.TEST_PORT || '3131') + '/'
  const deadline = Date.now() + (live ? 120000 : 10000)
  let healthy = false
  do {
    const response = await fetch(url + 'health', {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    }).catch(() => null)
    healthy = response?.status === 204
    if (healthy) break
    await new Promise((resolve) => setTimeout(resolve, live ? 2000 : 100))
  } while (Date.now() < deadline)
  assert.ok(healthy, 'The signaling server health endpoint did not return 204')
  if (process.env.OUTAGE)
    await h.addInitScript(() => {
      // Delay the sender's file reads without mocking WebRTC or the decoder.
      const read = Blob.prototype.arrayBuffer
      Blob.prototype.arrayBuffer = async function () {
        if (this.size > 32000) {
          const delay = Math.max(0, (window.resumeAt || 0) - performance.now())
          await new Promise((resolve) =>
            setTimeout(resolve, delay + 430 + Math.random() * 150),
          )
        }
        return read.call(this)
      }
    })
  await h.goto(url)
  // Responsive browser viewport checks (not physical device or TV certification).
  await h.click('#joinToggle')
  for (const [width, height] of [[320,568],[390,844],[844,390],[768,1024],[1024,768],[1440,900],[1920,1080],[3840,2160]]) {
    await h.setViewportSize({ width, height })
    const result = await h.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > innerWidth + 1
      const selectors = ['#entry','#create','#joinToggle','#joinEntry','#joinNickname','#joinLink','#joinPin','#joinEntry button[type=submit]']
      const fields = [...document.querySelectorAll('#entry > label > div')].map(e=>e.getBoundingClientRect())
      return { overflow, aligned: Math.abs(fields[0].top-fields[1].top)<1 && Math.abs(fields[0].height-fields[1].height)<1, clipped: selectors.filter(selector => {
        const e = document.querySelector(selector), r=e?.getBoundingClientRect()
        return !r || r.width <= 0 || r.left < -1 || r.right > innerWidth + 1
      }) }
    })
    assert.equal(result.aligned, true, 'misaligned nickname and password at ' + width + 'x' + height)
    assert.equal(result.overflow, false, 'horizontal overflow at ' + width + 'x' + height)
    assert.deepEqual(result.clipped, [], 'clipped controls at ' + width + 'x' + height)
    console.log('Responsive landing + Join checked', width + 'x' + height)
  }
  // Desktop-mode mobile landscape uses a wider CSS viewport and touch input.
  const landscape = await b.newPage({ viewport:{width:980,height:430}, isMobile:true, hasTouch:true })
  await landscape.goto(url)
  await landscape.click('#joinToggle')
  await landscape.evaluate(() => window.scrollTo(0,0))
  await landscape.mouse.move(490,330)
  await landscape.mouse.wheel(0,2200)
  await landscape.waitForFunction(() => window.scrollY > 0)
  await landscape.waitForFunction(() => {
    const footer = document.querySelector('.site-credit').getBoundingClientRect()
    return footer.top >= 0 && footer.bottom <= innerHeight + 2
  })
  const mobileCdp = await landscape.context().newCDPSession(landscape)
  await mobileCdp.send('Emulation.setPageScaleFactor', {pageScaleFactor:2})
  await mobileCdp.send('Emulation.setPageScaleFactor', {pageScaleFactor:1})
  await landscape.evaluate(() => window.scrollTo(0,0))
  await landscape.mouse.wheel(0,2000)
  await landscape.waitForFunction(() => {
    const footer = document.querySelector('.site-credit').getBoundingClientRect()
    return window.scrollY > 0 && footer.bottom <= innerHeight+2 && document.documentElement.scrollWidth <= innerWidth+1
  })
  await landscape.close()
  await h.setViewportSize({ width: 1440, height: 900 })
  await h.click('#joinToggle')
  // Keep decorative animation off for reduced-motion users and out of the movie room.
  assert.equal(await h.locator('.meteor').count(), 3)
  assert.ok(await h.locator('.water-ripple').count() > 5)
  assert.equal(await h.locator('.meteor').first().evaluate(el => getComputedStyle(el).animationName), 'star-fall-visible')
  assert.equal(await h.locator('.cloud-drift').count(), 5)
  assert.equal(await h.locator('.cloud-drift').first().evaluate(el => getComputedStyle(el).animationName), 'cloud-drift')
  await h.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await h.locator('.meteor').first().evaluate(el => getComputedStyle(el).animationName), 'none')
  assert.equal(await h.locator('.cloud-drift').first().evaluate(el => getComputedStyle(el).animationName), 'none')
  await h.emulateMedia({ reducedMotion: 'no-preference' })
  await h.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  if (!process.env.SOURCE && !sparse)
    await h.screenshot({ path: 'docs/home.png' })
  const enter = async (p, n) => {
    await p.fill('#nickname', n)
    await p.click('#create')
  }
  const autoHost = await b.newPage()
  await autoHost.goto(url)
  await enter(autoHost, 'Auto Host')
  await autoHost.waitForFunction(() => !document.querySelector('#room').hidden)
  assert.match(await autoHost.locator('#pin').inputValue(), /^MT-[a-f0-9]{24}$/)
  await autoHost.close()
  await h.fill('#pin', 'Moon-Lake 74!')
  await enter(h, 'Luna')
  assert.equal(await h.locator('#room #play').evaluate(el => getComputedStyle(el).animationName), 'none')
  assert.equal(await h.locator('#home').evaluate(el => getComputedStyle(el).display), 'none')
  // A media-only accept filter can force Android's Photos picker; allow device files.
  assert.equal(await h.getAttribute('#file', 'accept'), null)
  await h.setInputFiles('#file', {name:'not-a-movie.txt', mimeType:'text/plain', buffer:Buffer.from('not video')})
  await h.waitForFunction(() => document.querySelector('#notice').textContent.includes('Select an MP4'))
  await h.setInputFiles('#file', file)
  await h.waitForFunction(() => movie.readyState >= 2)
  await h.click('#share')
  const invite = await h.evaluate(() => navigator.clipboard.readText())
  assert.ok(invite.startsWith(url + '#'))
  assert.equal(await h.locator('#inviteLink').inputValue(), invite)
  assert.equal(await h.locator('#invitePassword').inputValue(), 'Moon-Lake 74!')
  assert.equal(await h.locator('#invitePassword').getAttribute('type'), 'password')
  await h.click('#inviteRevealPassword')
  assert.equal(await h.locator('#invitePassword').getAttribute('type'), 'text')
  const roomId = await h.locator('#inviteRoomId').inputValue()
  assert.match(roomId, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$/)
  await h.click('#inviteClose')
  assert.equal(await h.locator('#invitePanel').isVisible(), false)
  await g.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url)
        window.testSocket = this
      }
    }
  })
  await g.goto(url)
  await g.click('#joinToggle')
  await g.fill('#joinNickname', 'Sol')
  await g.fill('#joinLink', roomId.toLowerCase().replace(/-/g, ''))
  await g.fill('#joinPin', 'Moon-Lake 74!')
  const start = Date.now()
  await g.click('#joinEntry button[type=submit]')
  await g.waitForFunction(() => !document.querySelector('#room').hidden)
  const inspect = async () => {
    for (const p of [h, g])
      console.log(
        await p.evaluate(() => [
          document.querySelector('#status').textContent,
          ready.textContent,
          notice.textContent,
          movie.readyState,
          movie.currentTime,
          stats.textContent.slice(0, 300),
        ]),
      )
  }
  try {
    await g.waitForFunction(() => movie.readyState >= 3)
    console.log('guest playable ms', Date.now() - start)
    if (sparse) {
      const tail = await g.evaluate(async () => {
        const r = await fetch(movie.src, { headers: { Range: 'bytes=-12' } })
        return [r.status, r.headers.get('content-range'), await r.text()]
      })
      assert.deepEqual(tail, [
        206,
        'bytes ' + (sparse - 12) + '-' + (sparse - 1) + '/' + sparse,
        'MoonTogether',
      ])
      return
    }
    await g.fill('#message', 'Hello 🌙')
    await g.click('#send')
    await h.getByText('Hello 🌙', { exact: false }).first().waitFor()
    for (const p of [g, h]) {
      await p.click('#cam')
      await p.click('#mic')
    }
    for (const viewer of [g, h])
      await viewer.waitForFunction(
        () =>
          remote.videoWidth > 0 &&
          remote.srcObject.getAudioTracks().some((t) => !t.muted),
      )
    const gif = execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=96x64:rate=5',
      '-t',
      '1',
      '-f',
      'gif',
      'pipe:1',
    ])
    const meme = await g.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 256
      canvas.height = 96
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#241730'
      ctx.fillRect(0, 0, 256, 96)
      ctx.font = 'bold 19px sans-serif'
      ctx.fillStyle = '#ffbad0'
      ctx.fillText('One more episode?', 16, 38)
      ctx.fillText('It’s only 3 AM.', 16, 66)
      return canvas.toDataURL().split(',')[1]
    })
    async function social() {
      await g.setInputFiles('#image', {
        name: 'motion.gif',
        mimeType: 'image/gif',
        buffer: gif,
      })
      await h.waitForFunction(
        () => document.querySelector('#messages img')?.naturalWidth === 96,
      )
      await g.setInputFiles('#image', {
        name: 'meme.png',
        mimeType: 'image/png',
        buffer: Buffer.from(meme, 'base64'),
      })
      await h.waitForFunction(
        () =>
          document.querySelectorAll('#messages img')[1]?.naturalWidth === 256,
      )
      await h
        .locator('#messages button[aria-label="Love message"]')
        .first()
        .click()
      await g.waitForFunction(() =>
        document.querySelector('#messages').textContent.includes('♥'),
      )
      await h.locator('#messages button[aria-label="Reply"]').first().click()
      await h.fill('#message', 'Movie night!')
      await h.click('#send')
      await g.waitForFunction(() =>
        document
          .querySelector('#messages')
          .textContent.includes('Movie night!'),
      )
      await g.locator('[data-emoji]').first().click()
      await h.waitForSelector('#effects span')
    }
    await g.locator('[data-emoji]').first().click()
    await h.waitForSelector('#effects span')
    await h.evaluate(() => {
      volume.value = '0.25'
      volume.dispatchEvent(new Event('input'))
      callVolume.value = '0.75'
      callVolume.dispatchEvent(new Event('input'))
    })
    assert.deepEqual(
      await h.evaluate(() => [movie.volume, remote.volume]),
      [0.25, 0.75],
    )
    assert.deepEqual(
      await g.evaluate(() => [movie.volume, remote.volume]),
      [1, 1],
    )
    await h.click('#fullscreen')
    await h.waitForFunction(() => document.fullscreenElement === movie)
    await h.evaluate(() => document.exitFullscreen())
    const tile = h.locator('#float')
    const pos = await tile.boundingBox()
    await h.mouse.move(pos.x + 15, pos.y + 15)
    await h.mouse.down()
    await h.mouse.move(pos.x - 35, pos.y + 60, { steps: 4 })
    await h.mouse.up()
    assert.ok((await tile.boundingBox()).x < pos.x)
    await h.click('#theater')
    await h.waitForSelector('#room.theater')
    await h.click('#theater')
    for (const p of [g, h])
      await p.evaluate(() => {
        window.stalls = []
        window.stallMs = 0
        movie.addEventListener('playing', () => {
          if (window.waitingAt)
            window.stallMs += performance.now() - window.waitingAt
          window.waitingAt = 0
        })
        movie.addEventListener('waiting', () => {
          if (movie.currentTime > 0) {
            stalls.push(performance.now())
            window.waitingAt ||= performance.now()
          }
        })
      })
    const cdp = await b.newBrowserCDPSession()
    const cpu = async () =>
      (await cdp.send('SystemInfo.getProcessInfo')).processInfo.reduce(
        (sum, p) => sum + p.cpuTime,
        0,
      )
    const before = await cpu(),
      begin = Date.now()
    for (const viewer of [g, h])
      await viewer.evaluate(() => {
        window.decodeTimes = []
        window.videoDelays = []
        function sample(now, meta) {
          if (Number.isFinite(meta.processingDuration))
            decodeTimes.push(meta.processingDuration * 1000)
          if (decodeTimes.length < 200) movie.requestVideoFrameCallback(sample)
        }
        function callFrame(now, meta) {
          if (Number.isFinite(meta.captureTime))
            videoDelays.push(now - meta.captureTime)
          if (videoDelays.length < 100)
            remote.requestVideoFrameCallback(callFrame)
        }
        movie.requestVideoFrameCallback(sample)
        remote.requestVideoFrameCallback(callFrame)
      })
    await g.click('#play')
    await h.waitForFunction(() => movie.currentTime > 1)
    await g.waitForFunction(() => movie.currentTime > 1)
    if (!process.env.SOURCE || process.env.SOCIAL) await social()
    if (process.env.OUTAGE) {
      const freeze = Date.now()
      await h.evaluate(() => {
        window.resumeAt = performance.now() + 8000
      })
      await g.evaluate(() => {
        const scrub = document.querySelector('#seek')
        scrub.value = '62'
        scrub.dispatchEvent(new Event('change'))
      })
      await h.waitForFunction(() => movie.currentTime >= 62 && movie.paused)
      await g.waitForFunction(() => movie.paused)
      await new Promise((resolve) => setTimeout(resolve, 3000))
      for (const p of [h, g]) assert.ok(await p.evaluate(() => movie.paused))
      await g.waitForFunction(() => movie.currentTime > 63 && !movie.paused)
      await h.waitForFunction(() => movie.currentTime > 63 && !movie.paused)
      console.log('recovered both after ms', Date.now() - freeze)
    }
    if (!process.env.SOURCE && !sparse)
      await h.screenshot({ path: 'docs/room.png' })
    for (let i = 0; i < Number(process.env.SAMPLES || 5); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const sample = await Promise.all(
        [h, g].map((p) =>
          p.evaluate(() => ({
            time: movie.currentTime,
            dropped: movie.getVideoPlaybackQuality().droppedVideoFrames,
            stalls: stalls.length,
            stallMs: Math.round(window.stallMs),
            heap: performance.memory?.usedJSHeapSize,
          })),
        ),
      )
      console.log('sample', JSON.stringify(sample))
    }
    console.log(
      'browser CPU cores',
      ((((await cpu()) - before) * 1000) / (Date.now() - begin)).toFixed(2),
    )
    for (const p of [g, h])
      console.log(
        'profile',
        JSON.stringify(
          await p.evaluate(async () => {
            const median = (a) =>
              a.sort((a, b) => a - b)[Math.floor(a.length / 2)] ?? null
            const r = {
              decodeMs: median(decodeTimes),
              callVideoMs: median(videoDelays),
            }
            for (const s of (await testConnection.getStats()).values()) {
              if (s.type === 'remote-inbound-rtp' && s.roundTripTime != null)
                r[s.kind + 'RttMs'] = 1000 * s.roundTripTime
              if (s.type === 'inbound-rtp' && s.jitterBufferEmittedCount)
                r[s.kind + 'JitterBufferMs'] =
                  (s.jitterBufferDelay * 1000) / s.jitterBufferEmittedCount
            }
            return r
          }),
        ),
      )
    await inspect()
    for (const viewer of [g, h])
      assert.ok(
        await viewer.evaluate(
          () =>
            remote.videoWidth > 0 &&
            remote.srcObject.getAudioTracks().some((t) => !t.muted),
        ),
      )
    await h.click('#play')
    await g.waitForFunction(() => movie.paused)
    await h.getByText('Viewing settings', { exact: true }).click()
    if (!process.env.SOURCE) {
      await h.check('#duck')
      await h.waitForFunction(() => movie.volume < 0.25)
      await h.uncheck('#duck')
      await h.selectOption('#buffer', '60')
      await g.waitForFunction(
        () => document.querySelector('#buffer').value === '60',
      )
      await h.setInputFiles('#sidecar', {
        name: 'caption.vtt',
        mimeType: 'text/vtt',
        buffer: Buffer.from(
          'WEBVTT\n\n00:00:00.000 --> 00:00:19.000\nMoonTogether\n',
        ),
      })
      await h.waitForFunction(() => movie.textTracks[0]?.cues?.length === 1)
      await h.selectOption('#captions', '-1')
      await h.click('#lock')
      await h.click('#lock')
      await g.click('#closeChat')
      await g.click('#chatToggle')
      await g.click('#flip')
      await g.waitForFunction(() =>
        local.srcObject.getVideoTracks().some((t) => t.readyState === 'live'),
      )
    }
    await h.check('#hostOnly')
    await g.waitForFunction(() => document.querySelector('#forward').disabled)
    await h.uncheck('#hostOnly')
    await g.waitForFunction(() => !document.querySelector('#forward').disabled)
    await g.click('#forward')
    await h.waitForFunction(() => movie.currentTime > 12)
    await g.waitForFunction(() => movie.currentTime > 12)
    await g.setViewportSize({ width: 844, height: 390 })
    await g.waitForFunction(
      () => document.documentElement.scrollWidth <= innerWidth,
    )
    await g.setViewportSize({ width:980, height:430 })
    await g.evaluate(() => window.scrollTo(0,0))
    await g.mouse.move(490,330)
    await g.mouse.wheel(0,2000)
    await g.waitForFunction(() => window.scrollY > 0)
    await g.waitForFunction(() => {
      const box = document.querySelector('#room details:last-of-type').getBoundingClientRect()
      return box.width > 0 && box.bottom <= innerHeight + 2
    })
    await g.evaluate(() => window.testSocket.close())
    await h.waitForFunction(() =>
      document.querySelector('#status').textContent.includes('Waiting'),
    )
    await g.waitForFunction(
      () =>
        movie.readyState >= 3 &&
        document.querySelector('#status').textContent.includes('Luna'),
    )
    await g.waitForFunction(() => movie.currentTime > 12)
    if (!process.env.SOURCE) {
      await g.click('#leave')
      await h.waitForFunction(
        () =>
          document.querySelector('#lock').getAttribute('aria-pressed') ===
            'true' &&
          local.srcObject === null &&
          document.querySelector('#mic').getAttribute('aria-pressed') ===
            'false',
      )
    }
  } catch (e) {
    await inspect()
    throw e
  }
})
