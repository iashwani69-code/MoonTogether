// Actual direct WebRTC transport, no cloud provider or original copy.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, openSync, writeSync, ftruncateSync, closeSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
const ff=args=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args])
test('Guest range scan reads valid 3GB logical MP4 sparse container without full read or upload',{timeout:150000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-compat-cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'dual.mp4'),speech=join(dir,'spoken.wav')
  ff(['-f','lavfi','-i','flite=text=This is a synthetic center dialogue test:voice=slt','-ar','48000','-ac','1',speech])
  ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-f','lavfi','-i','aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*(880+220*gte(t\\,6))*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-stream_loop','-1','-i',speech,'-filter_complex','[3:a]pan=5.1|FC=0.3*c0[spoken];[2:a][spoken]amix=inputs=2:duration=first:normalize=0[dialogue]',
    '-t','16','-map','0:v:0','-map','1:a:0','-map','[dialogue]',
    '-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-g','24',
    '-c:a','aac','-b:a','192k','-metadata:s:a:0','language=eng','-metadata:s:a:1','language=hin','-movflags','+faststart',source])
  // A valid trailing ISO BMFF free atom creates a 3GB logical file but the
  // short synthetic video/audio essence and allocated disk blocks stay small.
  // There is no cloud upload and no full-file Buffer read.
  const baseSize=statSync(source).size,logicalSize=3_000_000_000
  const fd=openSync(source,'r+');try{const header=Buffer.alloc(8);header.writeUInt32BE(logicalSize-baseSize,0);header.write('free',4,'ascii');writeSync(fd,header,0,8,baseSize);ftruncateSync(fd,logicalSize)}finally{closeSync(fd)}
  const info=statSync(source);assert.equal(info.size,logicalSize);assert.ok(info.blocks*512<25*1024**2)
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_format','-show_streams','-of','json',source],{encoding:'utf8'}))
  assert.ok(+probe.format.duration>15&&+probe.format.duration<18);assert.equal(+probe.format.size,logicalSize)


  const origin='http://127.0.0.1:3156'
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'3156',STUN_URL:''},stdio:'inherit'})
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
  await h.setInputFiles('#file',source)
  assert.equal(await h.locator('#file').evaluate(el=>el.files[0].size),logicalSize)
  await h.waitForFunction(()=>document.querySelector('#movie').readyState>=2)
  await h.click('#share');const room=await h.locator('#inviteRoomId').inputValue();await h.click('#inviteClose')
  await g.click('#joinToggle');await g.fill('#joinNickname','Guest')
  await g.fill('#joinLink',room);await g.fill('#joinPin','Direct-guest-proof');await g.click('#joinEntry button[type=submit]')
  await g.waitForFunction(()=>document.querySelector('#movie').src.includes('/moon-stream/')&&document.querySelector('#movie').readyState>=2&&!document.querySelector('#movie').error)
  await g.evaluate(()=>{
    const video=document.querySelector('#movie'),src=video.src,orig=window.fetch.bind(window),Original=window.AudioContext
    const stats={reads:0,total:0,max:0}
    window.fetch=async(url,init)=>{
      const response=await orig(url,init)
      if(new URL(url,location.href).href===src&&init?.headers?.Range){
        const size=Number(response.headers.get('Content-Length'));stats.reads++;stats.total+=size;stats.max=Math.max(stats.max,size)
      }
      return response
    }
    let analyzers=[]
    window.AudioContext=class extends Original{
      createGain(){
        const gain=super.createGain(),split=this.createChannelSplitter(2)
        gain.connect(split);analyzers=[this.createAnalyser(),this.createAnalyser()]
        analyzers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
        return gain
      }
    }
    window.largeProof=()=>({stats,src:video.src,muted:video.muted,time:video.currentTime,spectra:analyzers.map(a=>{
      const data=new Uint8Array(a.frequencyBinCount);a.getByteFrequencyData(data);const i=Math.round(880*a.fftSize/a.context.sampleRate);return Math.max(data[i-1],data[i],data[i+1])
    })})
  })
  await g.locator('#guestAudioPanel summary').click()
  await g.click('#guestAudioScan')
  await g.waitForFunction(()=>document.querySelector('#guestAudioTrack').options.length===2)
  await g.selectOption('#guestAudioTrack','1')
  await g.click('#guestAudioApply')
  await g.waitForFunction(()=>!document.querySelector('#play').disabled)
  const src=await g.locator('#movie').getAttribute('src')
  await g.click('#play')
  await g.waitForFunction(()=>window.largeProof?.().spectra.length===2&&window.largeProof().spectra.every(x=>x>60)&&window.largeProof().muted)
  const result=await g.evaluate(()=>window.largeProof())
  assert.equal(result.src,src);assert.ok(result.stats.total<16*1024**2);assert.ok(result.stats.max<=2*1024**2)
  assert.ok(result.time<4)
  t.diagnostic('3GB logical valid sparse MP4, short '+probe.format.duration+'s essence; allocated disk bytes='+info.blocks*512+'; guest actual center='+JSON.stringify(result)+'; no provider upload')
  await g.click('#guestAudioRestore')
  assert.equal(await g.locator('#movie').evaluate(v=>v.muted),false)
  await h.click('#leave')
})
