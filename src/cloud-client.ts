// Direct-to-Tigris range player. The existing same-origin service worker asks
// this page for bytes; the page reads short-lived, quota-accounted S3 URLs.
const CHUNK = 8 * 1024 * 1024
export async function attachCloudSource(video: HTMLVideoElement, endpoint: string, size: number, type: string) {
  if(!navigator.serviceWorker)throw Error('This browser cannot do private cloud playback.')
  await navigator.serviceWorker.register('./sw.js');await navigator.serviceWorker.ready
  for(let i=0;i<100&&!navigator.serviceWorker.controller;i++)await new Promise(r=>setTimeout(r,50))
  if(!navigator.serviceWorker.controller)throw Error('Reload to enable private cloud playback.')
  const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
  const source=new URL('./moon-stream/'+id,location.href).href
  const abort=new AbortController(),cache=new Map<number,ArrayBuffer>(),pending=new Map<number,Promise<ArrayBuffer>>()
  async function part(index:number){
    const old=cache.get(index);if(old)return old
    let q=pending.get(index)
    if(!q){q=(async()=>{
      const until=Date.now()+120000
      while(Date.now()<until){
        const url=new URL(endpoint);url.searchParams.set('action','part');url.searchParams.set('index',String(index))
        const info=await fetch(url,{signal:abort.signal,cache:'no-store'})
        if(info.status===425){await new Promise(r=>setTimeout(r,1500));continue}
        if(!info.ok)throw Error('Private cloud part unavailable')
        const {url:download,length}=await info.json()
        if(new URL(download).origin!=='https://moontogether-private-5274.t3.storage.dev')throw Error('Untrusted cloud source')
        const res=await fetch(download,{signal:abort.signal,cache:'no-store',referrerPolicy:'no-referrer'})
        if(!res.ok)throw Error('Cloud download interrupted')
        const bytes=await res.arrayBuffer();if(bytes.byteLength!==length)throw Error('Cloud data length mismatch')
        if(cache.size>=3)cache.delete(cache.keys().next().value!)
        cache.set(index,bytes);return bytes
      }
      throw Error('Waiting for the uploader to finish the next part')
    })();pending.set(index,q);q.finally(()=>pending.delete(index)).catch(()=>{})}
    return q
  }
  function serve(e:MessageEvent){
    if(e.data?.stream!==id||!e.ports[0])return
    const port=e.ports[0];port.postMessage({size,type})
    port.onmessage=async ({data:offset})=>{
      try{if(!Number.isSafeInteger(offset)||offset<0||offset>=size||abort.signal.aborted)throw Error('Invalid range')
        const data=await part(Math.floor(offset/CHUNK));const slice=data.slice(offset%CHUNK);port.postMessage(new Uint8Array(slice),[slice])
      }catch{port.postMessage(null);port.close()}
    }
  }
  navigator.serviceWorker.addEventListener('message',serve);video.src=source;video.load()
  return ()=>{abort.abort();cache.clear();navigator.serviceWorker.removeEventListener('message',serve)}
}
