// Experiment only: browser-side 5.1 AAC decode, speaker fold-down and stereo
// AAC encoding, with a copied H.264 video. No application changes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { chromium } from 'playwright'

const MAX=2*1024**2
const version='1.66.8'
async function archive(url,integrity){
  const response=await fetch(url)
  assert.equal(response.status,200)
  assert.ok(Number(response.headers.get('Content-Length'))<=3*1024**2)
  const data=Buffer.from(await response.arrayBuffer())
  assert.ok(data.length<=3*1024**2)
  assert.equal(createHash('sha512').update(data).digest('base64'),integrity)
  return data
}
const extract=(data,name)=>execFileSync('tar',['-xzO',name],{input:data,maxBuffer:4*1024**2})
const ff=args=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args])
const probe=(path,args)=>JSON.parse(execFileSync('ffprobe',['-v','error',...args,'-of','json',path],{encoding:'utf8'}))
const videoHashes=path=>probe(path,['-select_streams','v:0','-show_packets','-show_data_hash','sha256','-show_entries','packet=data_hash']).packets.map(p=>p.data_hash)
test('Browser-side AAC speaker downmix keeps center signal in both decoded stereo channels and H264 packet bytes unchanged',{timeout:120000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-browser-surround-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'surround.mkv'),stereo=join(dir,'browser-stereo.mp4')
  ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24','-f','lavfi','-i',
    'aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*880*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-t','8','-map','0:v:0','-map','1:a:0','-c:v','libx264','-preset','ultrafast',
    '-threads','2','-pix_fmt','yuv420p','-g','24','-c:a','aac','-b:a','384k',source])
  assert.equal(probe(source,['-select_streams','a:0','-show_entries','stream=channels']).streams[0].channels,6)

  // Registry release tarballs pinned by SHA512. Local test-only modules are
  // extracted without running package lifecycle scripts or installing anything.
  // AAC extension: MPL-2.0, bundled FFmpeg LGPL license/notices in its tarball;
  // not included in the production app and never publicly served by this test.
  const [main,extension]=await Promise.all([
    archive('https://registry.npmjs.org/mediabunny/-/mediabunny-'+version+'.tgz',
      '/1FZuI/nWLOxvDSNTyTh5dYaVenQvAzfBm3c+jkVCiaPeuR1rSoEKS5plM8l8cJxp2TLD3BhNNtYVp4lHkh4Og=='),
    archive('https://registry.npmjs.org/@mediabunny/aac-encoder/-/aac-encoder-'+version+'.tgz',
      '5hmiSA0KRHbQh8K+xvVBIjzfLQUckiNPpv8Kw9DQ7tbj0xZlTHsx9VMblF11afxnHjcsYdIHQRh+MV5djPbFCA=='),
  ])
  const bundles={
    '/bundle.mjs':extract(main,'package/dist/bundles/mediabunny.min.mjs'),
    '/aac.mjs':extract(extension,'package/dist/bundles/mediabunny-aac-encoder.min.mjs'),
    '/aac-worker.js':extract(extension,'package/dist/bundles/mediabunny-aac-encoder.worker.js'),
  }
  const size=statSync(source).size
  const server=createServer((req,res)=>{
    // Same-origin isolated synthetic harness; no external media requests.
    res.setHeader('Cross-Origin-Opener-Policy','same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy','require-corp')
    if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end(
      '<!doctype html><script type="importmap">{"imports":{"mediabunny":"/bundle.mjs"}}</script><video playsinline></video><button>Play proof</button>')
    if(bundles[req.url])return res.writeHead(200,{'Content-Type':'text/javascript','Content-Length':bundles[req.url].length}).end(bundles[req.url])
    if(req.url==='/input'&&req.method==='GET'){
      const matched=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||'')
      if(!matched)return res.writeHead(416).end()
      const start=Number(matched[1]),end=Number(matched[2]),length=end-start+1
      if(start<0||end>=size||length<=0||length>MAX)return res.writeHead(416).end()
      res.writeHead(206,{'Content-Type':'application/octet-stream','Content-Length':length,
        'Content-Range':'bytes '+start+'-'+end+'/'+size,'Accept-Ranges':'bytes'})
      createReadStream(source,{start,end}).pipe(res);return
    }
    if(req.url==='/output'&&req.method==='POST'){
      const length=Number(req.headers['content-length'])
      if(!Number.isSafeInteger(length)||length<=0||length>MAX)return res.writeHead(413).end()
      let count=0
      req.on('data',chunk=>{count+=chunk.length;if(count>length){req.destroy();return};appendFileSync(stereo,chunk)})
      req.on('end',()=>res.writeHead(count===length?204:400).end());return
    }
    if(req.url==='/stereo.mp4'){
      const data=readFileSync(stereo)
      return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':data.length}).end(data)
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--autoplay-policy=no-user-gesture-required']})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  page.on('pageerror',error=>t.diagnostic('page error '+error.message))
  page.on('console',message=>{if(message.type()==='error'||message.type()==='warning')t.diagnostic(message.text().slice(0,300))})
  await page.goto(origin)
  const report=await page.evaluate(async({size,MAX})=>{
    const {Input,CustomSource,ALL_FORMATS,Output,Mp4OutputFormat,AppendOnlyStreamTarget,Conversion,canEncodeAudio}=await import('mediabunny')
    const nativeAAC=await canEncodeAudio('aac',{numberOfChannels:2,sampleRate:48000,bitrate:192000})
    if(!nativeAAC){
      globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')]='/aac-worker.js'
      const {registerAacEncoder}=await import('/aac.mjs')
      registerAacEncoder()
      if(!(await canEncodeAudio('aac',{numberOfChannels:2,sampleRate:48000,bitrate:192000})))
        throw Error('No stereo AAC encoder after pinned fallback')
    }
    let maxRead=0,maxWrite=0,bytesWritten=0
    const input=new Input({formats:ALL_FORMATS,source:new CustomSource({
      getSize:()=>size,maxCacheSize:512*1024,prefetchProfile:'none',
      read:async(start,end)=>{
        if(end-start>MAX)throw Error('oversize input range')
        const res=await fetch('/input',{headers:{Range:'bytes='+start+'-'+(end-1)}})
        if(res.status!==206||Number(res.headers.get('Content-Length'))!==end-start)throw Error('invalid range')
        const data=new Uint8Array(await res.arrayBuffer())
        if(data.length!==end-start)throw Error('range length mismatch')
        maxRead=Math.max(maxRead,data.length);return data
      },
    })})
    try{
      const video=await input.getPrimaryVideoTrack(),audio=await input.getPrimaryAudioTrack()
      const codec=await audio.getCodec(),channels=await audio.getNumberOfChannels()
      if(codec!=='aac'||channels!==6||!(await audio.canDecode()))throw Error('Browser cannot decode the synthetic 5.1 AAC input')
      if((await video.getCodec())!=='avc')throw Error('Unexpected H264 fixture')
      const output=new Output({format:new Mp4OutputFormat({fastStart:'fragmented',minimumFragmentDuration:1}),
        target:new AppendOnlyStreamTarget(new WritableStream({write:async bytes=>{
          if(!bytes.length)return
          if(bytes.length>MAX)throw Error('oversize output chunk')
          const res=await fetch('/output',{method:'POST',body:bytes,headers:{'Content-Type':'application/octet-stream'}})
          if(res.status!==204)throw Error('append failed')
          bytesWritten+=bytes.length;maxWrite=Math.max(maxWrite,bytes.length)
        }}))})
      const conversion=await Conversion.init({input,output,
        // Default copy-preferred video path; no resizing or other transforms.
        // Audio explicitly MUST decode, downmix, and re-encode.
        video:{codec:'avc',forceTranscode:false},
        audio:{codec:'aac',forceTranscode:true,numberOfChannels:2,sampleRate:48000,bitrate:192000}})
      if(!conversion.isValid||conversion.discardedTracks.length)
        throw Error('Invalid conversion: '+conversion.discardedTracks.map(t=>t.reason).join(','))
      await conversion.execute()
      return {nativeAAC,encoder:nativeAAC?'native WebCodecs AAC':'pinned WASM AAC fallback',channels,maxRead,maxWrite,bytesWritten}
    } finally{input.dispose()}
  },{size,MAX})
  assert.equal(statSync(stereo).size,report.bytesWritten)
  assert.ok(report.maxRead<=MAX&&report.maxWrite<=MAX)
  const actual=probe(stereo,['-select_streams','a:0','-show_entries','stream=codec_name,channels,channel_layout']).streams[0]
  assert.equal(actual.codec_name,'aac')
  assert.equal(actual.channels,2)
  assert.deepEqual(videoHashes(stereo),videoHashes(source),'Browser conversion modified encoded H264 packets')
  t.diagnostic('Browser conversion: '+JSON.stringify(report))

  await page.evaluate(()=>{
    const v=document.querySelector('video')
    v.src='/stereo.mp4'
    document.querySelector('button').onclick=async()=>{
      const ctx=new AudioContext(), split=ctx.createChannelSplitter(2)
      const src=ctx.createMediaElementSource(v)
      src.connect(split);src.connect(ctx.destination)
      const analysers=[ctx.createAnalyser(),ctx.createAnalyser()]
      analysers.forEach((a,i)=>{a.fftSize=4096;split.connect(a,i)})
      await ctx.resume();await v.play()
      window.centerProof=()=>analysers.map(a=>{
        const bins=new Uint8Array(a.frequencyBinCount);a.getByteFrequencyData(bins)
        const get=f=>{const i=Math.round(f*a.fftSize/ctx.sampleRate);return Math.max(bins[i-1],bins[i],bins[i+1])}
        return {backgroundLeft:get(440),backgroundRight:get(660),center:get(880)}
      })
    }
  })
  await page.click('button')
  await page.waitForFunction(()=>{
    const v=window.centerProof?.()
    return v?.[0].center>90&&v?.[1].center>90
      &&v[0].backgroundLeft>90&&v[1].backgroundRight>90
  })
  t.diagnostic('Actual Chromium output after browser-side downmix (6→2 AAC), center and background tones: '+JSON.stringify(await page.evaluate(()=>window.centerProof())))
  t.diagnostic('All original video packet hashes exactly identical; synthetic proof only, not user-file diagnosis or actual device verification.')
})
