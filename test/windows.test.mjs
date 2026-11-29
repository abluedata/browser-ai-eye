import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { spawnAgent } from '../host/process.mjs'

test('Windows npm shims preserve Unicode paths and literal shell characters', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'ai-eye-shim-'))
  assert.equal(dirname(scratch), tmpdir())
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const bin = join(scratch, '测试 & (profile) !name! %PATH%')
  await mkdir(bin)
  await writeFile(join(bin, 'argv.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)))')
  await writeFile(
    join(bin, 'fixture-agent.cmd'),
    '@echo off\r\n"' + process.execPath.replaceAll('%', '%%') + '" "%~dp0argv.mjs" %*\r\n'
  )
  const args = [join(bin, '会话 %CD%.jsonl'), bin + '\\', '', 'example & (a)']
  const env = { ...process.env }
  const pathKey = Object.keys(env).find((key) => /^path$/i.test(key))
  env[pathKey || 'PATH'] = bin + delimiter + (env[pathKey] || '')
  const child = spawnAgent('fixture-agent', args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = '', error = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
  child.stderr.setEncoding('utf8').on('data', (chunk) => (error += chunk))
  const [status] = await once(child, 'close')
  assert.equal(status, 0, error)
  assert.deepEqual(JSON.parse(output), args)
})
