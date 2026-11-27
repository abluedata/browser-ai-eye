import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { listPiFiles, searchSessions } from '../host/catalog.mjs'
import { listCodex, openCodex } from '../host/codex.mjs'

test('searches saved Pi sessions by current title, project or id before paging; returns only metadata', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'eye-index-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = join(dir, 'example')
  await mkdir(project)
  const file = join(project, 'one.jsonl')
  await writeFile(
    file,
    [
      { type: 'session', id: 'pi-a', cwd: '/work/Supplier' },
      {
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: '旧问题' }] }
      },
      { type: 'session_info', name: '到货单' },
      {
        type: 'message',
        message: { role: 'assistant', content: 'private answer' }
      }
    ]
      .map((x) => JSON.stringify(x))
      .join('\n')
  )
  const index = await listPiFiles(dir)
  for (const query of ['到货', 'SUPPLIER', 'pi-a', '到货 supplier']) {
    const result = searchSessions(index, query, 0)
    assert.equal(result.rows[0].id, 'pi-a')
    assert.equal(result.rows[0].title, '到货单')
    assert.doesNotMatch(
      JSON.stringify(result),
      /private answer|one\.jsonl|旧问题/
    )
  }
  assert.equal(searchSessions(index, 'missing', 0).total, 0)
  const many = Array.from({ length: 105 }, (_, i) => ({
    id: 'id-' + i,
    title: '会话 ' + i,
    project: '/work',
    updated: i
  }))
  assert.equal(searchSessions(many, 'id-0', 0).rows[0].id, 'id-0')
  const first = searchSessions(many, '', 0)
  assert.equal(first.total, many.length)
  assert.equal(
    searchSessions(many, '', first.next).rows[0].id,
    'id-' + (104 - first.rows.length)
  )
})

class CodexFixture extends EventEmitter {
  calls = []
  busy = false
  async request(method, params) {
    this.calls.push({ method, params })
    const thread = {
      id: 'thread-A',
      name: '订单对象',
      cwd: '/work/a',
      status: { type: this.busy ? 'active' : 'idle' },
      updatedAt: 10
    }
    if (method === 'thread/list')
      return {
        data: [{ ...thread, id: params.cursor || 'first' }],
        nextCursor: params.cursor ? null : 'older'
      }
    if (method === 'thread/resume')
      return { thread, model: 'selected-model', modelProvider: 'my-provider' }
    if (method === 'thread/read') return { thread }
    if (method === 'turn/start') {
      this.emit('notification', 'item/agentMessage/delta', {
        threadId: thread.id,
        turnId: 'turn-1',
        itemId: 'item-1',
        delta: '答'
      })
      return { turn: { id: 'turn-1' } }
    }
    if (method === 'turn/interrupt') return {}
    throw Error(method)
  }
}

test('Codex searches beyond the first page, resumes the exact thread, and isolates browser turns', async (t) => {
  const rpc = new CodexFixture()
  assert.deepEqual(
    (await listCodex(rpc)).map((row) => row.id),
    ['first', 'older']
  )
  const bridge = await openCodex(rpc, 'thread-A')
  t.after(() => bridge.close())
  assert.deepEqual(
    rpc.calls.find((call) => call.method === 'thread/resume').params,
    { threadId: 'thread-A', excludeTurns: true }
  )
  const call = async (path, body) => {
    const res = await fetch('http://127.0.0.1:' + bridge.port + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + bridge.token,
        'Content-Type': 'application/json'
      },
      body: body && JSON.stringify(body)
    })
    return { status: res.status, data: await res.json() }
  }
  const req = {
    id: crypto.randomUUID(),
    question: '哪些字段？',
    ocrText: 'TEST-482'
  }
  rpc.busy = true
  assert.equal((await call('/question', req)).status, 409)
  rpc.busy = false
  assert.equal((await call('/question', req)).status, 202)
  assert.equal((await call('/question', req)).status, 200)
  assert.deepEqual(
    rpc.calls.filter((x) => x.method === 'turn/start').map((x) => x.params),
    [
      {
        threadId: 'thread-A',
        clientUserMessageId: req.id,
        input: [
          {
            type: 'text',
            text: '哪些字段？\n\n[IMAGE OCR TEXT]\nTEST-482',
            text_elements: []
          }
        ]
      }
    ]
  )
  const delta = {
    threadId: 'thread-A',
    turnId: 'turn-1',
    itemId: 'item-1',
    delta: '案'
  }
  rpc.emit('notification', 'item/agentMessage/delta', {
    ...delta,
    threadId: 'thread-B',
    delta: 'wrong'
  })
  rpc.emit('notification', 'item/agentMessage/delta', {
    ...delta,
    turnId: 'external',
    delta: 'wrong'
  })
  rpc.emit('notification', 'item/agentMessage/delta', delta)
  assert.equal((await call('/state')).data.turns[0].answer, '答案')
  assert.equal((await call('/cancel', { id: crypto.randomUUID() })).status, 409)
  assert.equal((await call('/cancel', { id: req.id })).status, 200)
  assert.deepEqual(rpc.calls.at(-1).params, {
    threadId: 'thread-A',
    turnId: 'turn-1'
  })
  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-A',
    turn: { id: 'turn-1', status: 'interrupted' }
  })
  assert.equal((await call('/state')).data.turns[0].status, 'cancelled')
  assert.equal((await call('/state')).data.model, 'selected-model')
})

test('a paused Pi terminal retains ownership of its session without publishing a usable token', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'eye-paused-'))
  const previous = process.env.AI_EYE_RUNTIME_DIR
  process.env.AI_EYE_RUNTIME_DIR = dir
  t.after(async () => {
    if (previous === undefined) delete process.env.AI_EYE_RUNTIME_DIR
    else process.env.AI_EYE_RUNTIME_DIR = previous
    await rm(dir, { recursive: true, force: true })
  })
  const { publishPi, livePiSessions } = await import('../pi/registry.ts')
  const { openPi } = await import('../host/pi.mjs')
  const clear = await publishPi({ port: 0 }, 'saved-id', '/work/original')
  const [row] = await livePiSessions()
  assert.equal(row?.availability, 'paused')
  assert.equal(row?.connection, undefined)
  await assert.rejects(
    openPi({ id: 'saved-id', project: '/work/original' }),
    /ai-eye/
  )
  await clear()
  assert.deepEqual(await livePiSessions(), [])
})
