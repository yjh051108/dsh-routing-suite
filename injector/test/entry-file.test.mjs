import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pluginEntryFile } from '../src/entry-file.ts'

function pkg(files) {
  const dir = mkdtempSync(join(tmpdir(), 'super-injector-entry-'))
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
  return dir
}

test('lib/index.js stays the entry when it exists', () => {
  const dir = pkg({ 'lib/index.js': '', 'package.json': JSON.stringify({ main: './index.mjs' }), 'index.mjs': '' })
  try { assert.equal(pluginEntryFile(dir), join(dir, 'lib', 'index.js')) } finally { rmSync(dir, { recursive: true }) }
})

test('a root-level .mjs main is used when there is no lib/index.js', () => {
  for (const main of ['./index.mjs', 'index.mjs']) {
    const dir = pkg({ 'package.json': JSON.stringify({ main }), 'index.mjs': '' })
    try { assert.equal(pluginEntryFile(dir), join(dir, 'index.mjs')) } finally { rmSync(dir, { recursive: true }) }
  }
})

test('other mains fall back to lib/index.js', () => {
  for (const main of ['./dist/index.mjs', '../x.mjs', 'sub\\x.mjs', './index.cjs', 42]) {
    const dir = pkg({ 'package.json': JSON.stringify({ main }) })
    try { assert.equal(pluginEntryFile(dir), join(dir, 'lib', 'index.js')) } finally { rmSync(dir, { recursive: true }) }
  }
  const bare = pkg({})
  try { assert.equal(pluginEntryFile(bare), join(bare, 'lib', 'index.js')) } finally { rmSync(bare, { recursive: true }) }
})
