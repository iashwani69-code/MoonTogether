// Desktop engines with phone-sized viewports. No device user agent overrides.
import { chromium, webkit } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const root = mkdtempSync(tmpdir() + '/browser-')
const url = 'http://127.0.0.1:3672'
const relay = process.env.TURNSERVER
  ? (await import('./turn.mjs')).startTurn(root)
  : null
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: '3672', STUN_URL: '', ...relay?.options },
})
const engines = {}
try {
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=480x270:rate=25',
    '-t',
    '20',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-movflags',
    '+faststart',
    root + '/video.mp4',
  ])
  engines.C = await chromium.launch({
    args: [
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  })
  engines.W = await webkit.launch({ executablePath: process.env.WEBKIT_PATH })
  for (const pair of process.argv.slice(2).length
    ? process.argv.slice(2)
    : ['CC', 'CW', 'WC', 'WW']) {
    const pages = []
    try {
      for (const key of pair) {
        const p = await engines[key].newPage({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
        })
        pages.push(p)
        p.setDefaultTimeout(22000)
        p.on('pageerror', (e) => console.log('error', key, e.message))
        await p.addInitScript(() => {
          window.peers = []
          const PC = window.RTCPeerConnection
          window.RTCPeerConnection = class extends PC {
            constructor(options) {
              super(options)
              const entry = { pc: this, types: [] }
              window.peers.push(entry)
              this.addEventListener('icecandidate', (e) =>
                entry.types.push(e.candidate?.type || 'end'),
              )
            }
          }
          Object.defineProperty(navigator, 'share', {
            value: async ({ url }) => (window.invite = url),
          })
        })
      }
      const [h, g] = pages
      const enter = async (p, who) => {
        await p.fill('#nickname', who)
        await p.click('#create')
      }
      await h.goto(url)
      await enter(h, 'A')
      await h.setInputFiles('#file', root + '/video.mp4')
      await h.waitForFunction(() => movie.readyState >= 2)
      await h.click('#share')
      const link = await h.evaluate(() => window.invite)
      assert.ok(link?.startsWith(locationPrefix()))
      function locationPrefix() {
        return url + '/#'
      }
      await g.goto(link)
      await enter(g, 'B')
      await g.waitForFunction(() => movie.readyState >= 3)
      await g.click('#play')
      for (const p of pages)
        await p.waitForFunction(() => movie.currentTime > 1)
      await h.click('#play')
      await g.waitForFunction(() => movie.paused)
      await g.click('#forward')
      for (const p of pages) {
        await p.waitForFunction(() => movie.currentTime > 10)
        await p.setViewportSize({ width: 844, height: 390 })
        await p.click('#theater')
        await p.waitForFunction(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector('#room').classList.contains('theater'),
        )
      }
      console.log(pair, 'PASS')
    } catch (e) {
      console.log(pair, 'FAIL', e.stack.split('\n').slice(0, 3))
      for (const p of pages)
        console.log(
          await p
            .evaluate(() => [
              document.querySelector('#status')?.textContent,
              document.querySelector('#notice')?.textContent,
              document.querySelector('#movie')?.readyState,
              JSON.stringify(
                window.peers?.map(({ pc, types }) => [
                  pc.iceConnectionState,
                  pc.signalingState,
                  types,
                ]),
              ),
            ])
            .catch(() => null),
        )
      process.exitCode = 1
    } finally {
      await Promise.all(pages.map((p) => p.close()))
    }
  }
} finally {
  await Promise.all(Object.values(engines).map((b) => b.close()))
  relay?.turn.kill()
  server.kill()
  rmSync(root, { recursive: true, force: true })
}
