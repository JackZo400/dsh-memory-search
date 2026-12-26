import assert from 'node:assert/strict'
import test from 'node:test'
import { Index } from '../src/store.js'

test('混合维度关闭向量检索，保留关键词索引，重建后恢复', (t) => {
  const index = new Index(':memory:')
  t.after(() => index.close())
  const insert = (path, vector) => index.replaceFile(path, 1, 10, [
    { text: 'hello world', line: 1, vec: Float32Array.from(vector) },
  ])
  insert('a', [1, 0])
  insert('b', [1])
  assert.deepEqual(index.searchVector([1, 0], 5), [])
  assert.equal(index.searchFts('hello', 5).length, 2)
  insert('b', [0, 1])
  assert.deepEqual(index.searchVector([1, 0], 5).map((x) => x.score), [1, 0])
  assert.deepEqual(index.searchVector([NaN, 1], 5), [])
})
