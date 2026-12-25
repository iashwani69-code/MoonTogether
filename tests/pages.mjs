import test from 'node:test'
import assert from 'node:assert/strict'
import { onRequest as signal } from '../pages/functions/signal.js'
import { onRequest as cloud } from '../pages/functions/cloud.js'
import { onRequest as health } from '../pages/functions/health.js'
import { readFileSync } from 'node:fs'
const origin='https://moontogether.pages.dev'
const route='a'.repeat(64)
const make=(base=origin,expectedOrigin=origin,key=route)=>new Request(base+'/signal?room='+key,{headers:{Upgrade:'websocket',Origin:expectedOrigin}})
const calls=[]
const ROOMS={idFromName(key){calls.push(key);return key},get(id){return {fetch(req){calls.push(req.url);return new Response(null,{status:204})}}}}
const env={ROOMS,PAGES_ORIGIN:origin}
test('Pages gateway only forwards valid same-origin production room requests',async()=>{
  assert.equal((await signal({request:make(),env})).status,204)
  assert.equal(calls[0],route)
  assert.equal((await signal({request:make('https://preview.moontogether.pages.dev'),env})).status,403)
  assert.equal((await signal({request:make(origin,'https://wrong.example'),env})).status,403)
  assert.equal((await signal({request:make(origin,origin,'bad'),env})).status,403)
  assert.equal((await signal({request:make(),env:{PAGES_ORIGIN:origin}})).status,503)
  assert.equal(calls.length,2)
  assert.equal(health({request:new Request(origin+'/health'),env}).status,204)
  assert.equal(health({request:new Request('https://preview.moontogether.pages.dev/health'),env}).status,503)
})
test('Pages config isolates previews, keeps requested attribution and limits dynamic routes',()=>{
  const cfg=JSON.parse(readFileSync(new URL('../pages/wrangler.jsonc',import.meta.url)))
  assert.equal(cfg.pages_build_output_dir,'./dist')
  assert.deepEqual(cfg.durable_objects.bindings,[{name:'ROOMS',class_name:'Room',script_name:'moontogether'}])
  assert.equal(cfg.env.preview.durable_objects.bindings.length,0)
  assert.match(readFileSync(new URL('../index.html',import.meta.url),'utf8'), /<footer class="site-credit">Crafted by Akshay Nagar<\/footer>/)
})

test('Cloud gateway rejects previews and invalid routes',async()=>{
  const req=(base,key)=>new Request(base+'/cloud?room='+key)
  assert.equal((await cloud({request:req(origin,route),env})).status,204)
  assert.equal((await cloud({request:req('https://preview.moontogether.pages.dev',route),env})).status,403)
  assert.equal((await cloud({request:req(origin,'bad'),env})).status,403)
  assert.equal((await cloud({request:req(origin,route),env:{PAGES_ORIGIN:origin}})).status,403)
})
