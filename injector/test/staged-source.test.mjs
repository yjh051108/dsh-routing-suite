import assert from 'node:assert/strict'
import test from 'node:test'
import { validateStagedSource } from '../src/staged-source.ts'
test('rejects common host-blocking calls and accepts asynchronous child processes', () => {
  for (const source of ['cp.spawnSync("node")', 'execSync("echo")', 'execFileSync("node")', 'Atomics.wait(a, 0, 0)', 'Atomics["wait"](a, 0, 0)']) assert.match(validateStagedSource(source), /ERROR:/)
  for (const source of ['await cp.spawn("node")', 'cp.execFile("node", [], callback)', 'Atomics.waitAsync(a, 0, 0)']) assert.equal(validateStagedSource(source), null)
})
