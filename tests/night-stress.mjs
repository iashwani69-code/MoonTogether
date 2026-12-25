import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { statSync, writeFileSync, openSync, readSync, closeSync, unlinkSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

test('Direct cloud MP4 plays before upload finishes and accepts guest controls',
  { timeout: 650000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'moon-direct-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir,'movie.mp4')
    const seed = join(dir,'seed.mp4')
    execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','20','-c:v','libx264','-preset','ultrafast','-threads','3','-g','24','-b:v','7500k','-minrate','7500k','-maxrate','7500k','-bufsize','15M','-x264-params','nal-hrd=cbr','-c:a','aac','-movflags','+faststart',seed])
    execFileSync('ffmpeg',['-loglevel','error','-stream_loop','-1','-i',seed,'-c','copy','-fs','3200000000','-movflags','+faststart',file])
    const fd = openSync(file,'r')
    const movie = {length:statSync(file).size,subarray(start,end){const b=Buffer.alloc(end-start);assert.equal(readSync(fd,b,0,end-start,start),end-start);return b}}
    t.after(()=>closeSync(fd))
    console.log('bytes',movie.length)
    const start = Date.now()
    let putCount=0, getCount=0, deletedAt=0
    const sleep=ms=>new Promise(r=>setTimeout(r,ms))
    // Only the object store is emulated. Run the actual Worker, room, quota,
    // built frontend and service worker, with no external provider traffic.
    const parts = new Map()
    const hold = Promise.withResolvers()
    t.after(() => hold.resolve())
    let expired = 0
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
        if(request.method==='POST'&&url.searchParams.has('delete')){
          const xml=await request.text()
          for (const [key,path] of parts){
            assert.ok(xml.includes('<Key>'+key.slice(1)+'</Key>'))
            unlinkSync(path);parts.delete(key)
          }
          deletedAt=Date.now()
          console.log('automatic cleanup',Math.round((deletedAt-start)/1000))
          return new Response('<DeleteResult/>')
        }
        const bytes = parts.has(url.pathname) && readFileSync(parts.get(url.pathname))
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
              const buf = Buffer.from(await request.arrayBuffer())
              const i=Number(key.split('/').pop())
              assert.ok(buf.equals(movie.subarray(i*CHUNK,i*CHUNK+buf.length)))
              const path=join(dir,String(i))
              if(parts.has(key))return new Response(null,{status:412})
              writeFileSync(path,buf)
              parts.set(key,path)
              if(++putCount%50===0||putCount===Math.ceil(movie.length/CHUNK))console.log('stored',putCount,Math.round((Date.now()-start)/1000))
              return new Response(null, { status: 200 })
            }
            assert.equal(request.method, 'GET')
            if (stale.delete(viewer)) {
              expired++
              return new Response(null, { status: 403 })
            }
            assert.ok(parts.has(key))
            const data=readFileSync(parts.get(key))
            getCount++
            await sleep(65+Math.random()*100)
            return new Response(new ReadableStream({
              async start(c){try{for(let pos=0;pos<data.length;pos+=262144) {
                await sleep(110+Math.random()*55)
                c.enqueue(data.subarray(pos,pos+262144))
              }c.close()}catch{}}
            }))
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
      args: ['--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--disable-background-timer-throttling','--disable-renderer-backgrounding','--host-resolver-rules=MAP *.storage.dev ~NOTFOUND'],
    })
    t.after(() => browser.close())
    async function viewer(role) {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      })
      page.setDefaultTimeout(40000)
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
          if (url.origin === storage && init.method==='PUT' && url.pathname.endsWith('/1') && !window.interrupted) {
            window.interrupted=true
            return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('cancelled','AbortError'))))
          }
          if (url.origin === storage)
            return nativeFetch('/' + role + url.pathname + url.search, init)
          return nativeFetch(input, init)
        }
        window.RTCPeerConnection = class extends RTCPeerConnection{constructor(){super({iceServers:[]});window.testPC=this;this.onicegatheringstatechange=()=>window.gather=this.iceGatheringState}}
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
    await host.fill('#nickname', 'Host')
    await host.fill('#pin', pin)
    await host.tap('#create')
    await host.setInputFiles('#file', file)
    await host.fill('#cloudAccessCode', code)
    await host.tap('#cloudUpload')
    await host.waitForFunction(()=>window.interrupted)
    await host.tap('#cloudCancel')
    await host.waitForFunction(()=>!document.querySelector('#cloudUpload').disabled)
    await host.fill('#cloudAccessCode', code)
    await host.tap('#cloudUpload')
    console.log('resumed from next part')
    await host.waitForFunction(playable)
    await host.tap('#share')
    const room = await host.inputValue('#inviteRoomId')
    await host.tap('#inviteClose')
    await guest.tap('#joinToggle')
    await guest.fill('#joinNickname', 'Guest')
    await guest.fill('#joinLink', room)
    await guest.fill('#joinPin', pin)
    await guest.tap('#joinEntry button[type=submit]')
    await guest.waitForFunction(playable)
    assert.equal(expired, 2)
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
    console.log('early playback both')
    const boundary = readRange(CHUNK - 3, CHUNK + 2)
    await waiting.finally(() => hold.resolve())
    assert.deepEqual(await boundary, [...movie.subarray(CHUNK - 3, CHUNK + 3)])
    for(const p of [host,guest]) {
      await p.tap('#mic');await p.tap('#cam')
    }
    await sleep(2000)
    for (const p of [host,guest]) console.log('RTC diagnostics',await p.evaluate(()=>[window.gather,window.testPC?.localDescription?.sdp.includes('candidate:'),window.testPC?.connectionState,window.testPC?.iceConnectionState,remote.videoWidth,remote.paused,remote.srcObject?.getTracks().map(t=>[t.kind,t.muted]),mic.getAttribute('aria-pressed'),cam.getAttribute('aria-pressed'),document.querySelector('#notice').textContent]))
    console.log('all parts',parts.size)
    await both(()=>remote.videoWidth>0 && remote.srcObject.getAudioTracks().some(t=>!t.muted))
    await guest.tap('#play')
    await both(()=>!movie.paused && movie.currentTime>2)
    console.log('calls and playback active')
    const gif=execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=96x64:rate=5','-t','1','-f','gif','pipe:1'])
    await guest.fill('#message','Movie night!');await guest.tap('#send')
    await host.waitForFunction(()=>document.querySelector('#messages').textContent.includes('Movie night!'))
    await guest.locator('[data-emoji]').first().tap()
    await host.waitForSelector('#effects span')
    await guest.setInputFiles('#image',{name:'motion.gif',mimeType:'image/gif',buffer:gif})
    const meme = await guest.evaluate(()=>{const c=document.createElement('canvas');c.width=256;c.getContext('2d').fillText('Are we there yet?',10,25);return c.toDataURL().split(',')[1]})
    await host.waitForFunction(()=>document.querySelector('#messages img')?.naturalWidth===96)
    await guest.setInputFiles('#image',{name:'meme.png',mimeType:'image/png',buffer:Buffer.from(meme,'base64')})
    await host.waitForFunction(()=>document.querySelectorAll('#messages img')[1]?.naturalWidth===256)
    console.log('chat emoji GIF meme OK')
    await host.tap('#theater');await host.waitForSelector('#room.theater');await host.tap('#theater')
    await host.click('#fullscreen')
    await host.waitForFunction(()=>document.fullscreenElement===movie)
    await host.evaluate(()=>document.exitFullscreen())
    console.log('theater and fullscreen OK')
    const snapshot=async()=>Promise.all([host,guest].map(p=>p.evaluate(async()=>{
      const stats=[...(await window.testPC.getStats()).values()].filter(s=>s.type==='inbound-rtp')
      return {time:movie.currentTime,paused:movie.paused,voice:stats.find(s=>s.kind==='audio')?.packetsReceived,cam:stats.find(s=>s.kind==='video')?.framesDecoded,frames:movie.getVideoPlaybackQuality().totalVideoFrames,stalls:window.stalls||0}
    })))
    for(const p of [host,guest]) await p.evaluate(()=>movie.addEventListener('waiting',()=>window.stalls=(window.stalls||0)+1))
    const first=await snapshot()
    let last=first
    for(let i=0;i<12;i++){await sleep(10000);last=await snapshot();console.log(i+1,JSON.stringify(last),parts.size,getCount)}
    for(let i=0;i<2;i++){assert.ok(last[i].voice>first[i].voice);assert.ok(last[i].cam>first[i].cam);assert.ok(last[i].time>first[i].time+90)}
    await host.waitForFunction(()=>document.querySelector('#cloudCancel').hidden,undefined,{timeout:240000})
    assert.equal(parts.size,Math.ceil(movie.length/CHUNK))
    assert.equal(putCount,parts.size)
    console.log('all parts identical',putCount)
    await host.tap('#play')
    await both(()=>movie.paused && document.querySelector('#play').textContent==='Play')
    await guest.locator('#seek').evaluate(seek=>{seek.value=String(Number(seek.max)-25);seek.dispatchEvent(new Event('change'))})
    await both(()=>!movie.seeking && movie.currentTime>movie.duration-28)
    await guest.tap('#play')
    await both(()=>!movie.paused && movie.currentTime>movie.duration-23)
    console.log('remote seek and resume OK')
    await host.tap('#leave')
    await guest.waitForFunction(()=>!movie.hasAttribute('src') && movie.paused)
    for(let i=0;i<155&&!deletedAt;i++)await sleep(1000)
    assert.equal(parts.size,0)
    assert.ok(deletedAt)
  })