// Local integration only. Build dist first. Requires Chromium, ffmpeg and coturn.
import { chromium } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { startTurn } from './turn.mjs'
import { setTimeout as delay } from 'node:timers/promises'

test(
  'TURN-only movie, chat and audio/video over loopback',
  { timeout: 90000 },
  async (t) => {
    const dir = mkdtempSync(tmpdir() + '/moon-relay-')
    const file = dir + '/synthetic.mp4'
    const base = 'http://127.0.0.1:3722'
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const { turn, options } = startTurn(dir)
    const server = spawn(process.execPath, ['server.mjs'], {
      env: {
        ...process.env,
        BIND_ADDR: '127.0.0.1',
        PORT: '3722',
        ORIGIN: base,
        ...options,
      },
      stdio: 'inherit',
    })
    t.after(() => {
      server.kill()
      turn.kill()
    })
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30',
      '-t',
      '15',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '32',
      '-threads',
      '2',
      '-movflags',
      'faststart',
      file,
    ])
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
      ],
    })
    t.after(() => browser.close())
    assert.equal(turn.exitCode, null, 'coturn startup failed')
    assert.equal(server.exitCode, null, 'signaling startup failed')
    assert.ok((await fetch(base + '/health')).ok)
    const [host, guest] = await Promise.all([
      browser.newPage(),
      browser.newPage(),
    ])
    for (const p of [host, guest]) {
      p.setDefaultTimeout(30000)
      await p.addInitScript(() => {
        window.RTCPeerConnection = class extends RTCPeerConnection {
          constructor(config) {
            super({ ...config, iceTransportPolicy: 'relay' })
            window.testPeer = this
            this.onicecandidateerror = (e) => console.warn('ICE', e.errorCode)
          }
        }
      })
      p.on('console', (m) => {
        if (m.text().startsWith('ICE ')) console.log(m.text())
      })
    }
    async function enter(p, url, name) {
      await p.goto(url, { waitUntil: 'domcontentloaded' })
      await p.fill('#nickname', name)
      await p.click('#create')
    }
    await host.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await enter(host, base, 'Host')
    await host.setInputFiles('#file', file)
    await host.waitForFunction(() => movie.readyState >= 2)
    await host.click('#share')
    const invite = await host.evaluate(() => navigator.clipboard.readText())
    assert.ok(invite.startsWith(base + '/#'))
    const start = Date.now()
    await enter(guest, invite, 'Guest')
    await guest.waitForFunction(() => movie.readyState >= 3)
    console.log('Guest playable after joining (ms)', Date.now() - start)
    await guest.fill('#message', 'Through TURN')
    await guest.click('#send')
    await host.getByText('Through TURN').first().waitFor()
    for (const p of [host, guest]) {
      await p.click('#cam')
      await p.click('#mic')
    }
    await guest.click('#play')
    for (const p of [host, guest]) {
      await p.waitForFunction(
        () =>
          movie.currentTime > 2 &&
          remote.videoWidth > 0 &&
          remote.srcObject.getAudioTracks().some((track) => !track.muted),
      )
      const selected = await p.evaluate(async () => {
        const stats = await testPeer.getStats()
        const transport = [...stats.values()].find(
          (r) => r.type === 'transport' && r.selectedCandidatePairId,
        )
        const pair = stats.get(transport.selectedCandidatePairId)
        const local = stats.get(pair.localCandidateId)
        return {
          local: local.candidateType,
          remote: stats.get(pair.remoteCandidateId).candidateType,
          relayProtocol: local.relayProtocol,
          bytesReceived: pair.bytesReceived,
          bytesSent: pair.bytesSent,
        }
      })
      console.log(selected)
      assert.equal(selected.local, 'relay')
      assert.equal(selected.remote, 'relay')
      assert.ok(selected.bytesReceived > 0 && selected.bytesSent > 0)
    }
  },
)
