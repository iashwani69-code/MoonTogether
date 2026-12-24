// Create a seekable MP4 File from a one-second, all-intra FFmpeg stream.
// Reuse real file-backed media extents without allocating gigabytes of RAM.
import { chromium } from 'playwright'
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const dir = mkdtempSync(tmpdir() + '/large-')
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: '3940', STUN_URL: '' },
})
const browser = await chromium.launch({
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
  ],
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=25',
    '-t',
    '1',
    '-g',
    '1',
    '-c:v',
    'libx264',
    '-crf',
    '19',
    '-preset',
    'ultrafast',
    '-video_track_timescale',
    '1000',
    '-movflags',
    '+faststart',
    dir + '/base.mp4',
  ])
  const base = readFileSync(dir + '/base.mp4')
  const at = (type) => {
    const i = base.indexOf(type)
    assert.ok(i >= 4)
    return i
  }
  const media = base.subarray(at('mdat') + 4)
  writeFileSync(dir + '/frames.bin', media)
  for (const gb of process.argv.slice(2).map(Number)) {
    const count = Math.ceil((gb * 1e9) / media.length)
    const header = Buffer.from(base.subarray(0, at('mdat') - 4))
    const patch = (type, offset, value) =>
      header.writeUInt32BE(value, at(type) + offset)
    assert.equal(base.indexOf('stss'), -1)
    assert.equal(header.readUInt32BE(at('stsz') + 12), 25)
    patch('stco', 8, 1)
    patch('stsc', 8, 1)
    for (const [type, pos] of [
      ['mvhd', 20],
      ['tkhd', 24],
      ['elst', 12],
      ['mdhd', 20],
    ])
      patch(type, pos, count * 1000)
    patch('stts', 12, count * 25)
    patch('stsc', 16, count * 25)
    patch('stsz', 12, count * 25)
    const growth = (count - 1) * 100
    for (const name of ['stsz', 'stbl', 'minf', 'mdia', 'trak', 'moov'])
      patch(name, -4, header.readUInt32BE(at(name) - 4) + growth)
    patch('stco', 12, header.length + growth + 16)
    const mdat = Buffer.from('000000016d6461740000000000000000', 'hex')
    mdat.writeBigUInt64BE(BigInt(count * media.length + 16), 8)
    const start = at('stsz') + 16
    const prefix = Buffer.concat([
      header.subarray(0, start),
      ...Array(count).fill(header.subarray(start, start + 100)),
      header.subarray(start + 100),
      mdat,
    ])
    writeFileSync(dir + '/header.bin', prefix)
    const h = await browser.newPage(),
      g = await browser.newPage()
    for (const p of [h, g]) {
      p.setDefaultTimeout(20000)
      p.on('pageerror', (e) => console.log(e.message))
    }
    await h.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await h.goto('http://127.0.0.1:3940/', { waitUntil: 'domcontentloaded' })
    await h.fill('#nickname', 'Host')
    await h.click('#create')
    await h.evaluate(() => {
      const i = document.createElement('input')
      i.type = 'file'
      i.multiple = true
      i.id = 'parts'
      document.body.append(i)
    })
    await h.setInputFiles('#parts', [dir + '/header.bin', dir + '/frames.bin'])
    const size = await h.evaluate((n) => {
      const [head, frames] = parts.files
      const file = new File([head, ...Array(n).fill(frames)], 'pattern.mp4', {
        type: 'video/mp4',
      })
      const dt = new DataTransfer()
      dt.items.add(file)
      document.querySelector('#file').files = dt.files
      document.querySelector('#file').dispatchEvent(new Event('change'))
      return file.size
    }, count)
    console.log('size', size, 'duration', count)
    await h.waitForFunction(
      (n) => movie.readyState >= 2 && Math.abs(movie.duration - n) < 0.01,
      count,
    )
    await h.click('#share')
    await g.goto(await h.evaluate(() => navigator.clipboard.readText()), {
      waitUntil: 'domcontentloaded',
    })
    await g.fill('#nickname', 'Guest')
    await g.click('#create')
    await g.waitForFunction(() => movie.readyState >= 3)
    await g.click('#play')
    await g.waitForFunction(() => movie.currentTime > 1, null, {
      timeout: 150000,
    })
    const times = []
    for (let i = 0; i < 30; i++) {
      await sleep(1000)
      times.push(
        await g.evaluate(() => [
          movie.currentTime,
          movie.buffered.length
            ? movie.buffered.end(movie.buffered.length - 1) - movie.currentTime
            : 0,
          movie.getVideoPlaybackQuality().droppedVideoFrames,
          performance.memory.usedJSHeapSize,
        ]),
      )
    }
    console.log('playback', JSON.stringify(times))
    await h.click('#play')
    await g.waitForFunction(() => movie.paused)
    await g.exposeFunction('progress', (bytes, ms, heap) =>
      console.log(
        'bytes',
        bytes,
        'Mbps',
        Math.round((bytes * 0.008) / ms),
        'heap',
        heap,
      ),
    )
    // Read the whole decrypted SW response and compare every byte against the
    // independently supplied expected header and cyclic frame sequence.
    await g.evaluate(() => {
      const i = document.createElement('input')
      i.type = 'file'
      i.multiple = true
      i.id = 'parts'
      document.body.append(i)
    })
    await g.setInputFiles('#parts', [dir + '/header.bin', dir + '/frames.bin'])
    const result = await g.evaluate(async () => {
      const [head, body] = await Promise.all(
        [...parts.files].map(
          async (f) => new Uint8Array(await f.arrayBuffer()),
        ),
      )
      const src = movie.src
      movie.removeAttribute('src')
      movie.load()
      const reader = (await fetch(src)).body.getReader()
      let offset = 0,
        next = 1e8,
        begin = performance.now()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        for (let i = 0; i < value.length; i++, offset++) {
          if (
            value[i] !==
            (offset < head.length
              ? head[offset]
              : body[(offset - head.length) % body.length])
          )
            throw Error('Mismatch at ' + offset)
        }
        if (offset >= next) {
          await progress(
            offset,
            performance.now() - begin,
            performance.memory.usedJSHeapSize,
          )
          next += 1e8
        }
      }
      return offset
    })
    assert.equal(result, size)
    console.log('verified', size)
    await h.close()
    await g.close()
  }
} finally {
  await browser.close()
  server.kill()
  rmSync(dir, { recursive: true, force: true })
}
