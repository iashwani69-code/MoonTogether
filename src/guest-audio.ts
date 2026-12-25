
/** Local guest-only alternate audio. Never writes, uploads, remuxes or changes
 * the shared video source. The native video clock remains authoritative. */
import type { Input as MediaInput, InputAudioTrack } from 'mediabunny'

const MAX_READ = 2 * 1024 ** 2
const CACHE = 2 * 1024 ** 2
const MAX_SCAN_BYTES = 16 * 1024 ** 2
const MAX_PCM_BYTES = 2 * 1024 ** 2
const LOOKAHEAD = .35
const WAIT_MS = 12000
const MAX_NODES = 64

function streamUrl(video: HTMLVideoElement): string | null {
  try {
    const u = new URL(video.src)
    const prefix = new URL('./moon-stream/', document.baseURI)
    if (u.origin !== prefix.origin || u.search || u.hash ||
        !u.pathname.startsWith(prefix.pathname) ||
        !/^[a-f0-9]{32}$/.test(u.pathname.slice(prefix.pathname.length))) return null
    return u.href
  } catch { return null }
}
type Track = { track: InputAudioTrack; name: string; supported: boolean; channels: number }

export function bindGuestAudio(video: HTMLVideoElement, isGuest: () => boolean) {
  const panel = document.getElementById('guestAudioPanel')!
  const scan = document.getElementById('guestAudioScan') as HTMLButtonElement
  const select = document.getElementById('guestAudioTrack') as HTMLSelectElement
  const apply = document.getElementById('guestAudioApply') as HTMLButtonElement
  const restore = document.getElementById('guestAudioRestore') as HTMLButtonElement
  const status = document.getElementById('guestAudioStatus')!
  let operation: AbortController | undefined, input: MediaInput | undefined
  let source = '', tracks: Track[] = [], context: AudioContext | undefined
  let active = false, initialMuted = false, gain: GainNode | undefined
  let epoch = 0, iterator: AsyncGenerator<import('mediabunny').WrappedAudioBuffer, void, unknown> | undefined
  let chosen: Track | undefined, maxPcm = 0, queuedPcm = 0
  let mutedByUs = false, readyTimer = 0, driftTimer = 0
  let anchor = 0, rate = 1, scheduledAt = 0, lastOutputEnd = 0
  const nodes = new Map<AudioBufferSourceNode, number>()

  function message(s: string) { status.textContent = s }
  function update() {
    const url = isGuest() ? streamUrl(video) : null
    panel.hidden = !url || !video.readyState
    if (source && source !== url) reset()
    scan.disabled = !url || !video.readyState || !!operation
    select.disabled = active || !tracks.some(t => t.supported)
    apply.disabled = active || select.disabled || !tracks[Number(select.value)]?.supported
    restore.disabled = !operation && !active
  }
  function stopNodes() {
    epoch++
    clearTimeout(readyTimer); clearInterval(driftTimer)
    const it = iterator
    iterator = undefined
    void it?.return().catch(() => {})
    for (const node of nodes.keys()) {
      node.onended = null
      try { node.stop() } catch {}
      node.disconnect()
    }
    nodes.clear()
    queuedPcm = 0
    scheduledAt = 0
    lastOutputEnd = 0
  }
  function restoreNative() {
    if (mutedByUs) {
      mutedByUs = false
      video.muted = initialMuted
    }
  }
  function halt() {
    active = false
    stopNodes()
    restoreNative()
    const ctx = context
    context = undefined; gain = undefined; chosen = undefined
    void ctx?.close().catch(() => {})
  }
  function reset(reason = '') {
    halt()
    const previous = operation
    operation = undefined
    previous?.abort()
    input?.dispose()
    input = undefined
    source = ''; tracks = []
    select.replaceChildren(new Option('Find audio tracks first', ''))
    message(reason)
    update()
  }
  function fail(error: unknown) {
    reset('Original audio restored. ' + (error instanceof Error ? error.message : 'Alternate audio unavailable.'))
  }
  function ensureCurrent(controller: AbortController) {
    if (controller.signal.aborted || operation !== controller || streamUrl(video) !== source)
      throw new DOMException('Audio source changed', 'AbortError')
  }
  async function readRange(url: string, controller: AbortController, method: 'HEAD' | 'GET', start?: number, end?: number) {
    ensureCurrent(controller)
    const timeout = window.setTimeout(() => controller.abort(new Error('Audio range timed out.')), WAIT_MS)
    try {
      const response = await fetch(url,{method,cache:'no-store',credentials:'same-origin',
        redirect:'error',signal:controller.signal,
        headers: method === 'GET' ? {Range: 'bytes='+start+'-'+(end!-1)} : {}})
      ensureCurrent(controller)
      if (method === 'HEAD') {
        const size = Number(response.headers.get('Content-Length'))
        if (!response.ok || !Number.isSafeInteger(size) || size <= 0) throw Error('Original range stream unavailable.')
        return size
      }
      const expected = end!-start!
      const length = Number(response.headers.get('Content-Length'))
      if (response.status !== 206 || length !== expected ||
          !response.headers.get('Content-Range')?.startsWith('bytes '+start+'-'+(end!-1)+'/')) {
        await response.body?.cancel()
        throw Error('Original movie range is unavailable.')
      }
      // Content length is checked before reading; never allocate a full movie.
      const reader = response.body?.getReader()
      if (!reader) throw Error('Audio range is unavailable.')
      const out = new Uint8Array(expected)
      let offset = 0
      try {
        for (;;) {
          const {value,done}=await reader.read()
          if (done) break
          if (!value || offset+value.length>expected) throw Error('Invalid audio range length.')
          out.set(value,offset);offset+=value.length
        }
      } finally { await reader.cancel().catch(()=>{});reader.releaseLock() }
      if (offset !== expected) throw Error('Incomplete audio range.')
      return out
    } finally { clearTimeout(timeout) }
  }
  scan.onclick = async () => {
    reset()
    const url = isGuest() && streamUrl(video)
    if (!url || !video.readyState) return
    const controller = new AbortController()
    operation = controller; source = url
    controller.signal.addEventListener('abort',()=>{if(operation===controller)fail(controller.signal.reason||Error('Audio range failed.'))},{once:true})
    message('Finding alternate movie audio…');update()
    let scanning = true, scanBytes = 0
    const scanDeadline = window.setTimeout(()=>controller.abort(Error('Audio metadata scan took too long.')),WAIT_MS)
    try {
      const {Input,ALL_FORMATS,CustomSource} = await import('mediabunny')
      ensureCurrent(controller)
      const size = await readRange(url,controller,'HEAD') as number
      ensureCurrent(controller)
      let inFlight = 0
      input = new Input({formats:ALL_FORMATS,source:new CustomSource({
        getSize:()=>size,maxCacheSize:CACHE,prefetchProfile:'none',
        read:async(start,end)=>{
          ensureCurrent(controller)
          if (end-start>MAX_READ || inFlight>=2) throw Error('Audio range exceeded the safe read limit.')
          if(scanning){scanBytes+=end-start;if(scanBytes>MAX_SCAN_BYTES)throw Error('Audio metadata scan exceeded the safe byte limit.')}
          inFlight++
          try{return await readRange(url,controller,'GET',start,end) as Uint8Array}
          finally{inFlight--}
        },
      })})
      const found = await input.getAudioTracks()
      ensureCurrent(controller)
      if (!found.length || found.length>32) throw Error('No supported movie audio tracks found.')
      tracks = await Promise.all(found.map(async (track,i)=>{
        const codec=await track.getCodec(), channels=await track.getNumberOfChannels()
        const lang=await track.getLanguageCode(), name=await track.getName()
        const language=lang==='hin'?'Hindi':lang==='eng'?'English':lang==='und'?'Audio '+(i+1):lang
        const supported=codec==='aac' && [1,2,6].includes(channels) && await track.canDecode()
        return {track,channels,supported,name:(name||language)+(name&&lang!=='und'?' ('+language+')':'')+' · '+(codec||'unknown')+' · '+channels+'ch'+(supported?'':' (unsupported)')}
      }))
      ensureCurrent(controller)
      select.replaceChildren(...tracks.map((t,i)=>{const option=new Option(t.name,String(i));option.disabled=!t.supported;return option}))
      const first=tracks.findIndex(t=>t.supported)
      if (first<0) throw Error('No decodable AAC mono, stereo or 5.1 track. AC3/EAC3, DTS and 7.1 are not supported here.')
      select.value=String(first)
      scanning=false
      message('Choose a language, then use alternate audio. Video stays unchanged.')
      update()
    } catch(e) { if(operation===controller)fail(e) }
    finally { clearTimeout(scanDeadline) }
  }
  select.onchange=update
  function volume() {
    if(!gain || !context)return
    const level=initialMuted?0:video.volume, now=context.currentTime
    gain.gain.cancelScheduledValues(now)
    // A disconnected/idle audio graph may not advance its AudioParam ramp.
    // Apply immediately while paused or empty; ramp only audible changes.
    if(video.paused || !nodes.size)gain.gain.value=level
    else gain.gain.setTargetAtTime(level,now,.01)
  }
  function restart() {
    stopNodes()
    restoreNative()
    if(!active || !context || !chosen || !input || !operation) return
    // Silence alternate audio while paused, stalled or seeking. Preserve the
    // native stream, and restore native audio on failure or explicit disable.
    if(video.paused || video.seeking || video.readyState<2 || document.hidden) return
    if(streamUrl(video)!==source) {reset();return}
    const ctx=context, out=gain!, controller=operation, track=chosen, id=epoch
    volume() // latest native volume and existing call duck before scheduling
    rate=video.playbackRate
    if(!Number.isFinite(rate)||rate<.75||rate>1.25){fail(Error('Unsupported movie playback rate.'));return}
    anchor=ctx.currentTime+.06-video.currentTime/rate
    const startTime=Math.max(0,video.currentTime-.08)
    readyTimer=window.setTimeout(()=>{if(id===epoch)fail(Error('Alternate audio could not keep up.'))},WAIT_MS)
    const live=()=>active&&id===epoch&&!controller.signal.aborted&&!video.paused&&!video.seeking&&streamUrl(video)===source&&!document.hidden
    void (async()=>{
      try {
        const {AudioBufferSink}=await import('mediabunny')
        if(!live())return
        const it=new AudioBufferSink(track.track).buffers(startTime)
        iterator=it
        for await(const {buffer,timestamp} of it){
          if(!live())break
          if(buffer.numberOfChannels!==track.channels || buffer.duration>1)throw Error('Audio layout changed or frame too large.')
          const bytes=buffer.length*8
          if(bytes>MAX_PCM_BYTES)throw Error('Audio packet exceeds memory limit.')
          while(live()&&(timestamp>video.currentTime+LOOKAHEAD || nodes.size>=MAX_NODES || queuedPcm+buffer.length*8>MAX_PCM_BYTES))
            await new Promise(r=>setTimeout(r,15))
          if(!live())break
          const audioAt=anchor+timestamp/rate
          const when=Math.max(audioAt,ctx.currentTime+.012,lastOutputEnd)
          const offset=Math.max(0,(when-audioAt)*rate)
          if(offset>=buffer.duration)continue
          const stereo=ctx.createBuffer(2,buffer.length,buffer.sampleRate)
          const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i))
          const l=stereo.getChannelData(0), r=stereo.getChannelData(1)
          for(let i=0;i<buffer.length;i++){
            if(channels.length===6){
              // L,R,C,LFE,SL,SR. Intentionally omit LFE and preserve center.
              l[i]=.52*(channels[0][i]+.707*channels[2][i]+.707*channels[4][i])
              r[i]=.52*(channels[1][i]+.707*channels[2][i]+.707*channels[5][i])
            } else {l[i]=channels[0][i];r[i]=(channels[1]||channels[0])[i]}
          }
          const node=ctx.createBufferSource()
          node.buffer=stereo;node.playbackRate.value=rate;node.connect(out)
          node.start(when,offset)
          lastOutputEnd=when+(buffer.duration-offset)/rate
          nodes.set(node,bytes);queuedPcm+=bytes;maxPcm=Math.max(maxPcm,queuedPcm)
          node.onended=()=>{const n=nodes.get(node);if(n!==undefined)queuedPcm-=n;nodes.delete(node);node.disconnect()}
          scheduledAt=ctx.currentTime
          if(!mutedByUs){
            // Do not mute until a real decoded packet is scheduled for output.
            mutedByUs=true;video.muted=true
          }
          clearTimeout(readyTimer)
          message('Alternate movie audio active · '+track.name)
        }
        if(live()&&!video.ended && video.duration-video.currentTime>1)throw Error('Alternate audio ended early.')
      }catch(error){if(live())fail(error)}
    })()
    driftTimer=window.setInterval(()=>{
      if(!live())return
      if(ctx.state!=='running'){fail(Error('Tap alternate audio again to resume playback.'));return}
      if(scheduledAt && ctx.currentTime-scheduledAt>1.25 && video.duration-video.currentTime>1){fail(Error('Alternate audio stalled.'));return}
      if(scheduledAt&&Math.abs(video.currentTime-((ctx.currentTime-anchor)*rate))>.22)restart()
    },250)
  }
  apply.onclick=async()=>{
    if(!operation||!input||active||!tracks[Number(select.value)]?.supported)return
    const controller=operation
    try {
      ensureCurrent(controller)
      if(typeof AudioContext==='undefined')throw Error('Web Audio is unavailable in this browser.')
      const ctx=new AudioContext()
      context=ctx;gain=ctx.createGain();gain.connect(ctx.destination)
      // Explicit user action unlocks iOS/Android AudioContext.
      await ctx.resume()
      ensureCurrent(controller)
      initialMuted=video.muted;chosen=tracks[Number(select.value)]
      active=true;volume();message('Alternate audio ready. Play the movie.');update();restart()
    }catch(e){if(operation===controller)fail(e)}
  }
  restore.onclick=()=>reset('Original movie audio restored.')
  video.addEventListener('loadedmetadata',update)
  video.addEventListener('emptied',()=>reset())
  video.addEventListener('error',()=>reset())
  for(const event of ['playing','seeked','ratechange'])video.addEventListener(event,()=>{if(active)restart()})
  for(const event of ['pause','waiting','seeking','ended'])video.addEventListener(event,()=>{if(active){stopNodes();restoreNative()}})
  video.addEventListener('volumechange',volume)
  document.addEventListener('visibilitychange',()=>{
    if(!active)return
    if(document.hidden){reset('Original audio restored while the browser is hidden.');return}
  })
  window.addEventListener('pagehide',()=>reset())
  return {update,reset}
}
