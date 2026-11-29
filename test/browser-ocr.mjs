// Uses a clean Chrome profile and a local recorder for Pi's HTTP endpoint.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../chrome', import.meta.url))
const bodies = []
let state = {
  sessionId: 'ocr-fixture',
  project: '/test',
  model: 'vision fixture',
  provider: 'fixture',
  busy: false,
  imageMode: 'ocr',
  acceptsOcrText: true,
  turns: []
}
const server = http.createServer(async (req, res) => {
  let buf = ''
  for await (const c of req) buf += c
  if (req.url === '/question') bodies.push(JSON.parse(buf))
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(req.url === '/state' ? state : { ok: true }))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let ctx
try {
  ctx = await chromium.launchPersistentContext('', {
    channel: process.env.AI_EYE_TEST_BROWSER || 'chrome',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--load-extension=' + root,
      '--disable-extensions-except=' + root,
      '--disable-features=DisableLoadExtensionCommandLineSwitch,DisableDisableExtensionsExceptCommandLineSwitch',
      '--disable-background-networking'
    ]
  })
  const sw =
    ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const page = ctx.pages()[0]
  await ctx.route(/^https?:\/\//, (route) => {
    if (new URL(route.request().url()).hostname === '127.0.0.1')
      return route.continue()
    return route.abort()
  })
  await page.goto(new URL('panel.html', sw.url()).href)
  async function pair() {
    const code = page.locator('#pair-code')
    await code.fill(server.address().port + '.' + 'a'.repeat(32))
    await code.press('Enter')
    await page.locator('#workspace:not([hidden])').waitFor()
  }
  await pair()
  const png = await readFile(
    new URL('./fixtures/supplier-table.png', import.meta.url),
    'base64'
  )
  async function paste(data) {
    await page.evaluate((data) => {
      const dt = new DataTransfer()
      dt.items.add(
        new File(
          [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
          'sample.png',
          { type: 'image/png' }
        )
      )
      document
        .querySelector('#question')
        .dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: dt,
            bubbles: true,
            cancelable: true
          })
        )
    }, data)
    await page.locator('#attachment:not([hidden])').waitFor()
  }
  for (const language of ['chi_sim+eng', 'chi_tra+eng', 'eng']) {
    const legacy = language === 'eng'
    if (legacy) {
      delete state.acceptsOcrText
      state.imageMode = 'image'
      state.model = 'legacy vision'
      await page.waitForFunction(() =>
        document.querySelector('#model').textContent.includes('legacy')
      )
    }
    await paste(png)
    await page.selectOption('#ocr-language', language)
    await page.fill('#question', '识别编号')
    await page.locator('#question').press('Enter')
    await page.waitForFunction(
      () =>
        document.querySelector('#attachment').hidden ||
        !document.querySelector('#error-bar').hidden,
      undefined,
      { timeout: 70000 }
    )
    assert.equal(await page.locator('#error').textContent(), '')
    const body = bodies.at(-1)
    assert.ok(!Object.hasOwn(body, 'image'))
    assert.match(body.ocrText ?? body.question, /TEST[-– ]?482/i)
    if (!legacy) assert.match(body.ocrText, /[\u4e00-\u9fff]/)
    assert.doesNotMatch(JSON.stringify(body), /base64|data:image|image_url/)
  }
  const blank = await page.evaluate(
    () => document.createElement('canvas').toDataURL().split(',')[1]
  )
  await paste(blank)
  await page.fill('#question', '这行是什么')
  await page.locator('#question').press('Enter')
  await page.locator('#error-bar:not([hidden])').waitFor()
  assert.match(await page.locator('#error').innerText(), /未识别到文字/)
  assert.equal(bodies.length, 3)
  assert.equal(await page.locator('#question').inputValue(), '这行是什么')

  const question = page.locator('#question')
  const send = page.locator('#send')
  const capture = page.locator('#capture')
  const error = page.locator('#error')
  const shot = page.locator('#shot')
  const blockedShot = page.getByText('上一张截图（待替换）', { exact: true })
  await page.locator('#send:enabled').waitFor()
  const priorImage = await shot.getAttribute('src')
  const otherTab = await ctx.newPage()
  await otherTab.goto(`http://127.0.0.1:${server.address().port}/`)
  await otherTab.bringToFront()
  await capture.click()
  await error.filter({ hasText: '截图失败' }).waitFor()
  assert.equal(await send.isDisabled(), true)
  assert.equal(await shot.getAttribute('src'), priorImage)
  await question.press('Enter')
  await question.press('Control+Enter')
  assert.equal(await question.inputValue(), '这行是什么')
  assert.equal(bodies.length, 3)

  await page.locator('#preview').press('Enter')
  await page.locator('#crop-apply').click()
  const restoreOriginal = page.locator('#undo')
  await restoreOriginal.waitFor()
  assert.equal(await send.isDisabled(), true)
  await restoreOriginal.click()
  await restoreOriginal.waitFor({ state: 'hidden' })
  assert.equal(await send.isDisabled(), true)

  await page.locator('#remove').click()
  assert.equal(await send.isEnabled(), true)
  await page.locator('#restore-removed').click()
  await blockedShot.waitFor()
  assert.equal(await send.isDisabled(), true)

  const switchSession = page.locator('#switch-session')
  await switchSession.click()
  state.sessionId = 'other-fixture'
  await pair()
  assert.equal(await question.inputValue(), '')
  await switchSession.click()
  state.sessionId = 'ocr-fixture'
  await pair()
  await blockedShot.waitFor()
  assert.equal(await question.inputValue(), '这行是什么')
  assert.equal(await send.isDisabled(), true)

  await capture.click()
  await error.filter({ hasText: '截图失败' }).waitFor()
  await paste(png)
  await page.locator('#send:enabled').waitFor()
  assert.equal(await error.textContent(), '')
  assert.equal(await question.inputValue(), '这行是什么')
  await question.press('Enter')
  await page.locator('#attachment').waitFor({ state: 'hidden' })
  assert.equal(bodies.length, 4)
  assert.equal(bodies.at(-1).question.split('\n', 1)[0], '这行是什么')
  assert.match(bodies.at(-1).question, /TEST[-– ]?482/i)
  console.log(
    'PASS browser worker OCR, current/legacy text-only wire format, draft recovery and capture failure blocks old image'
  )
} finally {
  await ctx?.close()
  server.close()
}
