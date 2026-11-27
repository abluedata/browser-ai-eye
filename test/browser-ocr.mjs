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
    channel: 'chrome',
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
  await page.fill('#pair-code', server.address().port + '.' + 'a'.repeat(32))
  await page.locator('#pair-code').press('Enter')
  await page.locator('#workspace:not([hidden])').waitFor()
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
  console.log(
    'PASS browser worker OCR, current/legacy text-only wire format, blank image retains draft'
  )
} finally {
  await ctx?.close()
  server.close()
}
