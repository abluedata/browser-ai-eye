import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import { createHistory } from '../chrome/history.js'
import { codexHistory } from '../host/codex-history.mjs'
import { historyPage, piTranscript } from '../pi/history.ts'

const text = (value) => ({ type: 'text', text: value })
const user = (id, value) => ({
  id,
  type: 'userMessage',
  content: [text(value)]
})
const answer = (id, value) => ({ id, type: 'agentMessage', text: value })
const row = (id, value = id) => ({
  id,
  question: id,
  answer: value,
  status: 'done'
})

test('Pi retains the chronological visible transcript across compaction and page boundaries', () => {
  const entries = []
  function message(id, role, content, extra) {
    entries.push({ id, type: 'message', message: { role, content, ...extra } })
  }
  for (let i = 1; i <= 45; i++) {
    message(
      'q' + i,
      'user',
      i === 45
        ? '字段名\n\n[IMAGE OCR TEXT]\nSUPPLIER_CODE'
        : [text('相同的问题')]
    )
    message('tool' + i, 'toolResult', [text('internal output')])
    message('a' + i, 'assistant', [
      { type: 'thinking', thinking: 'internal trace' },
      text('答案' + i)
    ])
    if (i === 40)
      entries.push({ type: 'compaction', summary: 'internal summary' })
  }
  message('final', 'assistant', [text('补充说明')], {
    stopReason: 'error',
    errorMessage: 'fixture error'
  })
  const rows = piTranscript(entries)
  const newest = historyPage(rows)
  const middle = historyPage(rows, newest.nextCursor)
  const oldest = historyPage(rows, middle.nextCursor)
  assert.deepEqual(
    [newest.turns.length, middle.turns.length, oldest.turns.length],
    [20, 20, 5]
  )
  assert.deepEqual(
    [...oldest.turns, ...middle.turns, ...newest.turns].map((r) => r.id),
    Array.from({ length: 45 }, (_, i) => 'pi:q' + (i + 1))
  )
  assert.equal(oldest.nextCursor, null)
  assert.doesNotMatch(JSON.stringify(rows), /internal/)
  assert.deepEqual(newest.turns.at(-1), {
    id: 'pi:q45',
    question: '字段名',
    image: true,
    imageMode: 'ocr',
    ocrText: 'SUPPLIER_CODE',
    answer: '答案45\n\n补充说明',
    status: 'error',
    error: 'fixture error'
  })
  assert.throws(() => historyPage(rows, 'other-leaf'), { status: 409 })
})

test('Codex reads visible full items in order, uses native cursors and skips tool-only pages', async () => {
  const calls = []
  const rpc = {
    async request(method, p) {
      calls.push({ method, ...p })
      assert.equal(p.threadId, 'selected')
      if (method === 'thread/items/list') {
        assert.equal(p.turnId, 'step')
        assert.equal(p.sortDirection, 'asc')
        const items = !p.cursor
          ? [
              user('one', '第一问'),
              answer('first', '第一答'),
              { type: 'commandExecution', id: 'tool' }
            ]
          : [
              { ...user('two', '追问'), clientId: 'browser-id' },
              answer('second', '第二答'),
              {
                ...answer('hidden', 'internal'),
                moderation: { moderated: true }
              }
            ]
        return {
          data: [
            { turnId: 'another', item: user('foreign', 'foreign') },
            ...items.map((item) => ({ turnId: 'step', item }))
          ],
          nextCursor: p.cursor ? null : 'more-items'
        }
      }
      assert.equal(method, 'thread/turns/list')
      assert.equal(p.itemsView, 'full')
      assert.equal(p.sortDirection, 'desc')
      if (!p.cursor)
        return {
          data: [
            {
              id: 'new',
              status: 'completed',
              items: [user('q', '新问题'), answer('a', '新回答')]
            },
            {
              id: 'step',
              status: 'interrupted',
              itemsView: 'summary',
              items: []
            }
          ],
          nextCursor: 'tool-only'
        }
      if (p.cursor === 'tool-only')
        return {
          data: [
            {
              id: 'tool',
              status: 'completed',
              items: [{ type: 'reasoning', summary: ['internal'] }]
            }
          ],
          nextCursor: 'old'
        }
      assert.equal(p.cursor, 'old')
      return {
        data: [
          {
            id: 'old',
            status: 'failed',
            error: { message: '失败' },
            items: [user('q', '老问题')]
          }
        ],
        nextCursor: null
      }
    }
  }
  const read = codexHistory(rpc, 'selected')
  const newest = await read()
  assert.deepEqual(
    newest.turns.map((r) => [r.id, r.question, r.answer, r.status]),
    [
      ['codex:step', '第一问', '第一答', 'done'],
      ['codex:step:two', '追问', '第二答', 'cancelled'],
      ['codex:new', '新问题', '新回答', 'done']
    ]
  )
  assert.equal(newest.turns[1].clientId, 'browser-id')
  const prior = await read(newest.nextCursor)
  assert.equal(prior.nextCursor, null)
  assert.equal(prior.turns[0].error, '失败')
  assert.equal(calls.length, 5)
})

