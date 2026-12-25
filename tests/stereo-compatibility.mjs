// Exercise the actual host-only compatibility controls under the same CSP
// as production, with a generated MKV, two AAC languages and a real guest.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

const ff=args=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args])
const probe=(path,args)=>JSON.parse(execFileSync('ffprobe',['-v','error',...args,'-of','json',path],{encoding:'utf8'}))
const videoHashes=path=>probe(path,['-select_streams','v:0','-show_packets','-show_data_hash','sha256','-show_entries','packet=data_hash']).packets.map(p=>p.data_hash)

test('Opt-in host OPFS stereo preparation selects one language, copies H264 and guest hears center; normal room restored after reload',{timeout:120000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-compat-ui-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'dual.mkv'),prepared=join(dir,'prepared.mp4')
  ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-f','lavfi','-i','aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*880*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-t','12','-map','0:v:0','-map','1:a:0','-map','2:a:0',
    '-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-g','24',
    '-c:a','aac','-b:a','192k','-metadata:s:a:0','language=eng','-metadata:s:a:1','language=hin',source])
  const port='3152',origin='http://127.0.0.1:'+port
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,STUN_URL:''},stdio:'inherit'})
  t.after(()=>server.kill())
  for(let i=0;i<100;i++){
    if((await fetch(origin+'/health').catch(()=>null))?.status===204)break
    if(i===99)throw Error('test server did not start')
    await new Promise(r=>setTimeout(r,100))
  }
  const documentPolicy=(await fetch(origin)).headers.get('Content-Security-Policy')
  const workerPolicy=(await fetch(origin+'/compat-aac-worker.js')).headers.get('Content-Security-Policy')
  assert.ok(documentPolicy&&!documentPolicy.includes('wasm-unsafe-eval'))
  assert.ok(workerPolicy?.includes("'wasm-unsafe-eval'"))
  assert.ok(!workerPolicy.includes("'unsafe-eval'"))
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--disable-features=WebRtcHideLocalIpsWithMdns','--autoplay-policy=no-user-gesture-required']});t.after(()=>browser.close())
  const h=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  const g=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  for(const page of [h,g]){
    page.setDefaultTimeout(20000)
    page.on('pageerror',e=>t.diagnostic(e.message))
    page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')t.diagnostic(m.text().slice(0,500))})
  }
  await h.goto(origin)
  await h.fill('#nickname','Stereo host')
  await h.fill('#pin','Stereo-test-pin')
  await h.click('#create')
  await h.waitForFunction(()=>!document.querySelector('#compatFile').disabled)
  await h.locator('#compatPanel summary').click()
  await h.setInputFiles('#compatFile',source)
  await h.waitForFunction(()=>document.querySelector('#compatAudio').options.length===2 || /cannot|unsupported|unavailable/i.test(document.querySelector('#compatStatus').textContent))
  assert.equal(await h.locator('#compatAudio option').count(),2,await h.locator('#compatStatus').textContent())
  assert.match(await h.locator('#compatAudio option').nth(0).textContent(),/English|eng/i)
  assert.match(await h.locator('#compatAudio option').nth(1).textContent(),/Hindi|hin/i)
  await h.selectOption('#compatAudio','1')
  await h.evaluate(()=>{
    window.originalStorageEstimate=navigator.storage.estimate.bind(navigator.storage)
    navigator.storage.estimate=async()=>({quota:1024,usage:0})
  })
  await h.click('#compatPrepare')
  await h.waitForFunction(()=>document.querySelector('#compatCancel').hidden&&/Not enough temporary browser disk space/.test(document.querySelector('#compatStatus').textContent))
  assert.equal(await h.evaluate(()=>sessionStorage.getItem('moontogether.compatibility.v1')),null)
  await h.evaluate(()=>{navigator.storage.estimate=window.originalStorageEstimate})
  // Slow only disk writes in this cancellation exercise, not the actual
  // successful preparation or decoder. A cancelled copy must not remain.
  await h.evaluate(()=>{
    const prototype=FileSystemWritableFileStream.prototype
    window.originalCompatDiskWrite=prototype.write
    prototype.write=async function(...args){await new Promise(r=>setTimeout(r,100));return window.originalCompatDiskWrite.apply(this,args)}
  })
  await h.click('#compatPrepare')
  await h.waitForFunction(()=>/Preparing stereo copy/.test(document.querySelector('#compatStatus').textContent))
  await h.click('#compatCancel')
  await h.waitForFunction(()=>document.querySelector('#compatCancel').hidden&&/Preparation cancelled/i.test(document.querySelector('#compatStatus').textContent))
  assert.equal(await h.evaluate(()=>sessionStorage.getItem('moontogether.compatibility.v1')),null)
  await h.waitForFunction(async()=>{
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('moontogether-stereo-compat-v1')
    for await(const name of dir.keys())if(name.startsWith('mtc-'))return false
    return true
  })
  await h.evaluate(()=>{FileSystemWritableFileStream.prototype.write=window.originalCompatDiskWrite})
  await h.click('#compatPrepare')
  await h.waitForFunction(()=>document.querySelector('#compatCancel').hidden&&/Stereo copy prepared|failed|cannot|unavailable|exceed|permission|enough|stopped/i.test(document.querySelector('#compatStatus').textContent),{},{timeout:60000})
  assert.match(await h.locator('#compatStatus').textContent(),/Stereo copy prepared/)
  await h.waitForFunction(()=>document.querySelector('#movie').readyState>=2)
  const {marker,base64}=await h.evaluate(async()=>{
    const marker=JSON.parse(sessionStorage.getItem('moontogether.compatibility.v1'))
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('moontogether-stereo-compat-v1')
    const f=await (await dir.getFileHandle(marker.name)).getFile()
    // Read the small generated test fixture only; production uses disk-backed
    // File slices and never assembles the full output in memory.
    const data=new Uint8Array(await f.arrayBuffer());let binary=''
    for(let i=0;i<data.length;i+=16384)binary+=String.fromCharCode(...data.subarray(i,i+16384))
    return {marker,base64:btoa(binary)}
  })
  writeFileSync(prepared,Buffer.from(base64,'base64'))
  const streams=probe(prepared,['-show_streams']).streams
  assert.equal(streams.filter(s=>s.codec_type==='audio').length,1)
  const audio=streams.find(s=>s.codec_type==='audio')
  assert.equal(audio.codec_name,'aac');assert.equal(audio.channels,2)
  assert.equal(audio.tags?.language,'hin')
  assert.deepEqual(videoHashes(prepared),videoHashes(source),'Optional compatibility changed encoded video bytes')
  // Reload must retain the same OPFS temporary copy, not rerun conversion.
  await h.reload();await h.locator('#resumeRoom').waitFor();await h.click('#resumeRoom')
  await h.waitForFunction(()=>!document.querySelector('#compatResume').hidden)
  await h.locator('#compatPanel summary').click()
  await h.click('#compatResume')
  await h.waitForFunction(()=>document.querySelector('#movie').readyState>=2)
  assert.equal(await h.evaluate(()=>JSON.parse(sessionStorage.getItem('moontogether.compatibility.v1')).name),marker.name)
  await h.click('#share')
  const room=await h.locator('#inviteRoomId').inputValue()
  await h.click('#inviteClose')
  await g.goto(origin);await g.click('#joinToggle');await g.fill('#joinNickname','Stereo guest')
  await g.fill('#joinLink',room);await g.fill('#joinPin','Stereo-test-pin');await g.click('#joinEntry button[type=submit]')
  await g.waitForFunction(()=>document.querySelector('#movie').readyState>=2)
  assert.ok(await g.locator('#compatPanel').isHidden())
  await g.evaluate(()=>{
    const v=document.querySelector('#movie')
    document.querySelector('#play').addEventListener('click',async()=>{
      const context=new AudioContext(),split=context.createChannelSplitter(2)
      const src=context.createMediaElementSource(v);src.connect(split);src.connect(context.destination)
      const analysers=[context.createAnalyser(),context.createAnalyser()]
      analysers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
      await context.resume()
      window.stereoProof=()=>analysers.map(a=>{
        const bins=new Uint8Array(a.frequencyBinCount);a.getByteFrequencyData(bins)
        const get=f=>{const i=Math.round(f*a.fftSize/context.sampleRate);return Math.max(bins[i-1],bins[i],bins[i+1])}
        return {center:get(880),left:get(440),right:get(660),wrongLanguage:get(330)}
      })
    },{once:true})
  })
  await g.waitForFunction(()=>!document.querySelector('#play').disabled)
  await g.click('#play')
  await g.waitForFunction(()=>{
    const x=window.stereoProof?.()
    return x?.[0].center>80&&x?.[1].center>80&&x[0].left>80&&x[1].right>80&&x[0].center>x[0].wrongLanguage+20
  })
  t.diagnostic('Guest actual stereo spectra: '+JSON.stringify(await g.evaluate(()=>window.stereoProof())))
  await h.waitForFunction(()=>!document.querySelector('#movie').paused)
  await h.click('#leave')
  await h.waitForFunction(()=>sessionStorage.getItem('moontogether.compatibility.v1')===null)
  await h.waitForFunction(async name=>{
    try { const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('moontogether-stereo-compat-v1'); await dir.getFileHandle(name); return false }
    catch { return true }
  },marker.name)
  t.diagnostic('Prepared one selected language, all original video packet hashes identical, guest heard center, same OPFS file restored without reprocessing.')
})
