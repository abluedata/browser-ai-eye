// Opt-in integration test. No personal Pi config or real model endpoint is used.
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { spawn, execFileSync } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const scratch = await mkdtemp(join(tmpdir(), 'ai-eye-test-'))
const example =
  'SELECT supplier_code FROM supplier WHERE id_del = 0 /* fixture-482 */'
const requests = []
const model = http.createServer(async (req, res) => {
  let input = ''
  for await (const chunk of req) input += chunk
  const data = JSON.parse(input)
  requests.push(data)
  const question = JSON.stringify(data.messages.at(-1))
  const tool = data.tools?.find((x) => x.function.name.includes('lookup'))
  const lookup = question.includes('inspect screenshot') && tool
  const answer = question.includes('fixture-482')
    ? 'supplier.sql:1 · fixture-482'
    : question.includes('follow-up')
      ? 'follow-up in same session'
      : 'terminal-marker-217'
  const delta = lookup
    ? {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'tool-lookup',
            type: 'function',
            function: { name: tool.function.name, arguments: '{}' }
          }
        ]
      }
    : { role: 'assistant', content: answer }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const [d, reason] of [
    [delta, null],
    [{}, lookup ? 'tool_calls' : 'stop']
  ]) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'test',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'local-vision',
          choices: [{ index: 0, delta: d, finish_reason: reason }]
        }) +
        '\n\n'
    )
  }
  res.end('data: [DONE]\n\n')
})
let child,
  lastError = ''
