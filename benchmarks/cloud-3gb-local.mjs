import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {WebSocket} from 'ws'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import assert from 'node:assert/strict'
import {rmSync} from 'node:fs'
import {CHUNK} from '../cloud-media.mjs'
const root=process.argv[2],size=3_000_000_000,sha=s=>createHash('sha256').update(s).digest('hex'),rand=()=>randomBytes(32).toString('hex')
const m=new Miniflare(convertV4MiniflareOptions({name:'moon-large-local-only',host:'127.0.0.1',port:0,modules:[{type:'ESModule',path:'worker.mjs'},{type:'ESModule',path:'cloud-media.mjs'},{type:'ESModule',path:'tigris-cloud.mjs'}],compatibilityDate:'2026-12-25',compatibilityFlags:['nodejs_compat'],durableObjects:{ROOMS:{className:'Room',useSQLite:true}},r2Buckets:['CLOUD_MEDIA'],r2Persist:root,bindings:{CLOUD_UPLOAD_ENABLED:'true'}}))
let sockets=[];try{
 const origin=(await m.ready).origin,secret=rand(),key=sha(secret),route=sha(key),pin='Large-test-only-3GB!',hr=rand(),gr=rand()
 async function open(token,host,resume){const ws=new WebSocket(origin.replace(/^http/,'ws')+'/signal?room='+route,{origin});sockets.push(ws);let messages=[];ws.on('message',d=>messages.push(JSON.parse(d)));await once(ws,'open');ws.send(JSON.stringify({type:'join',token,host,pin,resume}));const read=async type=>{for(let i=0;i<1000;i++){const x=messages.findIndex(v=>v.type===type);if(x>=0)return messages.splice(x,1)[0];await delay(10)}throw Error('missing '+type)};await read('joined');return {ws,read}}
 const h=await open(secret,true,hr),g=await open(key,false,gr)
 const uri=(action,extra={})=>origin+'/cloud?'+new URLSearchParams({room:route,action,...extra})
 const req=(action,method,body,extra={})=>fetch(uri(action,extra),{method,headers:{Origin:origin,Authorization:'Bearer '+hr,...(typeof body==='string'?{'Content-Type':'application/json'}:{})},body})
 assert.equal((await req('init','POST',JSON.stringify({size,type:'video/mp4',fingerprint:sha('synthetic 3GB')}))).status,200)
 let start=performance.now(),written=0;const expected=createHash('sha256')
 for(let i=0;written<size;i++){const n=Math.min(CHUNK,size-written),chunk=randomBytes(n);expected.update(chunk);const r=await req('chunk','PUT',chunk,{index:String(i)});if(!r.ok)throw Error('part '+i+' HTTP '+r.status);written+=n;if(i%48===0)console.log('uploaded',written)}
 const uploadMs=performance.now()-start
 assert.equal((await req('finish','POST')).status,200);const a=await g.read('cloud-ready');start=performance.now()
 const res=await fetch(uri('read',{access:a.access}),{headers:{Range:`bytes=0-${size-1}`}});assert.equal(res.status,206);let read=0;const actual=createHash('sha256');for await(const chunk of res.body){actual.update(chunk);read+=chunk.length}assert.equal(read,size);assert.equal(actual.digest('hex'),expected.digest('hex'));const downloadMs=performance.now()-start
 h.ws.send(JSON.stringify({type:'leave'}));await once(h.ws,'close');const bucket=await m.getR2Bucket('CLOUD_MEDIA');assert.equal((await bucket.list()).objects.length,0)
 console.log(JSON.stringify({verifiedBytes:read,sha256Match:true,uploadMs,downloadMs,cleanup:true,localOnly:true}))
}finally{sockets.forEach(ws=>ws.terminate());await m.dispose();rmSync(root,{recursive:true,force:true})}
