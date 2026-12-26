// Isolated feasibility proof, NOT a production player. No provider traffic or
// customer files. The existing MoonTogether player/upload/sync are untouched.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { chromium } from 'playwright'

const LIMIT = 2 * 1024 ** 2 // cap per fetched fragment; no parallel fragment loads
const seconds = 12
const lang = ['eng', 'hin']
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args])
const packetHashes = (file, stream) => {
  const input = file.endsWith('.m3u8') ? ['-allowed_extensions', 'ALL'] : []
  return JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', ...input, '-select_streams', stream, '-show_packets',
    '-show_data_hash', 'sha256', '-show_entries', 'packet=data_hash', '-of', 'json', file,
  ], { encoding: 'utf8' })).packets.map(p => p.data_hash)
}

function packageRendition(input, dir, selector) {
  mkdirSync(dir, { recursive: true })
  ff(['-i', input, '-map', selector, '-c', 'copy', '-f', 'hls', '-hls_time', '1',
    '-hls_list_size', '0', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', join(dir, 'part%03d.m4s'), join(dir, 'index.m3u8')])
  const files = readdirSync(dir).filter(f => f.endsWith('.m4s') || f === 'init.mp4')
  assert.ok(files.length >= 5, 'need multiple bounded fragments')
  const max = Math.max(...files.map(f => statSync(join(dir, f)).size))
  assert.ok(max <= LIMIT, 'fragment exceeds experimental memory cap: ' + max)
  return max
}

// The exactly same page runs independently in two disposable browsers/contexts.
// It fetches independent fMP4 representations from its HLS playlists, then appends
// them to different MSE SourceBuffers. It is not an HLS player implementation:
// no ABR, long-session eviction, arbitrary seeking, or room transport is claimed.
function client() {
  const v = document.querySelector('video')
  const selector = document.querySelector('select')
  const button = document.querySelector('button')
  const status = document.querySelector('#status')
  const LIMIT = 2 * 1024 ** 2
  const ms = new MediaSource()
  let videoBuffer, audioBuffer, audioContext, analyser, busy = false
  let requests = 0, peakRequests = 0, peakBytes = 0
  const url = URL.createObjectURL(ms)
  v.src = url
  const format = new URLSearchParams(location.search).get('input')
  const setStatus = z => { status.textContent = z }
  function wait(target, event) {
    return new Promise((resolve, reject) => {
      const ok = () => { target.removeEventListener('error', fail); resolve() }
      const fail = () => { target.removeEventListener(event, ok); reject(Error(event + ' failed')) }
      target.addEventListener(event, ok, { once:true })
      target.addEventListener('error', fail, { once:true })
    })
  }
  async function append(sb, bytes) {
    const done = wait(sb, 'updateend')
    sb.appendBuffer(bytes)
    await done
  }
  async function fetchBounded(path) {
    requests++
    peakRequests = Math.max(peakRequests, requests)
    try {
      const response = await fetch(path, { cache:'no-store' })
      if (!response.ok) throw Error('HTTP ' + response.status)
      const length = Number(response.headers.get('Content-Length'))
      if (!Number.isSafeInteger(length) || length <= 0 || length > LIMIT)
        throw Error('Invalid or oversized fragment')
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength !== length) throw Error('Length mismatch')
      peakBytes = Math.max(peakBytes, bytes.byteLength)
      return bytes
    } finally { requests-- }
  }
  async function load(sb, track) {
    const base = '/' + format + '/' + track + '/'
    const manifest = await fetch(base + 'index.m3u8')
    if (!manifest.ok) throw Error('Missing manifest')
    const lines = (await manifest.text()).split(/\r?\n/)
    const map = lines.find(l => l.startsWith('#EXT-X-MAP:'))
    if (!map?.includes('URI="init.mp4"')) throw Error('Missing init fragment')
    await append(sb, await fetchBounded(base + 'init.mp4'))
    for (const part of lines.filter(x => /^part[0-9]+\.m4s$/.test(x))) {
      await append(sb, await fetchBounded(base + part))
    }
  }
  ms.addEventListener('sourceopen', async () => {
    try {
      videoBuffer = ms.addSourceBuffer('video/mp4; codecs="avc1.42c028"')
      audioBuffer = ms.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"')
      await load(videoBuffer, 'video')
      await load(audioBuffer, selector.value)
      // AAC priming can extend the final coded frame past the nominal video duration.
      // Preserve the demuxer's real buffered duration rather than shrinking it.
      setStatus('ready')
      button.disabled = selector.disabled = false
    } catch (e) { setStatus('error:' + e.message) }
  }, { once: true })
  button.onclick = async () => {
    try {
      if (!audioContext) {
        audioContext = new AudioContext()
        analyser = audioContext.createAnalyser()
        analyser.fftSize = 4096
        audioContext.createMediaElementSource(v).connect(analyser)
        analyser.connect(audioContext.destination)
      }
      await audioContext.resume()
      await v.play()
      setStatus('playing')
    } catch (e) { setStatus('error:' + e.message) }
  }
  selector.onchange = async () => {
    if (busy) return
    busy = true
    selector.disabled = true
    try {
      // Keep the existing video buffer, video URL, timeline, rate, and pause
      // state. Remove ONLY the selected viewer's buffered audio.
      const done = wait(audioBuffer, 'updateend')
      audioBuffer.remove(0, audioBuffer.buffered.end(audioBuffer.buffered.length - 1))
      await done
      await load(audioBuffer, selector.value)
      setStatus('switched:' + selector.value)
    } catch (e) { setStatus('error:' + e.message) }
    finally { busy = false; selector.disabled = false }
  }
  window.proof = () => {
    const spectrum = new Uint8Array(analyser?.frequencyBinCount || 0)
    if (analyser) analyser.getByteFrequencyData(spectrum)
    const tone = f => {
      const i = Math.round(f * analyser.fftSize / audioContext.sampleRate)
      return Math.max(spectrum[i - 1], spectrum[i], spectrum[i + 1]) || 0
    }
    return { time:v.currentTime, src:v.src, paused:v.paused, playing:v.readyState >= 2,
      videoWidth:v.videoWidth, videoBuffered:videoBuffer?.buffered?.end(0),
      english:analyser ? tone(440) : 0, hindi:analyser ? tone(880) : 0,
      peakRequests, peakBytes, status:status.textContent, error:v.error?.message }
  }
}

test('MP4 and MKV copy-remux to one lossless video + independent AAC renditions, local Chromium language switching', { timeout: 120000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'moon-audio-proof-'))
  t.after(() => rmSync(dir, { recursive:true, force:true }))
  const mp4 = join(dir, 'fixture.mp4'), mkv = join(dir, 'fixture.mkv')
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000',
      '-t', String(seconds), '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-level:v', '4.0',
      '-threads', '2', '-preset', 'ultrafast', '-b:v', '1800k', '-maxrate', '2200k',
      '-bufsize', '2200k', '-g', '24', '-keyint_min', '24', '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=hin',
      '-movflags', '+faststart', mp4])
  ff(['-i', mp4, '-map', '0', '-c', 'copy', mkv])
  let maxFragment = 0
  for (const [format, input] of [['mp4', mp4], ['mkv', mkv]]) {
    for (const [name, stream] of [['video','v:0'], ['eng','a:0'], ['hin','a:1']]) {
      const path = join(dir, format, name)
      maxFragment = Math.max(maxFragment, packageRendition(input, path, stream))
      const expected = packetHashes(input, stream)
      const got = packetHashes(join(path, 'index.m3u8'), stream.startsWith('v') ? 'v:0' : 'a:0')
      assert.ok(expected.length > 100, 'expected substantial compressed packet set')
      assert.deepEqual(got, expected, format + ' ' + name + ' packet hashes changed')
      t.diagnostic(format + ':' + name + ' ' + expected.length + ' encoded packet hashes identical')
    }
  }
  t.diagnostic('Largest packaged fragment ' + maxFragment + ' bytes; three representations per input, one video only')
  const pageHTML = '<!doctype html><meta charset=utf-8><video playsinline></video><select disabled><option value=eng>English</option><option value=hin>Hindi</option></select><button disabled>Play</button><p id=status>loading</p><script>(' + client.toString() + ')()</script>'
  const server = createServer((req,res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    if (path === '/') return res.writeHead(200, {'Content-Type':'text/html'}).end(pageHTML)
    if (!/^\/(?:mp4|mkv)\/(?:eng|hin|video)\/(?:index\.m3u8|init\.mp4|part[0-9]+\.m4s)$/.test(path))
      return res.writeHead(404).end()
    try {
      const data = readFileSync(join(dir, path.slice(1)))
      res.writeHead(200, {'Content-Length':data.length,
        'Content-Type':path.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4'})
      res.end(data)
    } catch { res.writeHead(404).end() }
  })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ executablePath: process.env.CHROME,
    args:['--autoplay-policy=no-user-gesture-required'] })
  t.after(() => browser.close())
  for (const format of ['mp4','mkv']) {
    const a = await browser.newPage({ viewport:{width:390,height:844},isMobile:true,hasTouch:true })
    const b = await browser.newPage({ viewport:{width:390,height:844},isMobile:true,hasTouch:true })
    try {
      await Promise.all([a,b].map(p => p.goto(origin + '/?input=' + format)))
      await Promise.all([a,b].map(p => p.waitForFunction(() => /^(ready|error:)/.test(document.querySelector('#status').textContent))))
      for (const p of [a,b]) assert.equal(await p.locator('#status').textContent(),'ready')
      await b.selectOption('select','hin')
      await b.waitForFunction(() => document.querySelector('#status').textContent === 'switched:hin')
      await Promise.all([a,b].map(p => p.click('button')))
      const audible = (p, track) => p.waitForFunction(track => {
        const x=window.proof(); return x.time > 0.5 && !x.paused &&
          x[track] > 90 && x[track] > x[track === 'hindi' ? 'english' : 'hindi'] + 25
      }, track)
      await Promise.all([audible(a,'english'),audible(b,'hindi')])
      const beforeA=await a.evaluate(()=>window.proof()), beforeB=await b.evaluate(()=>window.proof())
      await a.selectOption('select','hin')
      await audible(a,'hindi')
      const afterA=await a.evaluate(()=>window.proof()), afterB=await b.evaluate(()=>window.proof())
      assert.ok(afterA.time>=beforeA.time-0.05, 'switch reset playback time')
      assert.ok(afterB.time>=beforeB.time, 'other viewer timeline reversed')
      assert.equal(afterA.src,beforeA.src)
      assert.equal(afterB.src,beforeB.src)
      assert.equal(afterA.videoWidth,1920)
      assert.equal(afterA.videoBuffered,beforeA.videoBuffered)
      assert.equal(afterB.videoBuffered,beforeB.videoBuffered)
      assert.equal(await b.locator('select').inputValue(),'hin')
      assert.ok(afterB.hindi>afterB.english+25)
      await a.selectOption('select','eng')
      await audible(a,'english')
      await audible(b,'hindi')
      const finalA=await a.evaluate(()=>window.proof()), finalB=await b.evaluate(()=>window.proof())
      for (const x of [finalA,finalB]) {
        assert.equal(x.peakRequests,1)
        assert.ok(x.peakBytes<=LIMIT)
        assert.ok(!x.error)
      }
      t.diagnostic(format+' Chromium: actual output spectra distinct, A English/Hindi/English while B Hindi, unchanged source/video buffer, time not reset; max browser response '+ Math.max(finalA.peakBytes,finalB.peakBytes)+' bytes')
    } finally { await a.close(); await b.close() }
  }
})
