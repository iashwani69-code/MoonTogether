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
