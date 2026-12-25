import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

test('Both browsers watch the uploaded file when direct WebRTC is unavailable', {timeout:120000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'moon-cloud-watch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'synthetic.mp4'),config=join(dir,'wrangler.jsonc'),origin='http://127.0.0.1:3748'
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=30','-t','12','-c:v','libx264','-preset','ultrafast','-movflags','faststart','-an',file])
  const cfg=JSON.parse(readFileSync('wrangler.jsonc','utf8'))
  cfg.main=resolve(cfg.main);cfg.assets.directory=resolve(cfg.assets.directory);cfg.r2_buckets=[{binding:'CLOUD_MEDIA',bucket_name:'moon-test-only'}];cfg.vars={CLOUD_UPLOAD_ENABLED:'true'};delete cfg.previews;delete cfg.$schema
  writeFileSync(config,JSON.stringify(cfg))
  const server=spawn(process.execPath,['node_modules/wrangler/bin/wrangler.js','dev','--local','--ip','127.0.0.1','--port','3748','--persist-to',join(dir,'store'),'--config',config],{env:{...process.env,CLOUDFLARE_SEND_METRICS:'false',WRANGLER_LOG:'error'},stdio:'inherit'})
  t.after(()=>server.kill())
  let up=false;for(let i=0;i<250;i++){if(server.exitCode!==null)assert.fail('Worker exited');if((await fetch(origin+'/health').catch(()=>null))?.status===204){up=true;break}await delay(100)}assert.equal(up,true)
  const browser=await chromium.launch({executablePath:process.env.CHROME});t.after(()=>browser.close())
  const h=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),g=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  for(const p of [h,g]){await p.addInitScript(()=>{window.RTCPeerConnection=class{constructor(){throw Error('test: direct WebRTC unavailable')}}});p.setDefaultTimeout(20000)}
  await h.goto(origin);await h.fill('#nickname','Android test');await h.fill('#pin','Cloud-test-794!');await h.click('#create');await h.setInputFiles('#file',file)
  await h.waitForFunction(()=>!document.querySelector('#cloudUpload').hidden)
  await h.click('#cloudUpload');await h.waitForFunction(()=>document.querySelector('#movie').src.includes('/cloud?')&&document.querySelector('#movie').readyState>=2)
  await h.click('#share');const room=await h.locator('#inviteRoomId').inputValue();await h.click('#inviteClose')
  await g.goto(origin);await g.click('#joinToggle');await g.fill('#joinNickname','Safari-style mobile test');await g.fill('#joinLink',room);await g.fill('#joinPin','Cloud-test-794!');await g.click('#joinEntry button[type=submit]')
  await g.waitForFunction(()=>document.querySelector('#movie').src.includes('/cloud?')&&document.querySelector('#movie').readyState>=2)
  await h.waitForFunction(()=>!document.querySelector('#play').disabled);await g.waitForFunction(()=>!document.querySelector('#play').disabled)
  await h.click('#play');await h.waitForFunction(()=>document.querySelector('#movie').currentTime>1);await g.waitForFunction(()=>document.querySelector('#movie').currentTime>1)
  const times=await Promise.all([h,g].map(p=>p.locator('#movie').evaluate(v=>v.currentTime)));assert.ok(Math.abs(times[0]-times[1])<1.5)
  await g.click('#play');await h.waitForFunction(()=>document.querySelector('#movie').paused);await g.waitForFunction(()=>document.querySelector('#movie').paused)
  // Reload is a temporary disconnect, not an explicit Leave.
  await h.reload();await h.locator('#resumeRoom').waitFor({state:'visible'})
  await h.click('#resumeRoom')
  await h.waitForFunction(()=>document.querySelector('#movie').src.includes('/cloud?')&&document.querySelector('#movie').readyState>=2)
  await h.click('#share');assert.equal(await h.locator('#inviteRoomId').inputValue(),room);await h.click('#inviteClose')
  await g.reload();await g.locator('#resumeRoom').waitFor({state:'visible'});await g.click('#resumeRoom')
  await g.waitForFunction(()=>document.querySelector('#movie').src.includes('/cloud?')&&document.querySelector('#movie').readyState>=2)
  await h.click('#play');await h.waitForFunction(()=>!document.querySelector('#movie').paused);await g.waitForFunction(()=>!document.querySelector('#movie').paused)
  await h.click('#leave');await h.locator('#entry').waitFor({state:'visible'})
  assert.equal(await h.locator('#resumeRoom').isVisible(),false)
})
