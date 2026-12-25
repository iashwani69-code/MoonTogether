import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
// npm ci has already integrity-verified these exact versions. No runtime CDN,
// external fetch, or unpinned worker; keep WASM code on its own CSP response.
const root = 'node_modules/@mediabunny/aac-encoder'
copyFileSync(root + '/dist/bundles/mediabunny-aac-encoder.worker.js','dist/compat-aac-worker.js')
mkdirSync('dist/compat-licenses', { recursive: true })
copyFileSync('node_modules/mediabunny/LICENSE','dist/compat-licenses/mediabunny.txt')
copyFileSync(root + '/LICENSE','dist/compat-licenses/aac-encoder.txt')
cpSync(root + '/licenses/ffmpeg','dist/compat-licenses/ffmpeg',{recursive:true})
