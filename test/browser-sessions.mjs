// Real local agents, native messaging and an isolated Chrome profile. All model traffic uses the fixture.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import {
  installHost,
  registerWindowsHost,
  unpackedExtensionId,
  windowsHostKeys
} from '../host/install.mjs'
import { connectCodex } from '../host/codex-client.mjs'
import { piProject, piRpcCommand } from '../host/pi.mjs'
import { spawnAgent } from '../host/process.mjs'

const windows = process.platform === 'win32'
const channel = process.env.AI_EYE_TEST_BROWSER || 'chrome'
const scratch = await mkdtemp(join(tmpdir(), 'eye-picker-'))
const piDir = join(scratch, 'pi'),
  codexDir = join(scratch, 'codex'),
  liveDir = join(scratch, 'live')
const project = join(scratch, '订单-demo'),
  profile = join(scratch, 'browser')
const extensionDir = fileURLToPath(new URL('../chrome', import.meta.url))
const chromeDir = windows ? join(scratch, '浏览器扩展') : extensionDir
const fixtureHost = windows
  ? 'local.ai_eye.test_' + crypto.randomUUID().replaceAll('-', '')
  : null
const extension = fileURLToPath(new URL('../pi/index.ts', import.meta.url))
const env = {
  ...process.env,
  HOME: scratch,
  CODEX_HOME: codexDir,
  NO_PROXY: [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(','),
  PI_CODING_AGENT_DIR: piDir,
  PI_OFFLINE: '1',
  AI_EYE_RUNTIME_DIR: liveDir
}
const requests = []
const routes = []
const childProcesses = []
let browser, control, codexTurn, panel
const logs = []
const httpModel = http.createServer(async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"data":[]}')
    return
  }
  let text = ''
  for await (const chunk of req) text += chunk
  const data = JSON.parse(text)
  if (!data.input && !data.messages) {
    res.writeHead(404)
    res.end()
    return
  }
  requests.push(data)
  routes.push({ path: req.url, authorization: req.headers.authorization })
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const codex = !!data.input
  const answer = req.url === '/v1/responses'
    ? 'Codex fixture answer'
    : 'Pi fixture answer'
  if (codex) {
    const id = 'resp_' + crypto.randomUUID()
    const msg = {
      type: 'message',
      role: 'assistant',
      id: 'msg_' + crypto.randomUUID(),
      status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }]
    }
    const response = {
      id,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: data.model,
      output: [msg],
      status: 'completed',
      usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 }
    }
    const emit = (type, fields) =>
      res.write(
        'event: ' +
          type +
          '\ndata: ' +
          JSON.stringify({ type, ...fields }) +
          '\n\n'
      )
    emit('response.created', {
      response: { ...response, output: [], status: 'in_progress' }
    })
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...msg, status: 'in_progress', content: [] }
    })
    emit('response.output_text.delta', {
      output_index: 0,
      content_index: 0,
      item_id: msg.id,
      delta: answer
    })
    emit('response.output_item.done', { output_index: 0, item: msg })
    emit('response.completed', { response })
  } else {
    for (const choice of [
      {
        delta: {
          role: 'assistant',
          content: answer,
          ...(req.url === '/deepseek/chat/completions' && {
            reasoning_content: 'Fixture reasoning'
          })
        },
        finish_reason: null
      },
      { delta: {}, finish_reason: 'stop' }
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'eye-text',
            choices: [{ index: 0, ...choice }]
          }) +
          '\n\n'
      )
    res.write('data: [DONE]\n\n')
  }
  res.end()
})
async function until(check, label, max = 22000) {
  const start = Date.now()
  while (Date.now() - start < max) {
    const ready = await check()
    if (ready) return ready
    await wait(80)
  }
  throw Error('Timed out: ' + label)
}
function run(command, args) {
  const proc = spawnAgent(command, args, {
    env,
    cwd: project,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  childProcesses.push(proc)
  proc.stderr.on('data', (chunk) => logs.push(chunk.toString().slice(-350)))
  return proc
}
async function startPi(id, title, questions) {
  const [command, args] = piRpcCommand([
    '--offline',
    '-e',
    extension,
    '--session-id',
    id,
    '--name',
    title,
    '--model',
    'fixture/eye-text'
  ], '')
  const proc = run(command, args)
  let settled = false
  createInterface({ input: proc.stdout }).on('line', (line) => {
    try {
      if (JSON.parse(line).type === 'agent_settled') settled = true
    } catch {}
  })
  for (const question of questions) {
    settled = false
    proc.stdin.write(
      JSON.stringify({
        id: crypto.randomUUID(),
        type: 'prompt',
        message: question
      }) + '\n'
    )
    await until(() => settled, 'seed Pi')
  }
  return proc
}
try {
  for (const dir of [
    project,
    piDir,
    codexDir,
    profile,
    join(codexDir, 'app-server-control')
  ])
    await mkdir(dir, { recursive: true })
  httpModel.listen(0, '127.0.0.1')
  await once(httpModel, 'listening')
  const url = 'http://127.0.0.1:' + httpModel.address().port + '/v1'
  await writeFile(
    join(piDir, 'models.json'),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: url,
          api: 'openai-completions',
          apiKey: 'isolated-fixture',
          models: [
            {
              id: 'eye-text',
              input: ['text'],
              contextWindow: 100000,
              maxTokens: 1000
            }
          ]
        }
      }
    })
  )
  await writeFile(
    join(codexDir, 'config.toml'),
    [
      'model = "gpt-5.4"',
      'model_provider = "fixture"',
      '[model_providers.fixture]',
      'name = "Fixture"',
      'base_url = ' + JSON.stringify(url),
      'wire_api = "responses"',
      'supports_websockets = false',
      '[analytics]',
      'enabled = false',
      '[projects.' + JSON.stringify(project) + ']',
      'trust_level = "trusted"',
      ''
    ].join('\n')
  )
  const liveId = crypto.randomUUID(),
    savedId = crypto.randomUUID()
  const savedQuestions = [
    'PI-SAVED-MARKER',
    ...Array.from(
      { length: 24 },
      (_, i) => '历史问题 ' + String(i + 1).padStart(2, '0')
    )
  ]
  const terminalPi = await startPi(liveId, '库存核对 Live', ['PI-LIVE-MARKER'])
  const saved = await startPi(savedId, '旧单据 Saved', savedQuestions)
  const exited = once(saved, 'exit')
  saved.stdin.end()
  await exited
  let daemon
  if (!windows) {
    const sock = join(codexDir, 'app-server-control', 'app-server-control.sock')
    daemon = run('codex', ['app-server', '--listen', 'unix://' + sock])
    daemon.stdout.resume()
    await until(
      () =>
        stat(sock).then(
          (s) => s.isSocket(),
          () => false
        ),
      'Codex local socket'
    )
  }
  process.env.CODEX_HOME = codexDir
  process.env.NO_PROXY = env.NO_PROXY
  control = await connectCodex()
  const created = await control.request('thread/start', { cwd: project })
  const id = created.thread.id
  control.on('notification', (method, params) => {
    if (method === 'turn/completed' && params.threadId === id)
      codexTurn = params.turn
  })
  const codexQuestions = [
    ...Array.from(
      { length: 20 },
      (_, i) => 'Codex 历史 ' + String(i + 1).padStart(2, '0')
    ),
    'CODEX-ONLY-MARKER'
  ]
  for (const question of codexQuestions) {
    codexTurn = null
    await control.request('turn/start', {
      threadId: id,
      input: [{ type: 'text', text: question, text_elements: [] }]
    })
    await until(() => codexTurn, 'seed Codex')
    assert.equal(codexTurn.status, 'completed', codexTurn.error?.message)
  }
  await control.request('thread/name/set', {
    threadId: id,
    name: '采购代码 Codex'
  })
  if (windows) {
    await control.close()
    control = null
  }
  const launchEnv = Object.fromEntries(
    [
      'HOME',
      'CODEX_HOME',
      'NO_PROXY',
      'PI_CODING_AGENT_DIR',
      'PI_OFFLINE',
      'AI_EYE_RUNTIME_DIR'
    ].map((k) => [k, env[k]])
  )
  // Windows looks up native hosts in the registry. Use an isolated host name
  // so this test can run alongside a user's AI Eye installation.
  if (fixtureHost) {
    await cp(extensionDir, chromeDir, { recursive: true })
    const workerPath = join(chromeDir, 'worker.js')
    const source = await readFile(workerPath, 'utf8')
    await writeFile(workerPath, source.replace('local.ai_eye.sessions', fixtureHost))
  }
  const { id: extensionId } = await installHost({
    home: join(scratch, '本机连接器'),
    browserDirs: [profile],
    extensionId: unpackedExtensionId(await realpath(chromeDir)),
    launchEnv
  })
  if (fixtureHost) {
    const manifestPath = join(profile, 'NativeMessagingHosts', 'local.ai_eye.sessions.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    await writeFile(manifestPath, JSON.stringify({ ...manifest, name: fixtureHost }))
    await registerWindowsHost(fixtureHost, manifestPath)
  }
  const errors = []
  async function openBrowser() {
    browser = await chromium.launchPersistentContext(profile, {
      channel,
      headless: true,
      viewport: { width: 340, height: 840 },
      env,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [
        '--load-extension=' + chromeDir,
        '--disable-extensions-except=' + chromeDir,
        '--disable-features=DisableLoadExtensionCommandLineSwitch,DisableDisableExtensionsExceptCommandLineSwitch',
        '--disable-background-networking'
      ]
    })
    const worker =
      browser.serviceWorkers()[0] || (await browser.waitForEvent('serviceworker'))
    assert.equal(new URL(worker.url()).hostname, extensionId)
    panel = browser.pages()[0]
    panel.setDefaultTimeout(20000)
    panel.on('pageerror', (error) => errors.push(error.message))
    await panel.goto(new URL('panel.html', worker.url()).href)
    return worker
  }
  let worker = await openBrowser()
  let search = panel.locator('#session-search')
  async function select(agent, query, target) {
    await panel.locator('[data-agent="' + agent + '"]').click()
    await search.fill(query)
    const result = panel.locator('.session-row[data-session="' + target + '"]')
    await result.waitFor()
    await search.press('ArrowDown')
    assert.equal(
      await result.evaluate((b) => b === document.activeElement),
      true
    )
    await panel.keyboard.press('Enter')
    await panel.locator('#workspace:not([hidden])').waitFor()
  }
  async function expectHistory(questions) {
    await panel.waitForFunction(
      (expected) => {
        const actual = [
          ...document.querySelectorAll('#thread article .ask')
        ].map((el) => el.lastChild.textContent)
        const finished = document.querySelectorAll(
          '#thread .turn-status.is-done'
        ).length
        return (
          JSON.stringify(actual) === JSON.stringify(expected) &&
          finished === expected.length &&
          document.querySelectorAll('#messages article .answer:not([hidden])')
            .length === expected.length
        )
      },
      questions,
      { timeout: 8000 }
    )
  }
  async function ask(text, answer) {
    await panel.locator('#question').fill(text)
    await panel.locator('#question').press('Enter')
    const turn = panel
      .locator('#thread article')
      .filter({ has: panel.locator('.ask').filter({ hasText: text }) })
      .last()
    await turn.locator('.answer').filter({ hasText: answer }).waitFor()
    await turn.locator('.turn-status.is-done').waitFor()
  }
  async function loadOlder(questions) {
    const more = panel.locator('#history-more')
    await more.scrollIntoViewIfNeeded()
    const anchor = panel.locator('#messages article').first()
    const anchorId = await anchor.getAttribute('data-turn-id')
    const previousTop = (await anchor.boundingBox()).y
    await more.click()
    await expectHistory(questions)
    const restored = panel.locator(
      '#messages article[data-turn-id="' + anchorId + '"]'
    )
    assert.ok(
      Math.abs((await restored.boundingBox()).y - previousTop) < 3,
      'preserve reading position'
    )
    assert.equal(await more.isHidden(), true)
  }
  async function expectLatestInView() {
    assert.ok(
      await panel
        .locator('#thread')
        .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 3),
      'open at the latest exchange'
    )
  }
  let deepseekId
  for (const [protocol, preset, base, route] of [
    ['deepseek', 'https://api.deepseek.com', '/deepseek', '/chat/completions'],
    ['openai-completions', 'https://api.openai.com/v1', '/chat/v1', '/chat/completions'],
    ['openai-responses', 'https://api.openai.com/v1', '/responses/v1', '/responses']
  ]) {
    const name = 'Fixture ' + protocol
    const key = '!fixture$AI_EYE_TEST'
    await panel.locator('#pi-provider-toggle').click()
    await panel.locator('#pi-provider-form fieldset:not([disabled])').waitFor()
    if (protocol !== 'deepseek') await panel.locator('#pi-profile').selectOption('')
    await panel.locator('#pi-protocol').selectOption(protocol)
    assert.equal(await panel.locator('#pi-base-url').inputValue(), preset)
    await panel.locator('#pi-provider-name').fill(name)
    await panel.locator('#pi-base-url').fill(new URL(base + route, url).href)
    await panel.locator('#pi-model').fill(protocol + '-model')
    await panel.locator('#pi-api-key').fill(key)
    await panel.locator('#pi-provider-form button[type=submit]').click()
    await panel.locator('#pi-new-form:not([hidden])').waitFor()
    assert.equal(await panel.locator('#pi-api-key').inputValue(), '')
    assert.equal(await panel.locator('#pi-project').getAttribute('placeholder'), piProject)
    if (protocol === 'deepseek') {
      await panel.locator('#pi-provider-toggle').click()
      await panel.locator('#pi-provider-form fieldset:not([disabled])').waitFor()
      assert.equal(await panel.locator('#pi-provider-name').inputValue(), name)
      assert.equal(await panel.locator('#pi-base-url').inputValue(), new URL(base, url).href)
      assert.equal(await panel.locator('#pi-api-key').inputValue(), '')
      await panel.locator('#pi-provider-form button[type=submit]').click()
      await panel.locator('#pi-new-form:not([hidden])').waitFor()
    }
    if (protocol !== 'deepseek') await panel.locator('#pi-project').fill(project)
    await panel.locator('#pi-new-form button[type=submit]').click()
    await panel.locator('#workspace:not([hidden])').waitFor()
    assert.equal(await panel.locator('#model').textContent(), name + ' / ' + protocol + '-model')
    assert.equal(
      await panel.locator('#project').getAttribute('title'),
      await realpath(protocol === 'deepseek' ? piProject : project)
    )
    await ask('LOCAL-' + protocol, 'Pi fixture answer')
    assert.deepEqual(routes.at(-1), { path: base + route, authorization: 'Bearer ' + key })
    assert.equal(requests.at(-1).model, protocol + '-model')
    assert.ok(!JSON.stringify(requests.at(-1)).includes(key))
    if (protocol === 'deepseek') {
      await ask('LOCAL-DEEPSEEK-FOLLOWUP', 'Pi fixture answer')
      assert.ok(requests.at(-1).thinking)
      assert.ok(requests.at(-1).messages.some((m) => m.reasoning_content === 'Fixture reasoning'))
      deepseekId = await panel.evaluate(async () => {
        const { id } = await chrome.windows.getCurrent()
        const key = 'aiEyePair:' + id
        return (await chrome.storage.session.get(key))[key].sessionId
      })
    }
    await panel.locator('#switch-session').click()
  }
  await browser.close()
  worker = await openBrowser()
  search = panel.locator('#session-search')
  await select('pi', deepseekId, deepseekId)
  await expectHistory(['LOCAL-deepseek', 'LOCAL-DEEPSEEK-FOLLOWUP'])
  await ask('LOCAL-DEEPSEEK-RESTORED', 'Pi fixture answer')
  assert.equal(routes.at(-1).path, '/deepseek/chat/completions')
  assert.match(JSON.stringify(requests.at(-1).messages), /LOCAL-DEEPSEEK-FOLLOWUP/)
  await panel.locator('#switch-session').click()
  const beforeRead = requests.length
  await select('pi', '库存', liveId)
  await expectHistory(['PI-LIVE-MARKER'])
  assert.equal(requests.length, beforeRead)
  terminalPi.stdin.write(
    JSON.stringify({
      id: 'terminal-followup',
      type: 'prompt',
      message: 'PI-TERMINAL-FOLLOWUP'
    }) + '\n'
  )
  await expectHistory(['PI-LIVE-MARKER', 'PI-TERMINAL-FOLLOWUP'])
  await ask('LIVE-PANEL-QUESTION', 'Pi fixture answer')
  assert.match(JSON.stringify(requests.at(-1).messages), /PI-LIVE-MARKER/)
  await panel.locator('#question').fill('留在 Pi 的草稿')
  const png = await readFile(
    new URL('./fixtures/supplier-table.png', import.meta.url),
    'base64'
  )
  async function pasteFixture() {
    await panel.evaluate((data) => {
      const dt = new DataTransfer()
      dt.items.add(
        new File(
          [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
          'demo.png',
          { type: 'image/png' }
        )
      )
      document.querySelector('#question').dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true
        })
      )
    }, png)
    await panel.locator('#attachment:not([hidden])').waitFor()
  }
  await pasteFixture()
  await panel.locator('#switch-session').click()
  await panel.locator('#session-locate').click()
  await panel.locator('.session-row[aria-current="true"]').waitFor()
  assert.equal(await search.inputValue(), liveId)
  await select('codex', id.slice(-12), id)
  assert.equal(await panel.locator('#question').inputValue(), '')
  assert.equal(await panel.locator('#attachment').isHidden(), true)
  assert.match(await panel.locator('#session-title').innerText(), /Codex/)
  await expectHistory(codexQuestions.slice(-20))
  await expectLatestInView()
  await loadOlder(codexQuestions)
  const secondWindowPage = browser.waitForEvent('page')
  await worker.evaluate(() =>
    chrome.windows.create({
      url: chrome.runtime.getURL('panel.html'),
      focused: false,
      type: 'popup'
    })
  )
  const secondPanel = await secondWindowPage
  await secondPanel.waitForLoadState('domcontentloaded')
  await secondPanel
    .locator('#session-count')
    .filter({ hasText: '个会话' })
    .waitFor({ timeout: 5000 })
  assert.equal(await secondPanel.locator('#workspace').isHidden(), true)
  await secondPanel.close()
  await pasteFixture()
  await ask('CODEX-PANEL-QUESTION', 'Codex fixture answer')
  const text = JSON.stringify(requests.filter((r) => r.input).at(-1).input)
  assert.match(text, /CODEX-ONLY-MARKER/)
  assert.match(text, /CODEX-PANEL-QUESTION/)
  assert.match(text, /IMAGE OCR TEXT/)
  assert.match(text, /TEST-482/i)
  assert.doesNotMatch(text, /data:image|input_image/)
  await panel
    .locator('#question')
    .press(windows ? 'Alt+k' : process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await select('pi', '库存', liveId)
  await expectHistory([
    'PI-LIVE-MARKER',
    'PI-TERMINAL-FOLLOWUP',
    'LIVE-PANEL-QUESTION'
  ])
  assert.equal(await panel.locator('#question').inputValue(), '留在 Pi 的草稿')
  assert.equal(await panel.locator('#attachment').isVisible(), true)
  await panel.locator('#switch-session').click()
  await select('codex', '采购代码', id)
  assert.doesNotMatch(text, /PI-LIVE-MARKER|PI-SAVED-MARKER/)
  await panel.reload()
  await expectHistory([...codexQuestions, 'CODEX-PANEL-QUESTION'].slice(-20))
  await panel.locator('#switch-session').click()
  await search.fill('no-matching-session-482')
  await panel.getByText('没有匹配的会话').waitFor()
  await search.press('Escape')
  await panel.locator('#workspace:not([hidden])').waitFor()
  await panel.locator('#switch-session').click()
  await select('pi', '旧单据', savedId)
  await expectHistory(savedQuestions.slice(-20))
  await expectLatestInView()
  await loadOlder(savedQuestions)
  await ask('SAVED-PANEL-QUESTION', 'Pi fixture answer')
  await expectHistory([...savedQuestions, 'SAVED-PANEL-QUESTION'])
  const history = JSON.stringify(
    requests.filter((r) => r.messages).at(-1).messages
  )
  assert.match(history, /PI-SAVED-MARKER/)
  assert.doesNotMatch(history, /PI-LIVE-MARKER|CODEX-ONLY-MARKER/)
  if (daemon) {
    const daemonExit = once(daemon, 'exit')
    control.close()
    daemon.kill()
    await daemonExit
    await panel.locator('#switch-session').click()
  } else {
    await browser.close()
    await openBrowser()
    search = panel.locator('#session-search')
  }
  await select('codex', id, id)
  await expectHistory([...codexQuestions, 'CODEX-PANEL-QUESTION'].slice(-20))
  const ocr = panel
    .locator('#messages article')
    .filter({ hasText: 'CODEX-PANEL-QUESTION' })
    .locator('details.history-ocr')
  await ocr.locator('summary').click()
  assert.match(await ocr.locator('pre').innerText(), /TEST-482/i)
  await loadOlder([...codexQuestions, 'CODEX-PANEL-QUESTION'])
  assert.match(
    await panel.locator('#thread').innerText(),
    /Codex fixture answer/
  )
  await ask('RESUMED-CODEX-QUESTION', 'Codex fixture answer')
  const resumed = JSON.stringify(requests.filter((r) => r.input).at(-1).input)
  assert.match(resumed, /RESUMED-CODEX-QUESTION/)
  assert.match(resumed, /CODEX-PANEL-QUESTION/)
  assert.deepEqual(errors, [])
  console.log(
    'PASS ' +
      channel +
      ' native messaging · bundled Pi · custom OpenAI Chat Completions, OpenAI Responses and DeepSeek · session history, drafts, OCR and reconnect'
  )
} catch (e) {
  console.error('Isolated fixture:', logs.slice(-4).join('').slice(-650))
  if (panel && !panel.isClosed())
    console.error(
      'Picker:',
      await panel.locator('#picker-error').textContent(),
      'State:',
      await panel.locator('#session-count').textContent(),
      'Connect:',
      await panel.locator('#error').textContent()
    )
  throw e
} finally {
  await browser?.close()
  await control?.close()
  for (const p of childProcesses) if (p.exitCode === null) p.kill()
  if (fixtureHost) {
    for (const key of windowsHostKeys(fixtureHost)) {
      spawnSync('reg.exe', ['delete', key, '/f'], {
        stdio: 'ignore',
        windowsHide: true
      })
    }
  }
  httpModel.closeAllConnections()
  httpModel.close()
  await rm(scratch, {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 200
  })
}
