import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {mkdirSync,readFileSync} from 'node:fs'
import {chromium} from 'playwright'
const dir='capture'
mkdirSync(dir,{recursive:true})
execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=960x540:rate=24','-f','lavfi','-i','sine=frequency=330:sample_rate=48000','-f','lavfi','-i','aevalsrc=0.12*sin(2*PI*440*t)|0.12*sin(2*PI*660*t)|0.18*sin(2*PI*880*t)|0|0|0:sample_rate=48000:channel_layout=5.1','-t','18','-map','0:v','-map','1:a','-map','2:a','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-metadata:s:a:0','language=eng','-metadata:s:a:1','language=hin','-movflags','+faststart',dir+'/generated-demo.mp4'])
const origin='http://127.0.0.1:3158'
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'3158',STUN_URL:''},stdio:'inherit'})
let browser
try{
 for(let i=0;i<100;i++){if((await fetch(origin+'/health').catch(()=>null))?.status===204)break;if(i===99)throw Error('server unavailable');await new Promise(r=>setTimeout(r,100))}
 browser=await chromium.launch({args:['--disable-features=WebRtcHideLocalIpsWithMdns','--autoplay-policy=no-user-gesture-required']})
 const h=await browser.newPage({viewport:{width:1280,height:800}}),g=await browser.newPage({viewport:{width:1280,height:800}})
 await h.goto(origin);await h.screenshot({path:dir+'/home.jpg',type:'jpeg',quality:85})
 await h.fill('#nickname','Demo host');await h.fill('#pin','demo-local-only')
 await h.click('#create');await h.setInputFiles('#file',dir+'/generated-demo.mp4')
 await h.waitForFunction(()=>document.querySelector('#movie').readyState>=2)
 await h.click('#share');const room=await h.locator('#inviteRoomId').inputValue();await h.click('#inviteClose')
 await g.goto(origin);await g.click('#joinToggle');await g.fill('#joinNickname','Demo guest');await g.fill('#joinLink',room);await g.fill('#joinPin','demo-local-only');await g.click('#joinEntry button[type=submit]')
 await g.waitForFunction(()=>document.querySelector('#movie').readyState>=2&&!document.querySelector('#movie').error)
 await g.waitForFunction(()=>!document.querySelector('#play').disabled)
 await g.click('#play');await g.waitForFunction(()=>!document.querySelector('#movie').paused)
 await h.waitForFunction(()=>!document.querySelector('#movie').paused)
 await g.screenshot({path:dir+'/watch-room.jpg',type:'jpeg',quality:85})
 let frame=0
 async function record(n){for(let i=0;i<n;i++){await g.screenshot({path:dir+'/frame-'+String(frame++).padStart(3,'0')+'.jpg',type:'jpeg',quality:75});await g.waitForTimeout(120)}}
 await record(10)
 await g.click('#play');await g.waitForFunction(()=>document.querySelector('#movie').paused)
 await record(6)
 await g.locator('#guestAudioPanel summary').click()
 await g.locator('#guestAudioPanel').scrollIntoViewIfNeeded()
 await record(6)
 await g.click('#guestAudioScan')
 await g.waitForFunction(()=>document.querySelector('#guestAudioTrack').options.length===2 || /Original audio restored/.test(document.querySelector('#guestAudioStatus').textContent))
 assert.equal(await g.locator('#guestAudioTrack option').count(),2,await g.locator('#guestAudioStatus').textContent())
 await g.selectOption('#guestAudioTrack','1')
 await record(6)
 await g.click('#guestAudioApply')
 await g.click('#play')
 await g.waitForFunction(()=>document.querySelector('#movie').muted&&/Alternate movie audio active/.test(document.querySelector('#guestAudioStatus').textContent))
 await g.locator('#guestAudioPanel').scrollIntoViewIfNeeded()
 await g.screenshot({path:dir+'/guest-audio.jpg',type:'jpeg',quality:85})
 await record(14)
 await g.click('#guestAudioRestore')
 await record(6)
 // Actual viewport screenshots in time order; silent, small, no credentials.
 execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-framerate','5','-i',dir+'/frame-%03d.jpg','-vf','scale=960:-2','-c:v','libx264','-crf','30','-pix_fmt','yuv420p','-an','-movflags','+faststart',dir+'/walkthrough.mp4'])
 for(const name of ['home.jpg','watch-room.jpg','guest-audio.jpg','walkthrough.mp4']){
  const bytes=readFileSync(dir+'/'+name),b=bytes.toString('base64')
  console.log('DEMO_FILE_START '+name+' '+bytes.length)
  for(let i=0;i<b.length;i+=12000)console.log('DEMO_CHUNK '+name+' '+i+' '+b.slice(i,i+12000))
  console.log('DEMO_FILE_END '+name)
 }
 await h.click('#leave')
}finally{await browser?.close();server.kill()}