const events = []
async function until(check, label) {
  for (let i = 0; i < 300; i++) {
    const value = await check()
    if (value) return value
    if (child?.exitCode != null) break
    await delay(60)
  }
  throw new Error(
    label +
      ' timed out. ' +
      lastError +
      ' ' +
      JSON.stringify(events.slice(-4)).slice(0, 1200)
  )
}
try {
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const agentDir = join(scratch, 'agent'),
    project = join(scratch, 'demo')
  await Promise.all([mkdir(agentDir), mkdir(project)])
  await writeFile(join(project, 'supplier.sql'), example)
  await writeFile(
    join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1',
          api: 'openai-completions',
          apiKey: 'fixture',
          models: [
            {
              id: 'local-vision',
              input: ['text', 'image'],
              contextWindow: 64000,
              maxTokens: 1024
            },
            {
              id: 'local-text',
              input: ['text'],
              contextWindow: 64000,
              maxTokens: 1024
            }
          ]
        }
      }
    })
  )
  await writeFile(
    join(agentDir, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        sample: {
          command: process.execPath,
          args: [
            fileURLToPath(new URL('./fixtures/code-mcp.mjs', import.meta.url))
          ],
          exposure: 'direct'
        }
      }
    })
  )
  const env = {
    PATH: process.env.PATH,
    HOME: scratch,
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: '1'
  }
  // Upgrade the installed package on disk while its old bridge is live.
  const pkg = join(scratch, 'ai-eye')
  await cp(new URL('../pi/', import.meta.url), join(pkg, 'pi'), {
    recursive: true
  })
  await cp(
    new URL('../package.json', import.meta.url),
    join(pkg, 'package.json')
  )
  const bridgeFile = join(pkg, 'pi', 'bridge.ts')
  const currentBridge = await readFile(bridgeFile)
  await writeFile(
    bridgeFile,
    `export async function startBridge() {
    return { port: 1, token: 'legacy-test-bridge', close() {} }
  }`
  )
  const reloadHelper = join(scratch, 'reload.ts')
  await writeFile(
    reloadHelper,
    `export default function (pi) {
    pi.registerCommand('fixture-reload', { handler: async (_, ctx) => { await ctx.reload() } })
  }`
  )
  execFileSync('pi', ['install', pkg], { cwd: project, env, stdio: 'pipe' })
  child = spawn(
    'pi',
    [
      '-e',
      reloadHelper,
      '--mode',
      'rpc',
      '--offline',
      '--no-session',
      '--no-skills',
      '--no-context-files',
      '--model',
      'fixture/local-vision'
    ],
    {
      cwd: project,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    }
  )
  child.on('error', (e) => {
    lastError = e.message
  })
  child.stderr.on('data', (b) => {
    lastError = (lastError + b).slice(-700)
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      events.push(JSON.parse(line))
    } catch {}
  })
  const prompt = (id, message) =>
    child.stdin.write(JSON.stringify({ id, type: 'prompt', message }) + '\n')
  prompt('seed', 'seed the session')
  await until(() => events.some((e) => e.type === 'agent_settled'), 'seed')
  prompt('legacy', '/ai-eye')
  await until(
    () => events.some((e) => e.message?.includes?.('1.legacy-test-bridge')),
    'legacy bridge'
  )
  await writeFile(bridgeFile, currentBridge)
  prompt('reload', '/fixture-reload')
  await until(
    () =>
      events.some(
        (e) => e.type === 'response' && e.id === 'reload' && e.success
      ),
    'reload installed package'
  )
  prompt('start', '/ai-eye')
  const pairing = await until(
    () =>
      events
        .map((e) => e.message)
        .filter((s) => typeof s === 'string')
        .join(' ')
        .match(/(\d{1,5})\.([A-Za-z0-9_-]{32})/),
    'pair'
  )
  const api = async (path, body) => {
    const resp = await fetch('http://127.0.0.1:' + pairing[1] + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + pairing[2],
        'Content-Type': 'application/json'
      },
      body: body && JSON.stringify(body)
    })
    const result = await resp.json()
    assert.ok(resp.ok, JSON.stringify(result))
    return result
  }
  const ocrText = '供应商编号 TEST-482'
  await api('/question', {
    id: crypto.randomUUID(),
    question: 'inspect screenshot',
    ocrText
  })
  await until(
    async () => (await api('/state')).turns.at(-1)?.status === 'done',
    'image + MCP'
  )
  assert.match((await api('/state')).turns.at(-1).answer, /fixture-482/)
  const firstRequest = requests.find((r) =>
    r.messages.some(
      (m) => m.role === 'user' && JSON.stringify(m).includes(ocrText)
    )
  )
  assert.equal(firstRequest.model, 'local-vision')
  assert.doesNotMatch(JSON.stringify(requests), /image_url|data:image\//)
  assert.match(JSON.stringify(firstRequest.messages), /terminal-marker-217/)
  assert.ok(
    !JSON.stringify(requests).includes(pairing[2]),
    'pairing secret stays in the local transport'
  )
  assert.ok(
    requests.some((r) =>
      r.messages.some(
        (m) => m.role === 'tool' && JSON.stringify(m).includes('fixture-482')
      )
    )
  )
  await api('/question', { id: crypto.randomUUID(), question: 'follow-up' })
  await until(
    async () => (await api('/state')).turns.at(-1)?.status === 'done',
    'follow-up'
  )
  assert.match(JSON.stringify(requests.at(-1).messages), /inspect screenshot/)
  assert.match(
    (await api('/state')).turns.at(-1).answer,
    /follow-up in same session/
  )
  {
    child.stdin.write(
      JSON.stringify({
        id: 'switch',
        type: 'set_model',
        provider: 'fixture',
        modelId: 'local-text'
      }) + '\n'
    )
    await until(
      async () => (await api('/state')).model === 'local-text',
      'model switch'
    )
    await api('/question', {
      id: crypto.randomUUID(),
      question: 'read table',
      ocrText
    })
    await until(
      async () => (await api('/state')).turns.at(-1)?.status === 'done',
      'OCR'
    )
    const ocrRequest = requests.at(-1)
    assert.equal(ocrRequest.model, 'local-text')
    const userMessage = ocrRequest.messages.at(-1)
    assert.equal(userMessage.role, 'user')
    const content = JSON.stringify(userMessage.content)
    assert.match(content, /供应商编号/)
    assert.match(content, /TEST-482/)
    assert.doesNotMatch(content, /image_url|data:image/)
    console.log(
      'PASS: model switch in the same Pi session · OCR text · text-only model'
    )
  }
  prompt('stop', '/ai-eye stop')
  await until(
    () =>
      events.some(
        (e) =>
          e.type === 'extension_ui_request' && e.message === 'AI Eye 已断开'
      ),
    'stop'
  )
  await assert.rejects(() => api('/state'))
  console.log(
    'PASS: installed Pi · existing terminal history · OCR text for vision model · native stdio MCP · follow-up · disconnect'
  )
} finally {
  if (child && child.exitCode == null && child.pid) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 2500)
    await exited
    clearTimeout(force)
  }
  model.closeAllConnections()
  model.close()
  await rm(scratch, { recursive: true, force: true })
}
