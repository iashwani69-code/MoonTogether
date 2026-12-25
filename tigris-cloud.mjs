// Tigris S3 signing for private, time-limited browser-to-storage transfers.
// Secrets never leave the Worker; no movie bytes are proxied to viewers.
import {createHash,createHmac} from 'node:crypto'
const sha=value=>createHash('sha256').update(value).digest('hex')
const mac=(key,value)=>createHmac('sha256',key).update(value).digest()
const enc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
export function configured(env){return !!(env.TIGRIS_BUCKET&&env.TIGRIS_ACCESS_KEY&&env.TIGRIS_SECRET_KEY&&/^[a-z0-9][a-z0-9-]{2,62}$/.test(env.TIGRIS_BUCKET))}
export function tigrisSigner(env,method,key,{expires=90,headers={},query={},now=new Date(),payload='UNSIGNED-PAYLOAD'}={}){
  if(!configured(env))throw Error('Tigris not configured')
  const host=env.TIGRIS_BUCKET+'.t3.storage.dev', path='/'+key.split('/').map(enc).join('/')
  const stamp=now.toISOString().replace(/[:-]|\.\d{3}/g,''),day=stamp.slice(0,8),scope=`${day}/auto/s3/aws4_request`
  const signed={host,...headers}, names=Object.keys(signed).map(k=>k.toLowerCase()).sort(), canonicalHeaders=names.map(k=>`${k}:${String(signed[k]).trim().replace(/\s+/g,' ')}\n`).join(''),signedNames=names.join(';')
  const q={...(payload==='UNSIGNED-PAYLOAD'?{'x-amz-content-sha256':'UNSIGNED-PAYLOAD'}:{}),...query,'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':`${env.TIGRIS_ACCESS_KEY}/${scope}`,'X-Amz-Date':stamp,'X-Amz-Expires':String(expires),'X-Amz-SignedHeaders':signedNames}
  // AWS uses raw ASCII byte ordering, not locale-dependent sorting.
  const sorted=Object.entries(q).map(([k,v])=>[enc(k),enc(String(v))]).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${k}=${v}`).join('&')
  const canonical=[method,path,sorted,canonicalHeaders,signedNames,payload].join('\n')
  const signKey=mac(mac(mac(mac('AWS4'+env.TIGRIS_SECRET_KEY,day),'auto'),'s3'),'aws4_request')
  const sig=mac(signKey,`AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${sha(canonical)}`).toString('hex')
  return `https://${host}${path}?${sorted}&X-Amz-Signature=${sig}`
}
export const uploadLink=(env,key,length)=>tigrisSigner(env,'PUT',key,{expires:120,headers:{'content-length':String(length),'if-none-match':'*'}})
export const downloadLink=(env,key)=>tigrisSigner(env,'GET',key,{expires:60})
export async function tigrisHead(env,key){return fetch(tigrisSigner(env,'HEAD',key),{method:'HEAD'})}
export async function tigrisDelete(env,keys){
  const body=`<Delete>${keys.map(key=>`<Object><Key>${key}</Key></Object>`).join('')}<Quiet>true</Quiet></Delete>`
  const hashes={'content-md5':createHash('md5').update(body).digest('base64'),'content-type':'application/xml','x-amz-content-sha256':sha(body)}
  const res=await fetch(tigrisSigner(env,'POST','',{query:{delete:''},headers:hashes,payload:sha(body)}),{method:'POST',headers:hashes,body})
  if(!res.ok||/<Error>/.test(await res.text()))throw Error('Cloud cleanup denied')
}
