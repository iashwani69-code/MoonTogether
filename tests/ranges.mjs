import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
const range = runInNewContext(readFileSync('public/sw.js', 'utf8') + ';range', {
  self: { addEventListener() {} },
})
for (const size of [500e6, 1e9, 3e9, 5e9, 10e9, 10 * 1024 ** 3])
  test('range boundaries ' + size, () => {
    assert.deepEqual([...range('bytes=-4096', size)], [size - 4096, size - 1])
    assert.deepEqual(
      [...range('bytes=' + (size - 4) + '-', size)],
      [size - 4, size - 1],
    )
    assert.deepEqual([...range('bytes=0-1', size)], [0, 1])
    assert.equal(range('bytes=' + size + '-', size), null)
    assert.equal(range('bytes=5-2', size), null)
  })

test('Cloud range stream accepts transferred ArrayBuffer and typed-array chunks', async () => {
  for (const raw of [true, false]) {
    const original = Uint8Array.from([11, 22, 33, 44, 55])
    const client = {
      postMessage(_request, [port]) {
        port.onmessage = ({data:offset}) => {
          const bytes = original.slice(offset)
          port.postMessage(raw ? bytes.buffer : bytes, [bytes.buffer])
        }
        port.postMessage({size:original.length,type:'video/mp4'})
      },
    }
    const stream = runInNewContext(readFileSync('public/sw.js','utf8')+';stream', {
      self:{addEventListener(){},clients:{get:async()=>client}},
      MessageChannel,ReadableStream,Response,setTimeout,clearTimeout,Uint8Array,
    })
    const response = await stream({clientId:'cloud-host',request:new Request('https://example.test/moon-stream/test',{headers:{Range:'bytes=1-3'}})},'a'.repeat(32))
    assert.equal(response.status,206)
    assert.equal(response.headers.get('Content-Range'),'bytes 1-3/5')
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[22,33,44])
  }
})
