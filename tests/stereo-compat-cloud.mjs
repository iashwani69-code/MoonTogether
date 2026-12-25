// Test-only storage adapter; no live provider, credentials, or private user files.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, webkit, devices } from 'playwright'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const bucket='moontogether-private-5274'
const storage='https://'+bucket+'.t3.storage.dev'
const code='synthetic-compat-test'
const pin='Stereo-cloud-test'
const ff=args=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args])
const probe=(path,args)=>JSON.parse(execFileSync('ffprobe',['-v','error',...args,'-of','json',path],{encoding:'utf8'}))
const videoHashes=path=>probe(path,['-select_streams','v:0','-show_packets','-show_data_hash','sha256','-show_entries','packet=data_hash']).packets.map(p=>p.data_hash)

const webkitGuest=process.env.MOON_WEBKIT_GUEST==='1'
test('Prepared OPFS stereo MP4 uploads through actual private-cloud workflow and guest hears center without direct WebRTC ('+(webkitGuest?'virtual iPhone WebKit':'mobile-sized Chromium')+')',{timeout:150000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-compat-cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'dual.mkv'),uploaded=join(dir,'uploaded.mp4')
  ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-f','lavfi','-i','aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*880*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-t','12','-map','0:v:0','-map','1:a:0','-map','2:a:0',
    '-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-g','24',
    '-c:a','aac','-b:a','192k','-metadata:s:a:0','language=eng','-metadata:s:a:1','language=hin',source])

  // All Tigris requests are fulfilled by this process. The real Worker,
  // quota/room signing, frontend, service worker and player still run.
  const parts=new Map()
  let signedWrites=0,signedReads=0
  const mf=new Miniflare(convertV4MiniflareOptions({
    name:'moon-compat-cloud',host:'127.0.0.1',port:0,
    modules:['worker.mjs','cloud-media.mjs','tigris-cloud.mjs'].map(path=>({type:'ESModule',path})),
    compatibilityDate:'2026-12-25',compatibilityFlags:['nodejs_compat'],
    durableObjects:{ROOMS:{className:'Room',useSQLite:true}},
    bindings:{CLOUD_UPLOAD_ENABLED:'true',TIGRIS_BUCKET:bucket,TIGRIS_ACCESS_KEY:'FAKEACCESS',
      TIGRIS_SECRET_KEY:'fixture-only',CLOUD_HOST_CODE_HASH:createHash('sha256').update(code).digest('hex')},
    async outboundService(request){
      const u=new URL(request.url);assert.equal(u.origin,storage)
      if(request.method==='DELETE'){parts.delete(u.pathname);return new Response(null,{status:204})}
      const bytes=parts.get(u.pathname)
      if(!bytes)return new Response(null,{status:404})
      assert.ok(['GET','HEAD'].includes(request.method))
      return new Response(request.method==='HEAD'?null:bytes,{headers:{'Content-Length':String(bytes.length)}})
    },
    serviceBindings:{
      async ASSETS(request){
        const u=new URL(request.url),path=u.pathname
        if(path.startsWith('/host/')||path.startsWith('/guest/')){
          assert.ok(u.searchParams.has('X-Amz-Signature'))
          const key=path.slice(path.indexOf('/',1))
          if(request.method==='PUT'){
            assert.ok(path.startsWith('/host/'))
            assert.equal(request.headers.get('If-None-Match'),'*')
            signedWrites++;parts.set(key,Buffer.from(await request.arrayBuffer()))
            return new Response(null,{status:200})
          }
          assert.equal(request.method,'GET')
          signedReads++
          assert.ok(parts.has(key))
          return new Response(parts.get(key))
        }
        const name=path==='/'?'/index.html':path
        const type={html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml',txt:'text/plain'}[name.split('.').at(-1)]
        if(!type||!/^\/[a-zA-Z0-9_./-]+$/.test(name)||name.includes('..'))return new Response(null,{status:404})
        const policy = path === '/compat-aac-worker.js'
          ? "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'"
          : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://moontogether-private-5274.t3.storage.dev; media-src 'self' blob:; img-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'"
        try{return new Response(readFileSync('dist'+name),{headers:{'Content-Type':type,'Content-Security-Policy':policy}})}
        catch{return new Response(null,{status:404})}
      }
    }
  }))
  t.after(()=>mf.dispose())
  const origin=(await mf.ready).origin
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--host-resolver-rules=MAP *.storage.dev ~NOTFOUND','--autoplay-policy=no-user-gesture-required']})
  t.after(()=>browser.close())
  const guestBrowser=webkitGuest?await webkit.launch():browser
  if(webkitGuest)t.after(()=>guestBrowser.close())
  async function viewer(role){
    const page=role==='guest'&&webkitGuest
      ?await guestBrowser.newPage({...devices['iPhone 13']})
      :await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
    page.setDefaultTimeout(25000)
    page.on('pageerror',err=>t.diagnostic(role+' '+err.message))
    page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')t.diagnostic(role+' '+m.text().slice(0,500))})
    await page.addInitScript(({storage,role})=>{
      const nativeFetch=window.fetch.bind(window)
      window.fetch=(input,init)=>{
        const u=new URL(input,location.href)
        if(u.origin===storage)return nativeFetch('/'+role+u.pathname+u.search,init)
        return nativeFetch(input,init)
      }
      window.RTCPeerConnection=class{constructor(){throw Error('No direct peer in cloud-only test')}}
    },{storage,role})
    await page.goto(origin)
    return page
  }
  const h=await viewer('host'),g=await viewer('guest')
  await h.fill('#nickname','Stereo host')
  await h.fill('#pin',pin)
  await h.click('#create')
  await h.waitForFunction(()=>!document.querySelector('#compatFile').disabled)
  await h.click('#share')
  const room=await h.locator('#inviteRoomId').inputValue()
  await h.click('#inviteClose')
  await g.click('#joinToggle');await g.fill('#joinNickname','Stereo guest')
  await g.fill('#joinLink',room);await g.fill('#joinPin',pin);await g.click('#joinEntry button[type=submit]')
  await g.waitForFunction(()=>history.state?.moonRoom)

  await h.locator('#compatPanel summary').click()
  await h.setInputFiles('#compatFile',source)
  await h.waitForFunction(()=>document.querySelector('#compatAudio').options.length===2)
  assert.match(await h.locator('#compatAudio option').nth(1).textContent(),/Hindi|hin/i)
  await h.selectOption('#compatAudio','1')
  await h.click('#compatPrepare')
  await h.waitForFunction(()=>/Stereo copy prepared|failed|cannot|unavailable|exceed|permission|enough|stopped/i.test(document.querySelector('#compatStatus').textContent),{},{timeout:60000})
  assert.match(await h.locator('#compatStatus').textContent(),/Stereo copy prepared/)
  const preparedName=await h.evaluate(()=>JSON.parse(sessionStorage.getItem('moontogether.compatibility.v1')).name)
  assert.match(preparedName,/^mtc-\d{13}-[0-9a-f-]{36}\.mp4$/)
  await h.fill('#cloudAccessCode',code)
  await h.click('#cloudUpload')
  await h.waitForFunction(()=>document.querySelector('#cloudCancel').hidden&&/Private upload complete/.test(document.querySelector('#uploadStatus').textContent))
  const playable=()=>navigator.serviceWorker.controller&&document.querySelector('#movie').src.includes('/moon-stream/')&&document.querySelector('#movie').readyState>=2&&!document.querySelector('#movie').error
  await Promise.all([h,g].map(page=>page.waitForFunction(playable)))
  assert.ok(signedWrites>0&&signedReads>0)
  const bytes=Buffer.concat([...parts.values()])
  writeFileSync(uploaded,bytes)
  const streams=probe(uploaded,['-show_streams']).streams
  assert.equal(streams.filter(s=>s.codec_type==='audio').length,1)
  const audio=streams.find(s=>s.codec_type==='audio')
  assert.equal(audio.codec_name,'aac');assert.equal(audio.channels,2);assert.equal(audio.tags?.language,'hin')
  assert.deepEqual(videoHashes(uploaded),videoHashes(source))
  // Compare exact prepared file bytes against received cloud object bytes.
  const preparedHash=await h.evaluate(async(name)=>{
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('moontogether-stereo-compat-v1')
    const f=await (await dir.getFileHandle(name)).getFile()
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('')
  },preparedName)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),preparedHash)

  await g.evaluate(()=>{
    const v=document.querySelector('#movie')
    document.querySelector('#play').addEventListener('click',async()=>{
      const context=new AudioContext(),split=context.createChannelSplitter(2)
      const src=context.createMediaElementSource(v);src.connect(split);src.connect(context.destination)
      const analysers=[context.createAnalyser(),context.createAnalyser()]
      analysers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
      await context.resume()
      window.stereoCloudProof=()=>analysers.map(a=>{
        const bins=new Uint8Array(a.frequencyBinCount);a.getByteFrequencyData(bins)
        const get=f=>{const i=Math.round(f*a.fftSize/context.sampleRate);return Math.max(bins[i-1],bins[i],bins[i+1])}
        return {center:get(880),left:get(440),right:get(660),wrongLanguage:get(330)}
      })
    },{once:true})
  })
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>!document.querySelector('#play').disabled)))
  await g.click('#play')
  await g.waitForFunction(()=>{
    const x=window.stereoCloudProof?.()
    return x?.[0].center>80&&x?.[1].center>80&&x[0].left>80&&x[1].right>80&&x[0].center>x[0].wrongLanguage+20
  })
  await h.waitForFunction(()=>!document.querySelector('#movie').paused)
  t.diagnostic('Cloud-only guest actual stereo spectra: '+JSON.stringify(await g.evaluate(()=>window.stereoCloudProof())))
  t.diagnostic('Prepared OPFS file hash matches signed cloud transfer; original video packet hashes identical; writes='+signedWrites+', reads='+signedReads)
  await g.click('#play')
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>document.querySelector('#movie').paused)))
  await h.click('#leave')
  await g.waitForFunction(()=>!document.querySelector('#movie').hasAttribute('src'))
})
