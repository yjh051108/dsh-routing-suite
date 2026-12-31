import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { apply } from '../injector/src/index.ts'

function reload(t, entry) {
  const dir = mkdtempSync(join(tmpdir(), 'reload-fiber-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const tools = new Map()
  apply({
    logger: { info() {}, warn() {} },
    systemPrompt: { context() {} },
    loader: { entries: () => [entry], internal: { loadCache: new Map() } },
    effect: register => register(),
    get: () => undefined,
    setInterval() {},
    tools: { register: tool => tools.set(tool.name, tool) },
    webServer: { register() {} },
  }, { registryFile: join(dir, 'registry.json'), profileNodeModules: dir })
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  return tools.get('dev_reload_package').execute({ packageName: 'fixture' })
}

test('reloading an entry without a fiber reports a timeout instead of hanging', async t => {
  const result = reload(t, { options: { id: 'fixture', name: 'fixture' } })
  await setImmediate()
  t.mock.timers.tick(5000)
  assert.match(await Promise.race([result, setImmediate('still pending')]), /after: \[no-fiber（检查超时/)
})

test('reloading can still observe activation during the grace period', async t => {
  const entry = { options: { id: 'fixture', name: 'fixture' }, fiber: { state: 1 } }
  const result = reload(t, entry)
  await setImmediate()
  t.mock.timers.tick(3100)
  entry.fiber.state = 2
  t.mock.timers.tick(50)
  assert.match(await Promise.race([result, setImmediate('still pending')]), /after: \[active\]/)
})

test('a failed fiber is reported immediately', async t => {
  const entry = { options: { id: 'fixture', name: 'fixture' }, fiber: { state: 3 } }
  assert.match(await reload(t, entry), /after: \[failed（失败）\]/)
})
