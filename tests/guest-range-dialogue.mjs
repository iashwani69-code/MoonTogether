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
test('Guest alternate AAC UI recovers original '+(webkitGuest?'virtual iPhone MP4':'Chromium MKV')+' center speech and sound, no movie preparation',{timeout:150000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-compat-cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const extension=webkitGuest?'mp4':'mkv'
  const source=join(dir,'dual.'+extension),speechFile=join(dir,'spoken.wav')
  ff(['-f','lavfi','-i','flite=text=This is a synthetic center dialogue test:voice=slt','-ar','48000','-ac','1',speechFile])
  ff(['-f','lavfi','-i','testsrc2=size=960x540:rate=24',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-f','lavfi','-i','aevalsrc=0.11*gte(t\\,1.5)*sin(2*PI*440*t)|0.11*gte(t\\,1.5)*sin(2*PI*660*t)|0.18*gte(t\\,1.5)*sin(2*PI*(880+220*gte(t\\,6))*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-stream_loop','-1','-i',speechFile,'-filter_complex','[3:a]pan=5.1|FC=0.7*c0[spoken];[2:a][spoken]amix=inputs=2:duration=first:normalize=0[dialogue]',
    '-t','60','-map','0:v:0','-map','1:a:0','-map','[dialogue]',
    '-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-g','24',
    '-c:a','aac','-b:a','192k','-metadata:s:a:0','language=eng','-metadata:s:a:1','language=hin',...(webkitGuest?['-movflags','+faststart']:[]),source])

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

  await h.setInputFiles('#file',{name:'dual.'+extension,mimeType:webkitGuest?'video/mp4':'video/x-matroska',buffer:readFileSync(source)})
  await h.waitForFunction(()=>!document.querySelector('#cloudUpload').disabled)
  await h.fill('#cloudAccessCode',code)
  await h.click('#cloudUpload')
  await h.waitForFunction(()=>document.querySelector('#cloudCancel').hidden&&/Private upload complete/.test(document.querySelector('#uploadStatus').textContent)).catch(async err=>{throw Error('Upload status: '+await h.locator('#uploadStatus').textContent(),{cause:err})})
  const playable=()=>navigator.serviceWorker.controller&&document.querySelector('#movie').src.includes('/moon-stream/')&&document.querySelector('#movie').readyState>=2&&!document.querySelector('#movie').error
  await Promise.all([h,g].map(page=>page.waitForFunction(playable)))
  assert.ok(signedWrites>0&&signedReads>0)
  // Order cloud parts by path; upload order is sequential in the real client.
  const bytes=Buffer.concat([...parts.values()]);assert.deepEqual(bytes,readFileSync(source))

  const duration=JSON.parse(execFileSync('ffprobe',['-v','error','-show_format','-of','json',source],{encoding:'utf8'})).format.duration
  assert.ok(+duration>=59&&+duration<=61);t.diagnostic('Actual '+extension+' bytes='+bytes.length+' seconds='+duration)
  const writesBefore=signedWrites, countBefore=signedReads
  await g.evaluate(()=>{
    const video=document.querySelector('#movie'), src=video.src
    const orig=window.fetch.bind(window), OriginalContext=window.AudioContext
    const stats={reads:0,total:0,max:0}
    window.fetch=async(url,init)=>{
      const response=await orig(url,init)
      if(new URL(url,location.href).href===src&&init?.headers?.Range){
        const n=Number(response.headers.get('Content-Length'));stats.reads++;stats.total+=n;stats.max=Math.max(stats.max,n)
      }
      return response
    }
    let analyzers=[],activeGain
    const speech={rate:0,left:[],right:[]}
    window.AudioContext=class extends OriginalContext{
      createGain(){
        const gain=super.createGain()
        if(!activeGain){
          activeGain=gain
          const split=this.createChannelSplitter(2)
          gain.connect(split)
          analyzers=[this.createAnalyser(),this.createAnalyser()]
          analyzers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
          const capture=this.createScriptProcessor(1024,2,2)
          gain.connect(capture);capture.connect(this.destination)
          capture.onaudioprocess=e=>{
            if(video.muted&&!video.paused&&video.currentTime<1.25&&speech.left.length<e.inputBuffer.sampleRate*1.2){
              speech.rate=e.inputBuffer.sampleRate
              speech.left.push(...e.inputBuffer.getChannelData(0));speech.right.push(...e.inputBuffer.getChannelData(1))
            }
          }
        }
        return gain
      }
    }
    window.speechProof=()=>speech
    window.guestAudioProof=()=>({stats,src:video.src,muted:video.muted,paused:video.paused,
      gain:activeGain?.gain.value,currentTime:video.currentTime,spectra:analyzers.map(a=>{
        const bins=new Uint8Array(a.frequencyBinCount);a.getByteFrequencyData(bins)
        const get=f=>{const i=Math.round(f*a.fftSize/a.context.sampleRate);return Math.max(bins[i-1],bins[i],bins[i+1])}
        return {center:get(880),afterSeek:get(1100),left:get(440),right:get(660),wrong:get(330)}
      })})
  })
  assert.equal(await h.locator('#guestAudioPanel').isVisible(),false)
  await g.locator('#guestAudioPanel summary').click()
  const begin=Date.now()
  await g.click('#guestAudioScan')
  await g.waitForFunction(()=>document.querySelector('#guestAudioTrack').options.length===2)
  assert.match(await g.locator('#guestAudioTrack option').nth(1).textContent(),/Hindi.*aac.*6ch/i)
  await g.selectOption('#guestAudioTrack','1')
  await g.click('#guestAudioApply')
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>!document.querySelector('#play').disabled)))
  const originalSource=await g.locator('#movie').getAttribute('src')
  await g.click('#play')
  await g.waitForFunction(()=>{
    const x=window.guestAudioProof?.();return x?.currentTime>1.55&&x?.spectra?.length===2&&x.spectra.every(s=>s.center>60)&&x.muted
  })
  const first=await g.evaluate(()=>window.guestAudioProof())
  const speech=await g.evaluate(()=>window.speechProof())
  // Center is speech-only before 1.5 seconds; 440/660 effects stay in L/R.
  // Compare the guest's actual post-gain stereo signal with an independent
  // FFmpeg decode of the original selected center channel (no test speech in L/R).
  assert.ok(speech.rate>0&&speech.left.length>speech.rate*.35,'Captured actual spoken section')
  function decodeCenter(channel){
    const expected=execFileSync('ffmpeg',['-v','error','-i',source,'-map','0:a:1','-af','pan=mono|c0='+channel,'-t','1.5','-ar',String(speech.rate),'-f','f32le','pipe:1'])
    return new Float32Array(expected.buffer,expected.byteOffset,expected.byteLength/4)
  }
  // Remove L/R effects and avoid aliasing when downsampling. Browser and
  // FFmpeg sample-rate converters need not have identical phase response;
  // compare short waveform windows AND a longer syllable-energy envelope.
  const stride=Math.max(1,Math.round(speech.rate/7000))
  function reduce(arr){
    const a=Math.exp(-2*Math.PI*1050/speech.rate),b=Math.exp(-2*Math.PI*2700/speech.rate),out=[]
    let lo=0,lo2=0,hi=0,hi2=0
    for(let i=0;i<arr.length;i++){
      lo=a*lo+(1-a)*arr[i];const z=arr[i]-lo
      lo2=a*lo2+(1-a)*z;const y=z-lo2
      hi=b*hi+(1-b)*y;hi2=b*hi2+(1-b)*hi
      if(i%stride===0)out.push(hi2)
    }
    return out
  }
  const target=reduce(decodeCenter('FC'))
  // During the spoken-only opening, independent decoding verifies front L/R
  // have no intelligible dialogue or effects. Later both distinct effects play.
  const rms=arr=>Math.sqrt(arr.reduce((sum,v)=>sum+v*v,0)/arr.length)
  const frontRms=['FL','FR'].map(c=>rms(decodeCenter(c).subarray(0,Math.floor(speech.rate*1.2))))
  const centerRms=rms(decodeCenter('FC').subarray(0,Math.floor(speech.rate*1.2)))
  assert.ok(centerRms>.005&&frontRms.every(n=>n<centerRms*.05),'Speech-only center isolation failed')
  function normalized(x,start,y,offset,n,center=false){
    let dot=0,p=0,q=0,mu=0,mv=0
    if(center){for(let j=0;j<n;j++){mu+=x[start+j];mv+=y[offset+j]}mu/=n;mv/=n}
    for(let j=0;j<n;j++){const a=x[start+j]-mu,b=y[offset+j]-mv;dot+=a*b;p+=a*a;q+=b*b}
    return p>0&&q>0?dot/Math.sqrt(p*q):0
  }
  function bestMatch(observed,ref,start,n,center=false){
    let score=0;for(let o=0;o+n<ref.length;o++)score=Math.max(score,normalized(observed,start,ref,o,n,center))
    return score
  }
  function envelope(samples) {
    const period=Math.max(1,Math.round(speech.rate/stride*.02)),out=[]
    for(let i=0;i+period<samples.length;i+=period){let energy=0;for(let j=0;j<period;j++)energy+=samples[i+j]**2;out.push(Math.log(1e-11+energy/period))}
    return out
  }
  function match(actual,i){
    const observed=reduce(actual),window=Math.min(Math.round(speech.rate/stride*.11),Math.floor(observed.length/3))
    let bestAt=0,bestEnergy=0
    for(let k=0;k+window<observed.length;k+=100){let energy=0;for(let j=0;j<window;j++)energy+=observed[k+j]**2;if(energy>bestEnergy){bestEnergy=energy;bestAt=k}}
    assert.ok(bestEnergy>0)
    const waveform=bestMatch(observed,target,bestAt,window)
    const env=envelope(observed),ref=envelope(target),n=Math.min(env.length,Math.floor(ref.length*.75))
    const syllables=bestMatch(env,ref,0,n,true)
    return {waveform,syllables}
  }
  const correlation=[match(speech.left,0),match(speech.right,1)]
  t.diagnostic('Speech-only center reference L/R='+JSON.stringify(correlation)+' sourceFrontRms='+frontRms+' sourceCenterRms='+centerRms+' sampleRate='+speech.rate)
  assert.ok(correlation.every(n=>n.waveform>.5&&n.syllables>.45),'Guest both ears preserve actual spoken dialogue: '+JSON.stringify(correlation))
  assert.ok(first.spectra[0].left>40&&first.spectra[1].right>40,'Distinct left/right effects remain audible after spoken-only opening')
  assert.equal(first.src,originalSource)
  assert.ok(first.stats.total<bytes.length,'first dialogue before full movie read')
  assert.ok(first.stats.max<=2*1024**2)
  await h.waitForFunction(()=>!document.querySelector('#movie').paused)
  // Volume and app call-duck use the same native video.volume property.
  await g.locator('#volume').fill('0.25')
  await g.waitForFunction(()=>Math.abs(window.guestAudioProof().gain-.25)<.04)
  await g.locator('#volume').fill('1')
  await g.waitForFunction(()=>window.guestAudioProof().gain>.95)
  await g.click('#play')
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>document.querySelector('#movie').paused)))
  await g.waitForFunction(()=>!document.querySelector('#movie').muted)
  await g.evaluate(()=>{const seek=document.querySelector('#seek');seek.value='48';seek.dispatchEvent(new Event('change',{bubbles:true}))})
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>Math.abs(document.querySelector('#movie').currentTime-48)<1)))
  await g.click('#play')
  await g.waitForFunction(()=>window.guestAudioProof?.().spectra.every(s=>s.afterSeek>60&&s.afterSeek>s.center+10))
  const after=await g.evaluate(()=>window.guestAudioProof())
  assert.equal(after.src,originalSource)
  assert.equal(signedWrites,writesBefore)
  t.diagnostic('Guest actual UI speech/center proof originalBytes='+bytes.length+' first='+JSON.stringify(first)+' afterSeek='+JSON.stringify(after)+' elapsedMs='+(Date.now()-begin)+' additionalSignedReads='+(signedReads-countBefore))
  await g.click('#guestAudioRestore')
  assert.equal(await g.locator('#movie').getAttribute('src'),originalSource)
  assert.equal(await g.locator('#movie').evaluate(v=>v.muted),false)
  // Inject a failed original-range HEAD request: optional audio must visibly
  // fail and keep native film audio enabled, never silently mute the viewer.
  await g.evaluate(()=>{window.goodGuestFetch=window.fetch;window.fetch=(url,init)=>init?.method==='HEAD'&&String(url).includes('/moon-stream/')?Promise.resolve(new Response(null,{status:503})):window.goodGuestFetch(url,init)})
  await g.click('#guestAudioScan')
  await g.waitForFunction(()=>/Original audio restored/.test(document.querySelector('#guestAudioStatus').textContent))
  assert.equal(await g.locator('#movie').evaluate(v=>v.muted),false)
  await g.evaluate(()=>{window.fetch=window.goodGuestFetch})
  // Re-enable then room-level reload must clean alternate context and retain
  // ordinary movie viewing, without upload or shared state changes.
  await g.click('#guestAudioScan')
  await g.waitForFunction(()=>document.querySelector('#guestAudioTrack').options.length===2)
  await g.selectOption('#guestAudioTrack','1')
  await g.click('#guestAudioApply')
  await g.waitForFunction(()=>document.querySelector('#movie').muted)
  await g.reload()
  await g.locator('#resumeRoom').click()
  await g.waitForFunction(playable)
  assert.equal(await g.locator('#movie').evaluate(v=>v.muted),false)
  assert.equal(signedWrites,writesBefore)
  await h.click('#leave')
})
