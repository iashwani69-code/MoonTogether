import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
// npm ci has already integrity-verified these exact versions. No runtime CDN,
// external fetch, or unpinned worker; keep WASM code on its own CSP response.
const root = 'node_modules/@mediabunny/aac-encoder'
copyFileSync(root + '/dist/bundles/mediabunny-aac-encoder.worker.js','dist/compat-aac-worker.js')
mkdirSync('dist/compat-licenses', { recursive: true })
copyFileSync('node_modules/mediabunny/LICENSE','dist/compat-licenses/mediabunny.txt')
copyFileSync(root + '/LICENSE','dist/compat-licenses/aac-encoder.txt')
cpSync(root + '/licenses/ffmpeg','dist/compat-licenses/ffmpeg',{recursive:true})

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const expectedWorker = 'd4e60010ff12b0ebc1c06e6866b1183542b36498396e6a1a1f94d992b5c0d968'
const hash = (bytes, algorithm, encoding) => createHash(algorithm).update(bytes).digest(encoding)
if (hash(readFileSync('dist/compat-aac-worker.js'), 'sha256', 'hex') !== expectedWorker) throw new Error('AAC worker does not match upstream v1.66.8 release')
// Corresponding sources are served on the SAME site as the binary.
// Fetch during build only, bound allocation and verify immutable archive hashes.
// These sources are not loaded by the app or included in movie uploads.
mkdirSync('dist/compat-sources', { recursive: true })
const archives = [
  ['ffmpeg-60a2818.tar.gz','https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/60a2818f76dcd1fee3155b1791304af104a0fc1b','sha256','hex','50cac4cd224ec15e613b2180e654466a2ee25f86dde77c88228b80cda69f7351'],
  ['mediabunny-1.66.8.tgz','https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz','sha512','base64','/1FZuI/nWLOxvDSNTyTh5dYaVenQvAzfBm3c+jkVCiaPeuR1rSoEKS5plM8l8cJxp2TLD3BhNNtYVp4lHkh4Og=='],
  ['aac-encoder-1.66.8.tgz','https://registry.npmjs.org/@mediabunny/aac-encoder/-/aac-encoder-1.66.8.tgz','sha512','base64','5hmiSA0KRHbQh8K+xvVBIjzfLQUckiNPpv8Kw9DQ7tbj0xZlTHsx9VMblF11afxnHjcsYdIHQRh+MV5djPbFCA==']
]
for (const [name, url, algorithm, encoding, expected] of archives) {
  const bytes = execFileSync('curl', ['--fail','--silent','--show-error','--location','--max-time','90','--max-filesize','25000000',url], {maxBuffer:25_000_000})
  if (hash(bytes, algorithm, encoding) !== expected) throw new Error('Source archive hash mismatch: '+name)
  writeFileSync('dist/compat-sources/'+name, bytes)
  console.log('Verified matching source archive:', name, bytes.length, 'bytes')
}
