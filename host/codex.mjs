import { fail, listenLocal, parseQuestion } from '../pi/http.ts'

import { codexHistory } from './codex-history.mjs'

export async function listCodex(rpc) {
  const rows = new Map()
  let cursor
  do {
    const page = await rpc.request('thread/list', {
      cursor,
      limit: 100,
      sortKey: 'updated_at',
      sourceKinds: ['cli', 'vscode', 'appServer', 'exec', 'unknown']
    })
    for (const thread of page.data)
      rows.set(thread.id, {
        id: thread.id,
        title: thread.name || thread.preview?.slice(0, 160),
        project: thread.cwd,
        updated: thread.updatedAt * 1000,
        live: ['idle', 'active'].includes(thread.status?.type)
      })
    cursor = page.nextCursor
  } while (cursor)
  return [...rows.values()]
}

export async function openCodex(rpc, threadId) {
  let externalBusy = false
  let active = null
  let disconnected = false
  let meta
  let historyVersion = 0
  const turns = []
  const pending = new Map()
  const early = []
  function notify(method, p) {
    if (p.threadId !== threadId) return
    if (
      method === 'turn/started' ||
      method === 'turn/completed' ||
      method === 'thread/compacted' ||
      (method === 'item/completed' &&
        ['userMessage', 'agentMessage', 'plan'].includes(p.item?.type))
    )
      historyVersion++
    if (meta && method === 'thread/name/updated')
      meta.title = p.threadName || ''
    if (meta && method === 'thread/settings/updated') {
      const settings = p.threadSettings
      Object.assign(meta, {
        model: settings.model,
        provider: settings.modelProvider,
        project: settings.cwd
      })
    }
    if (method === 'thread/status/changed') {
      externalBusy = p.status.type === 'active'
      if (active && p.status.activeFlags?.length)
        active.row.activity = '等待 Codex 客户端确认'
      return
    }
    if (
      !active ||
      ![
        'item/agentMessage/delta',
        'item/started',
        'item/completed',
        'turn/completed'
      ].includes(method)
    )
      return
    const turnId = p.turnId || p.turn?.id
    if (!turnId) return
    if (!active.turnId) {
      early.push([method, p])
      return
    }
    if (turnId !== active.turnId) return
    const { row, answers } = active
    if (
      method === 'item/agentMessage/delta' ||
      (method === 'item/completed' && p.item?.type === 'agentMessage')
    ) {
      if (p.item) answers.set(p.item.id, (p.item.text || '').slice(-100000))
      else
        answers.set(
          p.itemId,
          ((answers.get(p.itemId) || '') + p.delta).slice(-100000)
        )
      row.answer = [...answers.values()].join('\n\n').slice(-100000)
    }
    if (
      method === 'item/started' &&
      !['agentMessage', 'userMessage', 'reasoning'].includes(p.item.type)
    )
      row.activity = p.item.tool || p.item.type
    if (method === 'item/completed') row.activity = ''
    if (method === 'turn/completed') {
      row.status =
        { completed: 'done', interrupted: 'cancelled', failed: 'error' }[
          p.turn.status
        ] || 'error'
      row.error = p.turn.error?.message || ''
      row.activity = ''
      active = null
    }
  }
  function lost() {
    disconnected = true
    if (active) {
      Object.assign(active.row, {
        status: 'error',
        activity: '',
        error: 'Codex 已断开，请重新选择会话检查回答。'
      })
      active = null
    }
  }
  rpc.on('notification', notify)
  rpc.on('disconnect', lost)
  const dispose = () => {
    rpc.off('notification', notify)
    rpc.off('disconnect', lost)
  }
  try {
    const resumed = await rpc.request('thread/resume', {
      threadId,
      excludeTurns: true
    })
    if (resumed.thread.id !== threadId) throw Error('Codex 返回了不同的会话')
    externalBusy = resumed.thread.status?.type === 'active'
    meta = {
      agent: 'codex',
      sessionId: threadId,
      title: resumed.thread.name || resumed.thread.preview?.slice(0, 160) || '',
      project: resumed.cwd || resumed.thread.cwd,
      model: resumed.model,
      provider: resumed.modelProvider,
      acceptsOcrText: true,
      imageMode: 'ocr'
    }
    async function start(parsed) {
      const { thread } = await rpc
        .request('thread/read', { threadId, includeTurns: false })
        .catch((error) => fail(503, error.message))
      if (thread.status?.type === 'active')
        fail(409, 'Codex 正在处理其他消息，请稍后发送。')
      const { id, question, hasOcr, text } = parsed
      const row = {
        id,
        question,
        image: hasOcr,
        imageMode: hasOcr ? 'ocr' : null,
        status: 'running',
        activity: '',
        answer: '',
        error: ''
      }
      const work = { row, answers: new Map(), turnId: null }
      active = work
      turns.push(row)
      if (turns.length > 24) turns.shift()
      try {
        const { turn } = await rpc.request('turn/start', {
          threadId,
          clientUserMessageId: id,
          input: [{ type: 'text', text, text_elements: [] }]
        })
        work.turnId = turn.id
        row.historyId = 'codex:' + turn.id
        for (const args of early.splice(0)) notify(...args)
      } catch (e) {
        early.length = 0
        Object.assign(row, { status: 'error', error: e.message, activity: '' })
        active = null
      }
      return 202
    }
    const endpoint = await listenLocal({
      history: codexHistory(rpc, threadId),
      info: () => ({
        ...meta,
        busy: !!active || pending.size > 0 || externalBusy
      }),
      state: () => {
        if (disconnected) fail(503, '本机 Codex 服务已断开，请重新选择会话。')
        return {
          ...meta,
          historyVersion,
          busy: !!active || pending.size > 0 || externalBusy,
          turns
        }
      },
      async question(body) {
        const parsed = parseQuestion(body)
        if (pending.has(parsed.id)) {
          await pending.get(parsed.id)
          return 200
        }
        if (turns.some((t) => t.id === parsed.id)) return 200
        if (disconnected) fail(503, 'Codex 已断开，请重新选择会话。')
        if (active || pending.size || externalBusy)
          fail(409, 'Codex 正在处理其他消息，请稍后发送。')
        const starting = start(parsed)
        pending.set(parsed.id, starting)
        try {
          return await starting
        } finally {
          pending.delete(parsed.id)
        }
      },
      async cancel({ id }) {
        if (!active?.turnId || active.row.id !== id)
          fail(409, '该提问已结束或尚未开始')
        try {
          await rpc.request('turn/interrupt', {
            threadId,
            turnId: active.turnId
          })
        } catch (e) {
          fail(409, e.message)
        }
      }
    })
    return {
      ...endpoint,
      close: async () => {
        dispose()
        await endpoint.close()
      }
    }
  } catch (e) {
    dispose()
    throw e
  }
}
