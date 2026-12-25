// Browser-entry regression: mock only the native picker using Playwright's
// disposable fake devices; WebRTC routing and the user-facing UI remain real.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'

test('desktop screen-only room: consent, capture, audio, stop and disconnect', { timeout: 90000 }, async (t) => {
  const port = process.env.SCREEN_SHARE_TEST_PORT || '3134'
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: port, STUN_URL: '' }, stdio: 'inherit',
  })
  t.after(() => server.kill())
  const url = 'http://127.0.0.1:' + port + '/'
  for (let attempts = 0; ; attempts++) {
    if ((await fetch(url + 'health').catch(() => null))?.status === 204) break
    assert.ok(attempts < 100, 'screen-share test server did not start')
    await new Promise(r => setTimeout(r, 100))
  }
  const headers = (await fetch(url)).headers
  assert.match(headers.get('permissions-policy'), /display-capture=\(self\)/)
  const b = await chromium.launch({
    executablePath: process.env.CHROME,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  t.after(() => b.close())
  const host = await b.newPage({ viewport: { width: 1440, height: 900 } })
  const guest = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  host.setDefaultTimeout(15000)
  guest.setDefaultTimeout(15000)
  await host.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await host.addInitScript(() => {
    window.displayRequests = 0
    window.displayMode = 'cancel'
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: async () => {
        window.displayRequests++
        if (window.displayMode === 'cancel') throw new DOMException('Dismissed', 'NotAllowedError')
        const captured = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: window.displayMode === 'audio',
        })
        window.displayFixture = captured
        return captured
      },
    })
  })
  await guest.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: undefined })
  })
  await host.goto(url)
  await host.fill('#nickname', 'Screen fixture host')
  await host.fill('#pin', 'Private desktop test')
  await host.click('#create')
  await host.click('#screenShare')
  assert.match(await host.locator('#notice').innerText(), /Wait|wait|invite/i)
  assert.equal(await host.evaluate(() => window.displayRequests), 0)
  // Invite without selecting any file.
  await host.click('#share')
  await host.locator('#inviteRoomId').waitFor({ state: 'visible' })
  const roomId = await host.locator('#inviteRoomId').inputValue()
  await host.click('#inviteClose')
  await guest.goto(url)
  await guest.click('#joinToggle')
  await guest.fill('#joinNickname', 'Mobile receiver')
  await guest.fill('#joinLink', roomId)
  await guest.fill('#joinPin', 'Private desktop test')
  await guest.click('#joinEntry button[type=submit]')
  await host.waitForFunction(() => document.querySelector('#status').textContent.includes('Mobile receiver'))
  await guest.waitForFunction(() => document.querySelector('#status').textContent.includes('Screen fixture host'))
  assert.equal(await host.evaluate(() => window.displayRequests), 0)
  await guest.click('#screenShare')
  assert.match(await guest.locator('#notice').innerText(), /desktop browser/i)
  await host.click('#cam')
  await host.click('#mic')
  await host.waitForFunction(() => local.srcObject.getTracks().length === 2)
  // Keep a microphone and the other camera active so the floating tile cannot
  // simply disappear: the remote's stale video frame specifically must hide.
  await guest.click('#cam')
  await guest.waitForFunction(() => local.srcObject?.getVideoTracks().length === 1)
  await host.waitForFunction(() => !remote.hidden && remote.videoWidth > 0)
  await guest.waitForFunction(() => !remote.hidden && remote.videoWidth > 0)
  await host.click('#cam')
  await guest.waitForFunction(() => remote.hidden && !local.hidden &&
    remote.srcObject?.getAudioTracks().some(t => !t.muted))
  assert.ok(await guest.locator('#local').isVisible())
  await host.click('#cam')
  await guest.waitForFunction(() => !remote.hidden && remote.videoWidth > 0)
  await guest.click('#cam')
  await host.waitForFunction(() => remote.hidden && !local.hidden)
  await host.click('#screenShare')
  await host.waitForFunction(() => document.querySelector('#notice').textContent.includes('cancelled'))
  assert.equal(await host.locator('#screenShare').getAttribute('aria-pressed'), 'false')
  // Cancelling the native picker does not interrupt the existing camera/mic.
  assert.equal(await host.evaluate(() => local.srcObject.getTracks().filter(t => t.readyState === 'live').length), 2)
  assert.equal(await host.evaluate(() => window.displayRequests), 1)
  await host.evaluate(() => {
    window.previousDevices = local.srcObject.getTracks()
    window.displayMode = 'video'
  })
  await host.click('#screenShare')
  await host.waitForFunction(() => document.querySelector('#screenShare').getAttribute('aria-pressed') === 'true')
  assert.match(await host.locator('#screenShareStatus').innerText(), /no shared audio/)
  assert.equal(await host.evaluate(() => window.previousDevices.every(t => t.readyState === 'ended')), true)
  await guest.waitForSelector('#float.partner-screen')
  await guest.waitForFunction(() => remote.videoWidth > 0)
  assert.ok(await guest.locator('#partnerShareLabel').isVisible())
  assert.equal(await host.locator('#cam').isDisabled(), true)
  await host.click('#screenShare')
  await host.waitForFunction(() => window.displayFixture.getTracks().every(t => t.readyState === 'ended'))
  await guest.waitForSelector('#float.partner-screen', { state: 'detached' })
  assert.equal(await host.locator('#cam').getAttribute('aria-pressed'), 'false')
  assert.equal(await host.locator('#mic').getAttribute('aria-pressed'), 'false')
  await host.evaluate(() => { window.displayMode = 'audio' })
  await host.click('#screenShare')
  await host.waitForFunction(() => document.querySelector('#screenShare').getAttribute('aria-pressed') === 'true')
  assert.match(await host.locator('#screenShareStatus').innerText(), /shared audio on/)
  await guest.waitForFunction(() => remote.srcObject?.getAudioTracks().some(t => !t.muted))
  // Browser-owned stop event: the app must also end the shared audio.
  await host.evaluate(() => {
    const track = window.displayFixture.getVideoTracks()[0]
    track.stop()
    track.dispatchEvent(new Event('ended'))
  })
  await host.waitForFunction(() => window.displayFixture.getTracks().every(t => t.readyState === 'ended') &&
    document.querySelector('#screenShare').getAttribute('aria-pressed') === 'false')
  await guest.waitForSelector('#float.partner-screen', { state: 'detached' })
  await host.click('#screenShare')
  await host.waitForFunction(() => document.querySelector('#screenShare').getAttribute('aria-pressed') === 'true')
  await guest.waitForSelector('#float.partner-screen')
  await guest.click('#leave')
  await host.waitForFunction(() => window.displayFixture.getTracks().every(t => t.readyState === 'ended') &&
    document.querySelector('#screenShare').getAttribute('aria-pressed') === 'false')
  assert.equal(await host.evaluate(() => window.displayRequests), 4)
})
