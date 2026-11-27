import test from 'node:test'
import assert from 'node:assert/strict'
import { startBridge } from '../pi/bridge.ts'

const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAOElEQVR4nO3OQQ0AMAgEMEQgAjnzr2YuOB5NKqDVb06p+EBISEgoPRASEhJKD4SEhITSAyEhoWUf2DNILh5xTNEAAAAASUVORK5CYII='
const origin = 'chrome-extension://' + 'a'.repeat(32)
const id = 'fb8ca84a-4d2a-4d07-8b29-e32b4f069cf1'
async function setup(t) {
  const messages = []
  const model = {
    id: 'vision',
    provider: 'fixture',
    baseUrl: 'https://already-configured.invalid/v1',
    input: ['text', 'image']
  }
  let idle = true
  const bridge = await startBridge({
    context: () => ({
      model,
      cwd: '/project',
      isIdle: () => idle,
      hasPendingMessages: () => false,
      abort: () => {
        idle = true
      }
    }),
    send: (content) => {
      messages.push(content)
      idle = false
    }
  })
  t.after(() => bridge.close())
  const request = (path, body, headers = {}) =>
    fetch('http://127.0.0.1:' + bridge.port + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: origin,
        Authorization: 'Bearer ' + bridge.token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  return {
    bridge,
    request,
    messages,
    model
  }
}

test('pairs only with a local authorized client', async (t) => {
  const { request } = await setup(t)
  assert.equal((await request('/state')).status, 200)
  assert.equal(
    (await request('/state', undefined, { Origin: 'https://some.site' }))
      .status,
    403
  )
  assert.equal(
    (await request('/state', undefined, { Authorization: 'Bearer wrong' }))
      .status,
    401
  )
})
test('reading history is authenticated and never submits a prompt', async (t) => {
  const { request, messages } = await setup(t)
  assert.equal(
    (await request('/history', undefined, { Authorization: 'Bearer wrong' }))
      .status,
    401
  )
  assert.equal(
    (await request('/history', undefined, { Origin: 'https://some.site' }))
      .status,
    403
  )
  assert.deepEqual(await (await request('/history')).json(), {
    turns: [],
    nextCursor: null
  })
  assert.equal((await request('/history?before=obsolete')).status, 409)
  assert.equal(messages.length, 0)
})
test('sends screenshot and question to one session and never duplicates a retry', async (t) => {
  const { request, bridge, messages } = await setup(t)
  const body = { id, question: '哪些字段？', ocrText: '供应商编号 TEST-482' }
  assert.equal((await request('/question', body)).status, 202)
  assert.equal((await request('/question', body)).status, 200)
  assert.equal(
    (await request('/question', { ...body, id: crypto.randomUUID() })).status,
    409
  )
  assert.equal(messages.length, 1)
  assert.deepEqual(messages[0], [
    {
      type: 'text',
      text: '哪些字段？\n\n[IMAGE OCR TEXT]\n供应商编号 TEST-482'
    }
  ])
  bridge.event({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: '五列' }],
      stopReason: 'stop'
    }
  })
  bridge.event({ type: 'agent_settled', aborted: false })
  const state = await (await request('/state')).json()
  assert.equal(state.turns[0].answer, '五列')
  assert.equal(state.turns[0].status, 'done')
})
test('rejects raw PNGs for every model and validates OCR text before dispatch', async (t) => {
  const { request, model, messages } = await setup(t)
  for (const input of [['text', 'image'], ['text']]) {
    model.input = input
    const state = await (await request('/state')).json()
    assert.equal(state.imageMode, 'ocr')
    assert.equal(state.acceptsOcrText, true)
    const raw = await request('/question', { id, question: 'q', image })
    assert.equal(raw.status, 422)
  }
  for (const ocrText of ['', '  ', {}, 'x'.repeat(32001)]) {
    assert.equal(
      (await request('/question', { id, question: 'q', ocrText })).status,
      422
    )
  }
  assert.equal(messages.length, 0)
  assert.equal(
    (await request('/question', { id, question: '普通追问' })).status,
    202
  )
  assert.deepEqual(messages[0], [{ type: 'text', text: '普通追问' }])
})

test('only cancels the current browser turn and ignores unrelated terminal events', async (t) => {
  const { bridge, request } = await setup(t)
  const assistant = {
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'private terminal reply' }]
    }
  }
  bridge.event(assistant)
  assert.deepEqual((await (await request('/state')).json()).turns, [])
  await request('/question', { id, question: 'read code' })
  assert.equal(
    (await request('/cancel', { id: crypto.randomUUID() })).status,
    409
  )
  bridge.event({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', delta: '部分回答' }
  })
  assert.equal((await request('/cancel', { id })).status, 200)
  bridge.event({ type: 'agent_settled', aborted: true })
  bridge.event(assistant)
  const [turn] = (await (await request('/state')).json()).turns
  assert.equal(turn.status, 'cancelled')
  assert.equal(turn.answer, '部分回答')
})
