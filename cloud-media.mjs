// Optional private cloud movie storage. No storage service is enabled by default.
// The caller authenticates every operation against the current two-person room.
export const CHUNK = 8 * 1024 * 1024
export const MAX_CLOUD_BYTES = 4 * 1024 ** 3
export const TYPE = new Set(['video/mp4','video/webm','video/quicktime','video/x-matroska'])
const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}
export const fail = (status) => new Response(null,{status,headers})
export function json(value,status=200) { return new Response(JSON.stringify(value),{status,headers:{...headers,'Content-Type':'application/json'}}) }
export function parseRange(value,size) {
  if (!value) return [0,size-1]
  const m=/^bytes=(\d*)-(\d*)$/i.exec(value.trim())
  if (!m || (!m[1]&&!m[2])) return null
  const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
  const end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
  return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<=end&&start<size?[start,end]:null
}
export function validManifest(size,type) { return Number.isSafeInteger(size)&&size>0&&size<=MAX_CLOUD_BYTES&&TYPE.has(type) }
export const partKey=(id,index)=>`moon-v1/${id}/${index}`
export function partSize(manifest,index) { return Number.isSafeInteger(index)&&index>=0&&index<Math.ceil(manifest.size/CHUNK)?Math.min(CHUNK,manifest.size-index*CHUNK):0 }
// Read exactly one bounded part, regardless of client Content-Length claims.
export async function readPart(request,expected) {
  if (!request.body || !expected || Number(request.headers.get('Content-Length'))!==expected) return null
  const reader=request.body.getReader(), out=new Uint8Array(expected)
  let pos=0
  try { while(true){const {done,value}=await reader.read();if(done)break;if(pos+value.byteLength>expected){await reader.cancel();return null}out.set(value,pos);pos+=value.byteLength} } catch{return null}
  return pos===expected?out:null
}
// Range responses are streamed one part at a time; no whole movie in RAM.
export function movieResponse(request,manifest,store,waitForPart=async()=>{}) {
  if (!manifest.complete&&!manifest.playable) return fail(409)
  const range=request.headers.get('Range'), bounds=parseRange(range,manifest.size)
  if (!bounds) return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${manifest.size}`}})
  const [start,end]=bounds; let cursor=start
  const h={...headers,'Content-Type':manifest.type,'Content-Length':String(end-start+1),'Accept-Ranges':'bytes'}
  if(range)h['Content-Range']=`bytes ${start}-${end}/${manifest.size}`
  const body=request.method==='HEAD'?null:new ReadableStream({async pull(controller){
    const index=Math.floor(cursor/CHUNK),offset=cursor%CHUNK, length=Math.min(end-cursor+1,partSize(manifest,index)-offset)
    try {await waitForPart(index,request.signal);const obj=await store.get(partKey(manifest.id,index),{range:{offset,length}});if(!obj)throw Error('missing cloud part');const data=new Uint8Array(await obj.arrayBuffer());if(data.byteLength!==length)throw Error('bad cloud part');controller.enqueue(data);cursor+=length;if(cursor>end)controller.close()}catch(e){controller.error(e)}
  }})
  return new Response(body,{status:range?206:200,headers:h})
}
export function cloudControl(message,host) {
  if(!message||typeof message!=='object')return null
  const finiteTime=n=>Number.isFinite(n)&&n>=0&&n<=24*3600
  switch(message.type){
    case 'hello': return typeof message.name==='string'?{type:'hello',name:message.name.slice(0,32),reply:message.reply===true}:null
    case 'ping':case 'pong':return Number.isFinite(message.sent)?{type:message.type,sent:message.sent,at:Date.now()}:null
    case 'buffer':return !host&&typeof message.ready==='boolean'?{type:'buffer',ready:message.ready}:null
    case 'action':return !host&&['play','pause','seek'].includes(message.op)&&finiteTime(message.time)?{type:'action',op:message.op,time:message.time}:null
    case 'state':return host&&finiteTime(message.time)&&Number.isSafeInteger(message.revision)&&message.revision>=0?{type:'state',time:message.time,revision:message.revision,at:Date.now(),playing:message.playing===true,paused:message.paused===true,solo:message.solo===true}:null
    default:return null
  }
}

// Only MP4 files with their complete moov box before mdat are eligible for early playback.
export function fastStart(data) {
  const v=new DataView(data.buffer,data.byteOffset,data.byteLength)
  let n=0, moov=false
  while(n+8<=data.byteLength){
    let size=v.getUint32(n), header=8
    const type=String.fromCharCode(...data.subarray(n+4,n+8))
    if(type==='mdat')return moov
    if(size===1){if(n+16>data.byteLength)return false;size=Number(v.getBigUint64(n+8));header=16}
    if(!Number.isSafeInteger(size)||size<header||n+size>data.byteLength)return false
    if(type==='moov')moov=true
    n+=size
  }
  return false
}
