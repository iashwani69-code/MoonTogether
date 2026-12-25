// Local Worker runtime only. No credentials, remote platform, paid service or real relay.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
const mf = new Miniflare(convertV4MiniflareOptions({
  name: config.name, host: '127.0.0.1', port: Number(process.env.PORT || 3721),
  modules: [{type:'ESModule',path:config.main},{type:'ESModule',path:'cloud-media.mjs'},{type:'ESModule',path:'tigris-cloud.mjs'}],
  compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
  durableObjects: Object.fromEntries(config.durable_objects.bindings.map(
    ({ name, class_name }) => [name, { className: class_name, useSQLite: true }]
  )),
}))
const close = async () => { await mf.dispose(); process.exit(0) }
process.once('SIGTERM', close)
process.once('SIGINT', close)
await mf.ready
