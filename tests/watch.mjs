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
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      PORT: process.env.TEST_PORT || '3131',
      STUN_URL: '',
    },
    stdio: 'inherit',
  })
  t.after(() => server.kill())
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
    p.on('pageerror', (e) => console.error(e.message))
    p.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().split('#')[0])
    })
  }
  const url = 'http://127.0.0.1:' + (process.env.TEST_PORT || '3131') + '/'
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url + 'health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await h.goto(url, { waitUntil: 'domcontentloaded' })
  await h.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  if (!process.env.SOURCE && !sparse)
    await h.screenshot({ path: 'docs/home.png' })
  const enter = async (p, n) => {
    await p.fill('#nickname', n)
    await p.click('#create')
  }
  await enter(h, 'Luna')
  await h.setInputFiles('#file', file)
  await h.waitForFunction(() => movie.readyState >= 2)
  await h.click('#share')
  const invite = await h.evaluate(() => navigator.clipboard.readText())
  assert.ok(invite.startsWith(url + '#'))
  await g.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url)
        window.testSocket = this
      }
    }
  })
  await g.goto(invite, { waitUntil: 'domcontentloaded' })
  const start = Date.now()
  await enter(g, 'Sol')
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
    for (const viewer of [g,h]) await viewer.waitForFunction(() =>
      remote.videoWidth > 0 && remote.srcObject.getAudioTracks().some(t=>!t.muted))
    await g.setInputFiles('#image', {
      name: 'heart.gif',
      mimeType: 'image/gif',
      buffer: Buffer.from(
        'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
        'base64',
      ),
    })
    await h.waitForFunction(
      () => document.querySelector('#messages img')?.naturalWidth === 1,
    )
    await g.locator('[data-emoji]').first().click()
    await h.waitForSelector('#effects span')
    await h.click('#theater')
    await h.waitForSelector('#room.theater')
    await h.click('#theater')
    for (const p of [g, h])
      await p.evaluate(() => {
        window.stalls = []
        window.stallMs = 0
        movie.addEventListener('playing', () => {
          if (window.waitingAt) window.stallMs += performance.now()-window.waitingAt
          window.waitingAt = 0
        })
        movie.addEventListener('waiting', () => {
          if (movie.currentTime > 0) {stalls.push(performance.now()); window.waitingAt ||= performance.now()}
        })
      })
    await g.click('#play')
    await h.waitForFunction(() => movie.currentTime > 1)
    await g.waitForFunction(() => movie.currentTime > 1)
    if (!process.env.SOURCE && !sparse)
      await h.screenshot({ path: 'docs/room.png' })
    for (let i = 0; i < Number(process.env.SAMPLES || 5); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const sample = await Promise.all(
        [h, g].map((p) =>
          p.evaluate(() => ({
            time: movie.currentTime,
            dropped: movie.getVideoPlaybackQuality().droppedVideoFrames,
            stalls: stalls.length, stallMs: Math.round(window.stallMs),
            heap: performance.memory?.usedJSHeapSize,
          })),
        ),
      )
      console.log('sample', JSON.stringify(sample))
    }
    await inspect()
    for (const viewer of [g,h]) assert.ok(await viewer.evaluate(()=>remote.videoWidth>0 && remote.srcObject.getAudioTracks().some(t=>!t.muted)))
    await h.click('#play')
    await g.waitForFunction(() => movie.paused)
    await h.locator('summary').first().click()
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
  } catch (e) {
    await inspect()
    throw e
  }
})
