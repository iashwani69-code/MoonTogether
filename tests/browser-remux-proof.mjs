// Experiment only: actual Chromium-side demux and copy remux from bounded
// HTTP ranges into append-only outputs. No app/player/provider code is modified.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { chromium } from 'playwright'

const MAX = 2 * 1024 ** 2
const MEDIA_BUNNY_VERSION = '1.66.8'
const PACKAGE_SHA512 = '/1FZuI/nWLOxvDSNTyTh5dYaVenQvAzfBm3c+jkVCiaPeuR1rSoEKS5plM8l8cJxp2TLD3BhNNtYVp4lHkh4Og=='
// Pin exact registry version and integrity. Only extract browser bundle into RAM;
// no install, transitive dependencies, lifecycle scripts or production dependency.
async function verifiedBundle() {
  const response = await fetch('https://registry.npmjs.org/mediabunny/-/mediabunny-' + MEDIA_BUNNY_VERSION + '.tgz')
  assert.equal(response.status, 200)
  assert.ok(Number(response.headers.get('Content-Length')) <= 3*1024**2)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes.byteLength <= 3*1024**2)
  assert.equal(createHash('sha512').update(bytes).digest('base64'), PACKAGE_SHA512)
  return execFileSync('tar', ['-xzO', 'package/dist/bundles/mediabunny.min.mjs'],
    { input:bytes, maxBuffer:4*1024**2 })
}
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-y', ...args])
const probe = (file, args) => JSON.parse(execFileSync('ffprobe', [
  '-v','error',...args,'-of','json',file,
], { encoding:'utf8', maxBuffer:8*1024**2 }))
const packetHashes = (file, stream) => probe(file, ['-select_streams',stream,
  '-show_packets','-show_data_hash','sha256','-show_entries','packet=data_hash',
]).packets.map(p=>p.data_hash)
const listen = async server => {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  return 'http://127.0.0.1:' + server.address().port
}
function serveBounded(req,res,file,stats) {
  const size=statSync(file).size
  const matched=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '')
  if(!matched) return res.writeHead(416).end()
  const start=Number(matched[1]), end=Number(matched[2]), length=end-start+1
  if(start<0 || end>=size || length<=0 || length>MAX) return res.writeHead(416).end()
  stats.reads++;stats.inputBytes+=length;stats.maxRead=Math.max(stats.maxRead,length)
  res.writeHead(206,{'Content-Length':length,'Content-Range':'bytes '+start+'-'+end+'/'+size,
    'Accept-Ranges':'bytes','Content-Type':'application/octet-stream'})
  createReadStream(file,{start,end}).pipe(res)
}

