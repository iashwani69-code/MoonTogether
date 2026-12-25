import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const source = fileURLToPath(new URL('../dist/', import.meta.url))
const target = fileURLToPath(new URL('./dist/', import.meta.url))
mkdirSync(target, { recursive: true })
cpSync(source, target, { recursive: true })
writeFileSync(new URL('./dist/_routes.json', import.meta.url), JSON.stringify({
  version: 1, include: ['/signal', '/health', '/cloud'], exclude: []
}, null, 2) + '\n')
