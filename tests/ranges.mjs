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

test('Cloud data reads outlast a pending upload and carry the inclusive end', async () => {
  const requests = [], deadlines = []
  const client = {
    postMessage(_request, [port]) {
      port.onmessage = ({ data }) => {
        requests.push(data)
        const { offset, end } = data
        const stop = Math.min(offset < 8 ? 8 : 16, end + 1)
        const bytes = Uint8Array.from({ length: stop - offset }, (_, i) => i + offset)
        port.postMessage(bytes, [bytes.buffer])
      }
      port.postMessage({ size: 16, type: 'video/mp4', boundedReads: true })
    },
  }
  const stream = runInNewContext(readFileSync('public/sw.js', 'utf8') + ';stream', {
    self: { addEventListener() {}, clients: { get: async () => client } },
    MessageChannel, ReadableStream, Response, clearTimeout, Uint8Array,
    setTimeout(fn, ms) {
      deadlines.push(ms)
      return setTimeout(fn, ms)
    },
  })
  async function read(range) {
    const request = new Request('https://example.test/moon-stream/test', {
      headers: { Range: range },
    })
    const response = await stream({ clientId: 'cloud-guest', request }, 'b'.repeat(32))
    assert.equal(response.status, 206)
    return [...new Uint8Array(await response.arrayBuffer())]
  }
  assert.deepEqual(await read('bytes=0-1'), [0, 1])
  assert.deepEqual(await read('bytes=6-9'), [6, 7, 8, 9])
  assert.deepEqual(requests, [
    { offset: 0, end: 1 }, { offset: 6, end: 9 }, { offset: 8, end: 9 },
  ])
  assert.equal(deadlines[0], 45000)
  for (const i of [1, 3, 4]) assert.ok(deadlines[i] > 120000)
})