test('Chromium demuxes MP4/MKV range inputs and append-only remuxes one video plus two AAC tracks, no transcode', {timeout:120000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-browser-remux-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const mp4=join(dir,'source.mp4'),mkv=join(dir,'source.mkv')
  ff(['-f','lavfi','-i','testsrc2=size=1920x1080:rate=24',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000',
    '-f','lavfi','-i','sine=frequency=880:sample_rate=48000',
    '-t','18','-map','0:v:0','-map','1:a:0','-map','2:a:0',
    '-c:v','libx264','-profile:v','baseline','-level:v','4.0','-threads','2',
    '-preset','ultrafast','-b:v','2500k','-maxrate','3000k','-bufsize','3000k',
    '-g','24','-keyint_min','24','-sc_threshold','0','-pix_fmt','yuv420p',
    '-c:a','aac','-b:a','96k','-metadata:s:a:0','language=eng',
    '-metadata:s:a:1','language=hin','-movflags','+faststart',mp4])
  ff(['-i',mp4,'-map','0','-c','copy',mkv])
  const bundle=await verifiedBundle()
  const stats={reads:0,inputBytes:0,maxRead:0,writes:0,outputBytes:0,maxWrite:0}
  const files={mp4,mkv}
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://127.0.0.1').pathname
    if(path==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Test-only remux</title>')
    if(path==='/bundle.mjs')return res.writeHead(200,{'Content-Type':'text/javascript','Content-Length':bundle.length}).end(bundle)
    const input=/^\/input\/(mp4|mkv)$/.exec(path)
    if(input&&req.method==='GET')return serveBounded(req,res,files[input[1]],stats)
    const output=/^\/output\/(mp4|mkv)\/(video|audio0|audio1)$/.exec(path)
    if(output&&req.method==='POST'){
      const target=join(dir,output[1]+'-'+output[2]+'.mp4')
      const announced=Number(req.headers['content-length'])
      if(!Number.isSafeInteger(announced)||announced<=0||announced>MAX)
        return res.writeHead(413).end()
      let length=0
      req.on('data',chunk=>{
        length+=chunk.byteLength
        if(length>announced){req.destroy();return}
        appendFileSync(target,chunk)
      })
      req.on('end',()=>{
        if(length!==announced)return res.writeHead(400).end()
        stats.writes++;stats.outputBytes+=length;stats.maxWrite=Math.max(stats.maxWrite,length)
        res.writeHead(204).end()
      })
      return
    }
    res.writeHead(404).end()
  })
  const origin=await listen(server);t.after(()=>server.close())
  const browser=await chromium.launch({executablePath:process.env.CHROME})
  t.after(()=>browser.close())
  for(const format of ['mp4','mkv']){
    const size=statSync(files[format]).size
    assert.ok(size>2*MAX, 'fixture must exceed individual range cap')
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
    try{
      await page.goto(origin)
      const report=await page.evaluate(async ({format,size,MAX})=>{
        const {Input, CustomSource, ALL_FORMATS, Output, Mp4OutputFormat,
          AppendOnlyStreamTarget, EncodedPacketSink, EncodedVideoPacketSource,
          EncodedAudioPacketSource}=await import('/bundle.mjs')
        let readPeak=0,writePeak=0,activeReads=0,activeWrites=0,readConcurrency=0,writeConcurrency=0
        const input=new Input({formats:ALL_FORMATS,source:new CustomSource({
          getSize:()=>size,
          read:async(start,end)=>{
            if(end-start>MAX)throw Error('demux requested oversized range '+(end-start))
            activeReads++;readConcurrency=Math.max(readConcurrency,activeReads)
            try{
              const r=await fetch('/input/'+format,{headers:{Range:'bytes='+start+'-'+(end-1)}})
              if(r.status!==206||Number(r.headers.get('Content-Length'))!==end-start)
                throw Error('missing or incorrect partial response')
              const data=new Uint8Array(await r.arrayBuffer())
              if(data.length!==end-start)throw Error('incorrect partial data')
              readPeak=Math.max(readPeak,data.length)
              return data
            } finally{activeReads--}
          }, maxCacheSize:512*1024,prefetchProfile:'none',
        })})
        try{
          const videos=await input.getVideoTracks(),audios=await input.getAudioTracks()
          if(videos.length!==1||audios.length!==2)throw Error('unexpected track count')
          const results=[]
          for(const [name,track] of [['video',videos[0]],['audio0',audios[0]],['audio1',audios[1]]]){
            const video=name==='video',codec=await track.getCodec(),language=await track.getLanguageCode()
            if(codec!==(video?'avc':'aac'))throw Error('copy-remux unsupported codec '+codec)
            const decoderConfig=await track.getDecoderConfig()
            if(!decoderConfig)throw Error('no decoder configuration')
            let outputBytes=0
            const writable=new WritableStream({write:async bytes=>{
              if(bytes.byteLength>MAX)throw Error('oversized writer chunk '+bytes.byteLength)
              // The writer may receive empty flushes; skip those.
              if(!bytes.byteLength)return
              activeWrites++;writeConcurrency=Math.max(writeConcurrency,activeWrites)
              try{
                const res=await fetch('/output/'+format+'/'+name,{method:'POST',body:bytes,headers:{'Content-Type':'application/octet-stream'}})
                if(res.status!==204)throw Error('append failed '+res.status)
                outputBytes+=bytes.length;writePeak=Math.max(writePeak,bytes.length)
              } finally{activeWrites--}
            }})
            const output=new Output({format:new Mp4OutputFormat({fastStart:'fragmented',minimumFragmentDuration:1}),
              target:new AppendOnlyStreamTarget(writable)})
            const source=video?new EncodedVideoPacketSource(codec):new EncodedAudioPacketSource(codec)
            if(video)output.addVideoTrack(source)
            else output.addAudioTrack(source,{languageCode:language})
            await output.start()
            const sink=new EncodedPacketSink(track)
            let packet=await sink.getFirstPacket(),count=0
            while(packet){
              await source.add(packet,count===0?{decoderConfig}:undefined)
              count++
              // Pull one encoded packet, then await writer backpressure. No
              // VideoDecoder, VideoEncoder, AudioDecoder or AudioEncoder.
              packet=await sink.getNextPacket(packet)
            }
            await output.finalize()
            results.push({name,codec,language,count,outputBytes})
          }
          return {results,readPeak,writePeak,readConcurrency,writeConcurrency}
        } finally{input.dispose()}
      },{format,size,MAX})
      assert.equal(report.results.length,3)
      assert.deepEqual(report.results.slice(1).map(x=>x.language),['eng','hin'])
      for(const [i,stream] of ['v:0','a:0','a:1'].entries()){
        const output=join(dir,format+'-'+report.results[i].name+'.mp4')
        assert.equal(statSync(output).size,report.results[i].outputBytes)
        const expected=packetHashes(files[format],stream)
        const actual=packetHashes(output,i===0?'v:0':'a:0')
        assert.deepEqual(actual,expected,format+' '+stream+' browser remux changed encoded packets')
        assert.equal(report.results[i].count,expected.length)
      }
      assert.ok(report.readPeak<=MAX&&report.readPeak<size)
      assert.ok(report.writePeak<=MAX)
      assert.equal(report.writeConcurrency,1)
      t.diagnostic(format+' browser-only copy remux: '+JSON.stringify(report))
    } finally{await page.close()}
  }
  assert.ok(stats.maxRead<=MAX&&stats.maxWrite<=MAX)
  t.diagnostic('Range server and sequential output backpressure: '+JSON.stringify(stats))
})

