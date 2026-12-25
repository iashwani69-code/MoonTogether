import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {CHUNK,parseRange,fastStart,cloudControl} from '../cloud-media.mjs'
const sha=s=>createHash('sha256').update(s).digest('hex')
const random=()=>randomBytes(32).toString('hex')
function box(type,body=Buffer.alloc(0)){const h=Buffer.alloc(8);h.writeUInt32BE(body.length+8);h.write(type,4);return Buffer.concat([h,body])}
test('Cloud ranges, progressive MP4 and roles',()=>{
  assert.deepEqual(parseRange('bytes=-5',100),[95,99]);assert.equal(parseRange('bytes=100-',100),null)
  assert.equal(fastStart(Buffer.concat([box('ftyp'),box('moov'),box('mdat')])),true)
  assert.equal(fastStart(Buffer.concat([box('ftyp'),box('mdat'),box('moov')])),false)
  assert.equal(cloudControl({type:'state',time:1,revision:1},false),null)
  assert.equal(cloudControl({type:'action',op:'seek',time:5},false).op,'seek')
})
test('Private cloud upload, early ranges, cross-room rejection and cleanup in local Worker', {timeout:45000}, async t=>{
 const mf=new Miniflare(convertV4MiniflareOptions({name:'moon-cloud-test',host:'127.0.0.1',port:0,modules:[{type:'ESModule',path:'worker.mjs'},{type:'ESModule',path:'cloud-media.mjs'},{type:'ESModule',path:'tigris-cloud.mjs'}],compatibilityDate:'2026-12-25',compatibilityFlags:['nodejs_compat'],durableObjects:{ROOMS:{className:'Room',useSQLite:true}},r2Buckets:['CLOUD_MEDIA'],bindings:{CLOUD_UPLOAD_ENABLED:'true'}}))
 t.after(()=>mf.dispose());const origin=(await mf.ready).origin
 const sockets=[];t.after(()=>sockets.forEach(w=>w.terminate()))
 const secret=random(),guestKey=sha(secret),route=sha(guestKey)
 async function open(token,host,pin,resume,routeValue=route){
  const ws=new WebSocket(origin.replace(/^http/,'ws')+'/signal?room='+routeValue,{origin});sockets.push(ws)
  const received=[];ws.on('message',d=>received.push(JSON.parse(d)))
  await once(ws,'open');ws.send(JSON.stringify({type:'join',token,host,pin,resume}))
  async function read(type){for(let i=0;i<250;i++){const at=received.findIndex(m=>m.type===type);if(at>=0)return received.splice(at,1)[0];await delay(10)}assert.fail('Missing '+type+': '+JSON.stringify(received))}
  return {ws,read,send:m=>ws.send(JSON.stringify(m))}
 }
 const hostResume=random(),guestResume=random(),pin='test-only-93!'
 const host=await open(secret,true,pin,hostResume);assert.equal((await host.read('joined')).cloud,true)
 const guest=await open(guestKey,false,pin,guestResume);await guest.read('joined')
 const first=Buffer.alloc(CHUNK,7);Buffer.concat([box('ftyp'),box('moov'),box('mdat')]).copy(first)
 const last=Buffer.from('synthetic-private-last-part');const size=first.length+last.length
 const endpoint=(action,extras={})=>origin+'/cloud?'+new URLSearchParams({room:route,action,...extras})
 const request=(action,method='GET',body,resume=hostResume,extras={})=>fetch(endpoint(action,extras),{method,headers:{Origin:origin,Authorization:'Bearer '+resume,...(typeof body==='string'?{'Content-Type':'application/json'}:{})},body})
 assert.equal((await request('init','POST',JSON.stringify({size,type:'video/mp4',fingerprint:sha('fixture')}),guestResume)).status,403)
 assert.equal((await request('init','POST',JSON.stringify({size,type:'video/mp4',fingerprint:sha('fixture')}))).status,200)
 assert.equal((await request('chunk','PUT',first,hostResume,{index:'0'})).status,200)
 const hReady=await host.read('cloud-ready'),gReady=await guest.read('cloud-ready');assert.notEqual(hReady.access,gReady.access)
 const read=(access,range)=>fetch(endpoint('read',{access}),{headers:{Range:range}})
 assert.equal((await read(random(),'bytes=0-7')).status,403)
 const early=await read(gReady.access,'bytes=0-15');assert.equal(early.status,206);assert.deepEqual(Buffer.from(await early.arrayBuffer()),first.subarray(0,16))
 const pending=read(gReady.access,`bytes=${CHUNK-4}-${size-1}`).then(async r=>Buffer.from(await r.arrayBuffer()))
 await delay(150)
 assert.equal((await request('chunk','PUT',last,hostResume,{index:'1'})).status,200)
 assert.deepEqual(await pending,Buffer.concat([first.subarray(CHUNK-4),last]))
 assert.equal((await request('finish','POST')).status,200);await guest.read('cloud-complete')
 host.send({type:'cloud-control',payload:{type:'state',revision:1,time:6,playing:true,paused:false}})
 assert.equal((await guest.read('cloud-control')).payload.time,6)
 guest.send({type:'cloud-control',payload:{type:'action',op:'seek',time:3}})
 assert.equal((await host.read('cloud-control')).payload.op,'seek')
 const bucket=await mf.getR2Bucket('CLOUD_MEDIA');assert.equal((await bucket.list()).objects.length,2)
 host.send({type:'leave'});await once(host.ws,'close');assert.equal((await bucket.list()).objects.length,0)
 assert.equal((await read(gReady.access,'bytes=0-7')).status,403)
})

