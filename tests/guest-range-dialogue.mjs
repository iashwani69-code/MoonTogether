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
test('Test-only guest range demux recovers center dialogue from original MKV without movie preparation',{timeout:150000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-compat-cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'dual.mkv'),uploaded=join(dir,'uploaded.mkv')
  ff(['-f','lavfi','-i','testsrc2=size=1280x720:rate=24',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-f','lavfi','-i','aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*(880+220*gte(t\\,6))*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-t','30','-map','0:v:0','-map','1:a:0','-map','2:a:0',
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
        if(path==='/proof-mediabunny.mjs')return new Response(readFileSync('node_modules/mediabunny/dist/bundles/mediabunny.min.mjs'),{headers:{'Content-Type':'text/javascript'}})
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

  await h.setInputFiles('#file',{name:'dual.mkv',mimeType:'video/x-matroska',buffer:readFileSync(source)})
  await h.waitForFunction(()=>!document.querySelector('#cloudUpload').disabled)
  await h.fill('#cloudAccessCode',code)
  await h.click('#cloudUpload')
  await h.waitForFunction(()=>document.querySelector('#cloudCancel').hidden&&/Private upload complete/.test(document.querySelector('#uploadStatus').textContent)).catch(async err=>{throw Error('Upload status: '+await h.locator('#uploadStatus').textContent(),{cause:err})})
  const playable=()=>navigator.serviceWorker.controller&&document.querySelector('#movie').src.includes('/moon-stream/')&&document.querySelector('#movie').readyState>=2&&!document.querySelector('#movie').error
  await Promise.all([h,g].map(page=>page.waitForFunction(playable)))
  assert.ok(signedWrites>0&&signedReads>0)
  // Order cloud parts by path; upload order is sequential in the real client.
  const bytes=Buffer.concat([...parts.values()]);assert.deepEqual(bytes,readFileSync(source))
  const countBefore=signedReads, writesBefore=signedWrites
  const begin=Date.now()
  await g.evaluate(async()=>{
    const video=document.querySelector('#movie'),src=video.src
    const {ALL_FORMATS,Input,CustomSource,AudioBufferSink}=await import('/proof-mediabunny.mjs')
    const get=await fetch(src,{method:'HEAD',cache:'no-store'})
    if(!get.ok)throw Error('No authenticated range source')
    const size=Number(get.headers.get('Content-Length'))
    const stats={size,reads:0,total:0,max:0,maxQueued:0,scheduled:0,firstAudioBytes:null,errors:[],lastStartOffset:0}
    const controller=new AbortController()
    const input=new Input({formats:ALL_FORMATS,source:new CustomSource({
      getSize:()=>size,maxCacheSize:512*1024,prefetchProfile:'none',
      dispose:()=>controller.abort(),
      read:async(start,end)=>{
        if(end-start>2*1024**2)throw Error('Unbounded demux read')
        const res=await fetch(src,{headers:{Range:'bytes='+start+'-'+(end-1)},cache:'no-store',signal:controller.signal})
        if(res.status!==206||res.headers.get('Content-Range')!=='bytes '+start+'-'+(end-1)+'/'+size)throw Error('Range contract failed')
        const b=new Uint8Array(await res.arrayBuffer())
        if(b.length!==end-start)throw Error('Range length mismatch')
        stats.reads++;stats.total+=b.length;stats.max=Math.max(stats.max,b.length)
        return b
      }
    })})
    const tracks=await input.getAudioTracks()
    if(tracks.length!==2||tracks[1].numberOfChannels!==6||!await tracks[1].canDecode())throw Error('Expected decodable 5.1 Hindi track')
    const sink=new AudioBufferSink(tracks[1])
    const context=new AudioContext(),gain=context.createGain(),split=context.createChannelSplitter(2)
    gain.connect(context.destination);gain.connect(split)
    const analysers=[context.createAnalyser(),context.createAnalyser()]
    analysers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
    const nodes=new Set()
    let epoch=0,iterator,enabled=false
    const initialMuted=video.muted
    const stop=()=>{
      epoch++;for(const node of nodes){try{node.stop()}catch{}}
      nodes.clear();void iterator?.return()?.catch(()=>{});iterator=undefined
    }
    const updateVolume=()=>{gain.gain.value=video.volume}
    const start=async()=>{
      stop()
      if(!enabled||video.paused||video.seeking||video.readyState<2)return
      const nowEpoch=epoch, rate=video.playbackRate
      const it=sink.buffers(Math.max(0,video.currentTime-.06));iterator=it
      try{
        for await(const {buffer,timestamp} of it){
          if(epoch!==nowEpoch||!enabled||video.src!==src||video.paused||video.seeking)break
          if(buffer.numberOfChannels!==6)throw Error('Layout changed')
          while(timestamp>video.currentTime+.35&&epoch===nowEpoch&&!video.paused)await new Promise(r=>setTimeout(r,20))
          if(epoch!==nowEpoch||video.paused)break
          const offset=Math.max(0,video.currentTime-timestamp+.025*rate)
          if(offset>=buffer.duration)continue
          const stereo=context.createBuffer(2,buffer.length,buffer.sampleRate)
          const a=Array.from({length:6},(_,i)=>buffer.getChannelData(i))
          const l=stereo.getChannelData(0),r=stereo.getChannelData(1)
          for(let i=0;i<buffer.length;i++){l[i]=.52*(a[0][i]+.707*a[2][i]+.707*a[4][i]);r[i]=.52*(a[1][i]+.707*a[2][i]+.707*a[5][i])}
          const node=context.createBufferSource();node.buffer=stereo;node.playbackRate.value=rate;node.connect(gain)
          const when=context.currentTime+Math.max(.025,(timestamp-video.currentTime)/rate)
          node.start(when,offset)
          nodes.add(node);node.onended=()=>nodes.delete(node)
          stats.scheduled++;stats.maxQueued=Math.max(stats.maxQueued,nodes.size)
          stats.lastStartOffset=Math.abs(timestamp+offset - (video.currentTime+(when-context.currentTime)*rate))
          if(stats.firstAudioBytes===null)stats.firstAudioBytes=stats.total
          video.muted=true
        }
      }catch(e){if(epoch===nowEpoch){stats.errors.push(String(e));video.muted=initialMuted;stop()}}
    }
    const events=new AbortController()
    const on=(name,fn)=>video.addEventListener(name,fn,{signal:events.signal})
    on('play',()=>void start());on('playing',()=>void start())
    on('pause',stop);on('waiting',stop);on('seeking',stop)
    on('seeked',()=>void start());on('ratechange',()=>void start());on('volumechange',updateVolume)
    on('emptied',()=>{enabled=false;stop();input.dispose()})
    document.querySelector('#play').addEventListener('click',async()=>{
      await context.resume();enabled=true;updateVolume();void start()
    },{once:true})
    window.guestAudioProof=()=>({stats,src:video.src,muted:video.muted,queued:nodes.size,paused:video.paused,currentTime:video.currentTime,spectra:analysers.map(a=>{
      const bins=new Uint8Array(a.frequencyBinCount);a.getByteFrequencyData(bins)
      const get=f=>{const i=Math.round(f*a.fftSize/context.sampleRate);return Math.max(bins[i-1],bins[i],bins[i+1])}
      return {center:get(880),afterSeek:get(1100),left:get(440),right:get(660),wrong:get(330)}
    })})
    window.guestStopProof=()=>{enabled=false;events.abort();stop();input.dispose();video.muted=initialMuted;void context.close()}
  })
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>!document.querySelector('#play').disabled)))
  const originalSource=await g.locator('#movie').getAttribute('src')
  await g.click('#play')
  await g.waitForFunction(()=>{
    const x=window.guestAudioProof?.();return x?.spectra?.every(s=>s.center>60)&&x.muted&&x.stats.firstAudioBytes!==null
  })
  const first=await g.evaluate(()=>window.guestAudioProof())
  assert.equal(first.src,originalSource)
  assert.ok(first.stats.firstAudioBytes<first.stats.size,'first dialogue before full movie read')
  assert.ok(first.stats.max<=2*1024**2)
  await h.waitForFunction(()=>!document.querySelector('#movie').paused)
  await g.click('#play')
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>document.querySelector('#movie').paused)))
  await g.waitForFunction(()=>window.guestAudioProof?.().queued===0)
  // Existing control changes both native video clocks; guest audio restarts there.
  await g.evaluate(()=>{const seek=document.querySelector('#seek');seek.value='9';seek.dispatchEvent(new Event('change',{bubbles:true}))})
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>Math.abs(document.querySelector('#movie').currentTime-9)<1)))
  await g.click('#play')
  await g.waitForFunction(()=>window.guestAudioProof?.().spectra.every(s=>s.afterSeek>60&&s.afterSeek>s.center+10))
  const after=await g.evaluate(()=>window.guestAudioProof())
  assert.equal(after.src,originalSource)
  assert.equal(signedWrites,writesBefore)
  assert.deepEqual(after.stats.errors,[])
  t.diagnostic('Guest original range proof first='+JSON.stringify(first)+' afterSeek='+JSON.stringify(after)+' elapsedMs='+(Date.now()-begin)+' extraSignedReads='+(signedReads-countBefore))
  await g.evaluate(()=>window.guestStopProof())
  assert.equal(await g.locator('#movie').getAttribute('src'),originalSource)
  assert.equal(await g.locator('#movie').evaluate(v=>v.muted),false)
  await h.click('#leave')
})