test('Codex uses the selected thread on servers with only thread/read', async () => {
  let probes = 0
  const turns = Array.from({ length: 23 }, (_, i) => ({
    id: String(i),
    status: 'completed',
    items: [user('q', '问题' + i)]
  }))
  const read = codexHistory(
    {
      async request(method, p) {
        if (method === 'thread/turns/list') {
          probes++
          throw Object.assign(Error('method not found'), { code: -32601 })
        }
        assert.equal(method, 'thread/read')
        assert.deepEqual(p, { threadId: 'picked', includeTurns: true })
        return { thread: { id: 'picked', turns } }
      }
    },
    'picked'
  )
  const first = await read()
  const second = await read(first.nextCursor)
  assert.equal(first.turns.length, 20)
  assert.deepEqual(
    second.turns.map((r) => r.question),
    ['问题0', '问题1', '问题2']
  )
  assert.equal(probes, 1)
})

test('switching sessions and Pi branches discards late pages, retry and refresh preserve the correct transcript', async () => {
  const requests = []
  const view = createHistory({
    fetchPage(target, cursor) {
      const pending = Promise.withResolvers()
      requests.push({ target, cursor, ...pending })
      return pending.promise
    },
    changed() {}
  })
  const previous = {},
    current = {}
  view.sync(previous, 1)
  view.sync(current, 1, 0)
  requests[0].resolve({ turns: [row('other')], nextCursor: null })
  requests[1].resolve({ turns: [row('b'), row('c')], nextCursor: 'more' })
  await tick()
  const visible = () => view.visible([]).map((r) => r.id)
  assert.deepEqual(visible(), ['b', 'c'])
  view.more()
  requests.at(-1).reject(Error('temporary'))
  await tick()
  assert.equal(view.controls().action, '重试读取')
  view.more()
  assert.equal(requests.at(-1).cursor, 'more')
  requests.at(-1).resolve({ turns: [row('a'), row('b')], nextCursor: null })
  await tick()
  view.sync(current, 2, 0)
  requests
    .at(-1)
    .resolve({ turns: [row('c', ''), row('d')], nextCursor: 'more-new' })
  await tick()
  assert.deepEqual(visible(), ['a', 'b', 'c', 'd'])
  const local = { ...row('browser', '另一个回答'), historyId: 'c' }
  const merged = view.visible([local])
  assert.deepEqual(
    merged.map((r) => r.id),
    ['a', 'b', 'browser', 'd']
  )
  assert.equal(merged[2].answer, '')
  view.sync(current, 3, 0)
  const outdated = requests.at(-1)
  view.sync(current, 3, 1)
  assert.deepEqual(visible(), [])
  outdated.resolve({ turns: [row('abandoned')], nextCursor: null })
  requests.at(-1).resolve({ turns: [row('new branch')], nextCursor: null })
  await tick()
  assert.deepEqual(visible(), ['new branch'])
})
