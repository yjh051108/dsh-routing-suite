import assert from 'node:assert/strict'
import test from 'node:test'
import { raceBackstop, stageCallBackstopMs } from '../src/stage-call-timeout.ts'

test('backstop is off by default and honours a caller timeout plus grace', () => {
  assert.equal(stageCallBackstopMs(0, { timeoutMs: 5000 }), 0)
  assert.equal(stageCallBackstopMs(1_200_000, undefined), 1_200_000)
  assert.equal(stageCallBackstopMs(1_200_000, { timeoutMs: 600_000 }), 1_200_000)
  assert.equal(stageCallBackstopMs(1_200_000, { timeoutMs: 3_600_000 }), 3_720_000)
  assert.equal(stageCallBackstopMs(1_200_000, { timeoutMs: 'x' }), 1_200_000)
})

test('a staged call that never settles is abandoned after the backstop', async () => {
  const never = new Promise(() => {})
  await assert.rejects(raceBackstop(never, 20, () => new Error('timed out')), /timed out/)
})

test('results and errors pass through, and zero waits indefinitely', async () => {
  assert.equal(await raceBackstop(Promise.resolve('ok'), 1000, () => new Error('x')), 'ok')
  await assert.rejects(raceBackstop(Promise.reject(new Error('boom')), 1000, () => new Error('x')), /boom/)
  assert.equal(await raceBackstop(new Promise(r => setTimeout(() => r('late'), 30)), 0, () => new Error('x')), 'late')
})