test('Tigris signature matches independent AWS Smithy reference for scoped URLs',async()=>{
  const {tigrisSigner}=await import('../tigris-cloud.mjs')
  const now=new Date('2026-12-25T01:02:03Z'),env={TIGRIS_BUCKET:'test-bucket-123',TIGRIS_ACCESS_KEY:'FAKEACCESS',TIGRIS_SECRET_KEY:'fake-secret-test-only'},key='moon-v1/fixture/0'
  const g=new URL(tigrisSigner(env,'GET',key,{expires:90,now}))
  const p=new URL(tigrisSigner(env,'PUT',key,{expires:90,now,headers:{'content-length':'16','if-none-match':'*'}}))
  assert.equal(g.searchParams.get('X-Amz-Signature'),'c8db8cba72fa8d7e6d7089833f809f3de9b979e7cf367a95f33dcb8515b552e7')
  assert.equal(p.searchParams.get('X-Amz-Signature'),'7b284c08b92036acc068b936a845e8a0a47eac7af7f1056374d6a53070032b55')
  assert.equal(p.searchParams.get('X-Amz-SignedHeaders'),'content-length;host;if-none-match');assert.equal(p.origin,'https://test-bucket-123.t3.storage.dev')
  assert.equal(p.href.includes(env.TIGRIS_SECRET_KEY),false)
})

test('Signed direct upload keeps quota and revokes access on room close until expiry', {timeout:45000}, async t=>{
 const code='fixture-cloud-access';const mf=new Miniflare(convertV4MiniflareOptions({name:'moon-cloud-direct-test',host:'127.0.0.1',port:0,modules:[{type:'ESModule',path:'worker.mjs'},{type:'ESModule',path:'cloud-media.mjs'},{type:'ESModule',path:'tigris-cloud.mjs'}],compatibilityDate:'2026-12-25',compatibilityFlags:['nodejs_compat'],durableObjects:{ROOMS:{className:'Room',useSQLite:true}},bindings:{CLOUD_UPLOAD_ENABLED:'true',TIGRIS_BUCKET:'test-bucket-123',TIGRIS_ACCESS_KEY:'FAKEACCESS',TIGRIS_SECRET_KEY:'fake-secret-test-only',CLOUD_HOST_CODE_HASH:sha(code)}}))
 t.after(()=>mf.dispose());const origin=(await mf.ready).origin
 const sockets=[];t.after(()=>sockets.forEach(w=>w.terminate()))
 async function host(){
  const secret=random(),route=sha(sha(secret)),resume=random()
  const ws=new WebSocket(origin.replace(/^http/,'ws')+'/signal?room='+route,{origin});sockets.push(ws)
  await once(ws,'open');const joined=once(ws,'message');ws.send(JSON.stringify({type:'join',token:secret,host:true,pin:'test-only-93!',resume}));assert.equal(JSON.parse((await joined)[0]).cloudRestricted,true)
  const request=(action,body,extras={})=>fetch(origin+'/cloud?'+new URLSearchParams({room:route,action,...extras}),{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+resume,'Content-Type':'application/json'},body:body&&JSON.stringify(body)})
  return {ws,request}
 }
 const h=await host(), manifest={size:3_000_000_000,type:'video/mp4',fingerprint:sha('direct-fixture'),accessCode:code}
 assert.equal((await h.request('init',manifest)).status,200)
 const url=await h.request('upload-url',null,{index:'0'});assert.equal(url.status,200)
 assert.equal(new URL((await url.json()).url).searchParams.get('X-Amz-Expires'),'120')
 // Exhaust the three pre-reserved attempts. A subsequent resume still works
 // but each additional attempt must pass the monthly write budget.
 for (let i=0;i<3;i++) assert.equal((await h.request('upload-url',null,{index:'0'})).status,200)
 const closed=once(h.ws,'close');h.ws.send(JSON.stringify({type:'leave'}));await closed
 assert.equal((await h.request('upload-url',null,{index:'0'})).status,403)
 const other=await host();assert.equal((await other.request('init',manifest)).status,429)
})