test('Synthetic 5.1 center-tone downmix to stereo AAC keeps video bytes and audible center on both Chromium channels', {timeout:90000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-surround-proof-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'surround.mkv'),stereo=join(dir,'stereo.mp4')
  ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24','-f','lavfi','-i',
    'aevalsrc=0.11*sin(2*PI*440*t)|0.11*sin(2*PI*660*t)|0.18*sin(2*PI*880*t)|0|0|0:sample_rate=48000:channel_layout=5.1',
    '-t','6','-map','0:v:0','-map','1:a:0','-c:v','libx264','-preset','ultrafast',
    '-threads','2','-pix_fmt','yuv420p','-g','24','-c:a','aac','-b:a','384k',source])
  const original=probe(source,['-select_streams','a:0','-show_entries','stream=channels,channel_layout']).streams[0]
  assert.equal(original.channels,6)
  ff(['-i',source,'-map','0:v:0','-map','0:a:0','-c:v','copy',
    '-af','pan=stereo|FL=0.60*FL+0.42*FC+0.42*BL|FR=0.60*FR+0.42*FC+0.42*BR',
    '-c:a','aac','-b:a','192k','-movflags','+faststart',stereo])
  const remux=probe(stereo,['-select_streams','a:0','-show_entries','stream=channels,channel_layout']).streams[0]
  assert.equal(remux.channels,2)
  assert.deepEqual(packetHashes(stereo,'v:0'),packetHashes(source,'v:0'))
  const server=createServer((req,res)=>{
    if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><video src="/stereo.mp4" playsinline></video><button>Play</button>')
    if(req.url==='/stereo.mp4'){
      const data=readFileSync(stereo)
      return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':data.length}).end(data)
    }
    res.writeHead(404).end()
  })
  const origin=await listen(server);t.after(()=>server.close())
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--autoplay-policy=no-user-gesture-required']});t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  await page.goto(origin)
  await page.evaluate(()=>{
    const v=document.querySelector('video')
    document.querySelector('button').onclick=async()=>{
      const ctx=new AudioContext()
      const split=ctx.createChannelSplitter(2)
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
    const values=window.centerProof?.()
    return values?.[0].center>90&&values?.[1].center>90
      && values[0].backgroundLeft>90&&values[1].backgroundRight>90
  })
  t.diagnostic('Decoded actual stereo channels after fold-down: '+JSON.stringify(await page.evaluate(()=>window.centerProof())))
  t.diagnostic('6-channel AAC→stereo AAC only; compressed video packet hashes identical. This is not a diagnosis of the user file.')
})
