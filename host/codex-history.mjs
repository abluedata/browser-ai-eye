import { historyPage, historyPageSize, historyTurn } from '../pi/history.ts'

function transcript(turn, items) {
  const rows = []
  let current
  const firstId = 'codex:' + turn.id
  for (const item of items) {
    if (item.type === 'userMessage') {
      current = historyTurn(
        rows.length ? firstId + ':' + item.id : firstId,
        item.content
      )
      if (item.clientId) current.clientId = item.clientId
      rows.push(current)
    } else if (
      (item.type === 'agentMessage' || item.type === 'plan') &&
      item.text &&
      !item.moderation?.moderated
    ) {
      if (!current) {
        current = historyTurn(firstId)
        rows.push(current)
      }
      current.answer = [current.answer, item.text].filter(Boolean).join('\n\n')
    }
  }
  if (current) {
    current.status =
      {
        inProgress: 'running',
        completed: 'done',
        interrupted: 'cancelled',
        failed: 'error'
      }[turn.status] || 'done'
    current.error = turn.error?.message || ''
  }
  return rows
}

export function codexHistory(rpc, threadId) {
  let legacy = false
  async function getItems(turn) {
    if (!turn.itemsView || turn.itemsView === 'full') return turn.items || []
    const items = []
    const seen = new Set()
    let cursor
    do {
      if (seen.has(cursor)) throw Error('Codex 未能继续读取该轮消息')
      seen.add(cursor)
      const page = await rpc.request('thread/items/list', {
        threadId,
        turnId: turn.id,
        cursor,
        limit: 100,
        sortDirection: 'asc',
        deferOutput: {}
      })
      for (const entry of page.data)
        if (entry.turnId === turn.id) items.push(entry.item)
      cursor = page.nextCursor
    } while (cursor)
    return items
  }
  return async function read(before) {
    let cursor = before
    const seen = new Set()
    while (!legacy) {
      if (seen.has(cursor)) throw Error('Codex 未能继续读取更早的对话')
      seen.add(cursor)
      let page
      try {
        page = await rpc.request('thread/turns/list', {
          threadId,
          cursor,
          limit: historyPageSize,
          sortDirection: 'desc',
          itemsView: 'full'
        })
      } catch (error) {
        if (
          error.code !== -32601 &&
          !/method not found|unknown (?:method|variant).*thread\/turns\/list/i.test(
            error.message
          )
        )
          throw error
        legacy = true
      }
      if (page) {
        const turns = []
        for (const turn of [...page.data].reverse())
          turns.push(...transcript(turn, await getItems(turn)))
        cursor = page.nextCursor || null
        if (turns.length || !cursor) return { turns, nextCursor: cursor }
      }
    }
    const { thread } = await rpc.request('thread/read', {
      threadId,
      includeTurns: true
    })
    if (thread.id !== threadId) throw Error('读取历史时会话已改变')
    const turns = []
    for (const turn of thread.turns)
      turns.push(...transcript(turn, await getItems(turn)))
    return historyPage(turns, before)
  }
}
