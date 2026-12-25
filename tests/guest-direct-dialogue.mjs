// Actual direct WebRTC transport, no cloud provider or original copy.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
const ff=args=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args])
test('Guest alternate AAC over ordinary direct WebRTC serves original movie and leaves call audio separate',{timeout:150000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-compat-cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'dual.mkv'),speech=join(dir,'spoken.wav')
  ff(['-f','lavfi','-i','flite=text=This is a synthetic center dialogue test:voice=slt','-ar','48000','-ac','1',speech])
  ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-f','lavfi','-i','aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*(880+220*gte(t\\,6))*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-stream_loop','-1','-i',speech,'-filter_complex','[3:a]pan=5.1|FC=0.3*c0[spoken];[2:a][spoken]amix=inputs=2:duration=first:normalize=0[dialogue]',
    '-t','16','-map','0:v:0','-map','1:a:0','-map','[dialogue]',
    '-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-g','24',
    '-c:a','aac','-b:a','192k','-metadata:s:a:0','language=eng','-metadata:s:a:1','language=hin',source])


  const origin='http://127.0.0.1:3155'
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'3155',STUN_URL:''},stdio:'inherit'})
  t.after(()=>server.kill())
  for(let i=0;i<100;i++){
    if((await fetch(origin+'/health').catch(()=>null))?.status===204)break
    if(i===99)throw Error('Server did not start')
    await new Promise(r=>setTimeout(r,100))
  }
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--disable-features=WebRtcHideLocalIpsWithMdns','--autoplay-policy=no-user-gesture-required','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
  t.after(()=>browser.close())
  async function viewer(role){
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,permissions:['camera','microphone']})
    page.setDefaultTimeout(25000)
    page.on('pageerror',e=>t.diagnostic(role+' '+e.message))
    page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')t.diagnostic(role+' '+m.text().slice(0,350))})
    await page.goto(origin);return page
  }
  const h=await viewer('host'),g=await viewer('guest')
  await h.fill('#nickname','Direct host');await h.fill('#pin','Direct-guest-proof')
  await h.click('#create')
  await h.setInputFiles('#file',{name:'dual.mkv',mimeType:'video/x-matroska',buffer:readFileSync(source)})
  await h.waitForFunction(()=>document.querySelector('#movie').readyState>=2)
  await h.click('#share');const room=await h.locator('#inviteRoomId').inputValue();await h.click('#inviteClose')
  await g.click('#joinToggle');await g.fill('#joinNickname','Guest')
  await g.fill('#joinLink',room);await g.fill('#joinPin','Direct-guest-proof');await g.click('#joinEntry button[type=submit]')
  await g.waitForFunction(()=>document.querySelector('#movie').src.includes('/moon-stream/')&&document.querySelector('#movie').readyState>=2&&!document.querySelector('#movie').error)
  const bytes=readFileSync(source)
  // Establish microphone call before alternate audio is enabled. Two virtual
  // pages share one desktop browser; focusing host during active guest playback
  // can trigger the real background safety fallback; physical phones are separate.
  await h.click('#mic')
  await g.waitForFunction(()=>document.querySelector('#remote').srcObject?.getAudioTracks().some(t=>t.readyState==='live'&&!t.muted))
  await g.getByText('Viewing settings',{exact:true}).click()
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
    window.AudioContext=class extends OriginalContext{
      createGain(){
        const gain=super.createGain()
        if(!activeGain){
          activeGain=gain
          const split=this.createChannelSplitter(2)
          gain.connect(split)
          analyzers=[this.createAnalyser(),this.createAnalyser()]
          analyzers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
        }
        return gain
      }
    }
    window.guestAudioProof=()=>({stats,src:video.src,muted:video.muted,paused:video.paused,
      gain:activeGain?.gain.value,contextState:activeGain?.context.state,currentTime:video.currentTime,spectra:analyzers.map(a=>{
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
    const x=window.guestAudioProof?.();return x?.spectra?.length===2&&x.spectra.every(s=>s.center>60)&&x.muted
  })
  const first=await g.evaluate(()=>window.guestAudioProof())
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
  await g.check('#duck')
  await g.locator('#volume').fill('0.4')
  await g.waitForFunction(()=>document.querySelector('#movie').volume<.45&&Math.abs(window.guestAudioProof().gain-document.querySelector('#movie').volume)<.05)
  t.diagnostic('Paused alternate gain follows native movie volume '+await g.locator('#movie').evaluate(v=>v.volume))
  await g.click('#play')
  await g.waitForFunction(()=>document.querySelector('#movie').muted&&Math.abs(window.guestAudioProof().gain-document.querySelector('#movie').volume)<.05&&window.guestAudioProof().spectra.every(s=>s.center>20)).catch(async error=>{t.diagnostic('call gain failure state '+JSON.stringify(await g.evaluate(()=>({native:document.querySelector('#movie').volume,hidden:document.hidden,status:document.querySelector('#guestAudioStatus').textContent,proof:window.guestAudioProof()}))));throw error})
  t.diagnostic('Live remote call remains separate; alternate gain matches established movie volume '+await g.locator('#movie').evaluate(v=>v.volume))
  assert.equal(await g.locator('#remote').evaluate(v=>v.muted),false)
  await g.click('#play')
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>document.querySelector('#movie').paused)))
  await g.uncheck('#duck')
  await g.locator('#volume').fill('1')
  await g.waitForFunction(()=>document.querySelector('#movie').volume>.95)
  await g.evaluate(()=>{const seek=document.querySelector('#seek');seek.value='9';seek.dispatchEvent(new Event('change',{bubbles:true}))})
  await Promise.all([h,g].map(page=>page.waitForFunction(()=>Math.abs(document.querySelector('#movie').currentTime-9)<1)))
  await g.click('#play')
  await g.waitForFunction(()=>window.guestAudioProof?.().spectra.every(s=>s.afterSeek>60&&s.afterSeek>s.center+10))
  const after=await g.evaluate(()=>window.guestAudioProof())
  assert.equal(after.src,originalSource)
  t.diagnostic('Guest actual UI speech/center proof originalBytes='+bytes.length+' first='+JSON.stringify(first)+' afterSeek='+JSON.stringify(after)+' elapsedMs='+(Date.now()-begin))
  await g.click('#guestAudioRestore')
  assert.equal(await g.locator('#movie').getAttribute('src'),originalSource)
  assert.equal(await g.locator('#movie').evaluate(v=>v.muted),false)

  // Restore did not touch any call media element or local microphone controls.
  assert.equal(await g.locator('#remote').evaluate(v=>v.muted),false)
  await h.click('#leave')
})
