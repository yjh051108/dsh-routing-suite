import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { detachCache, requirePlugin, restoreCache } from '../src/reload-cache.ts'

const helper = pathToFileURL(fileURLToPath(new URL('../src/reload-cache.ts', import.meta.url))).href

// 用 Node 真正的 ESM LoadCache（loader.internal.loadCache 的实际类型）验证备份与回滚。
const probe = `
const { LoadCache } = require('internal/modules/esm/module_map')
import(${JSON.stringify(helper)}).then(({ detachCache, restoreCache }) => {
  const cache = new LoadCache()
  const job = { module: 'old' }
  Map.prototype.set.call(cache, 'file:///p/lib/index.js', { javascript: job }) // 与 loader 写入后的形状一致
  let directSet = 'ok'
  try { cache.set('file:///p/lib/index.js', job) } catch (e) { directSet = e.code }
  const backup = detachCache(cache, ['file:///p/lib/index.js'])
  const purged = cache.has('file:///p/lib/index.js')
  restoreCache(cache, backup)
  console.log(JSON.stringify({ directSet, purged, restored: cache.get('file:///p/lib/index.js') === job }))
})
`

test('purge/restore round-trips a real Node LoadCache entry', () => {
  const result = spawnSync(process.execPath, ['--expose-internals', '-e', probe], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    // 旧代码的 loadCache.set(u, job) 在这里抛错，回滚根本落不了地
    directSet: 'ERR_INVALID_ARG_TYPE',
    purged: false,
    restored: true,
  })
})

test('restore removes urls that were absent before the purge', () => {
  const cache = new Map([['a', 1]])
  const backup = detachCache(cache, ['a', 'b'])
  cache.set('b', 2)
  restoreCache(cache, backup)
  assert.deepEqual([...cache], [['a', 1]])
})

test('requirePlugin rejects exports without apply before the old fiber is touched', () => {
  const plugin = { apply() {} }
  assert.equal(requirePlugin(plugin), plugin)
  const fn = () => {}
  assert.equal(requirePlugin(fn), fn)
  assert.throws(() => requirePlugin(undefined), /缺少 apply/)
  assert.throws(() => requirePlugin({ default: {} }), /缺少 apply/)
})
