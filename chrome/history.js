// Each panel owns a read-only view of its selected session. Connection identity discards late responses.
export function createHistory({ fetchPage, changed }) {
  let target,
    epoch,
    wanted,
    synced,
    pending,
    failed,
    rows = [],
    before = null
  const persisted = new Set()

  function reset() {
    target = epoch = wanted = synced = pending = failed = undefined
    rows = []
    before = null
    persisted.clear()
  }

  async function load(older) {
    if (!target || wanted == null || pending) return
    const request = { target, version: wanted, cursor: older ? before : null }
    pending = request
    failed = undefined
    changed()
    try {
      const page = await fetchPage(request.target, request.cursor)
      if (pending !== request) return
      if (older) {
        const ids = new Set(rows.map((row) => row.id))
        rows = [...page.turns.filter((row) => !ids.has(row.id)), ...rows]
        before = page.nextCursor
      } else {
        // Keep the earlier pages a reader has opened if the latest page still overlaps.
        const overlap =
          page.nextCursor && page.turns.length
            ? rows.findIndex((row) => row.id === page.turns[0].id)
            : -1
        if (overlap > 0) rows = [...rows.slice(0, overlap), ...page.turns]
        else {
          rows = page.turns
          before = page.nextCursor
        }
        synced = request.version
      }
      for (const turn of page.turns) persisted.add(turn.id)
      pending = undefined
      changed(older ? 'prepend' : 'restore')
      if (synced !== wanted) void load(false)
    } catch (error) {
      if (pending !== request) return
      pending = undefined
      // A removed cursor (e.g. after switching Pi branches) requires a fresh first page.
      if (older && error.status === 409) {
        rows = []
        before = null
        synced = undefined
        persisted.clear()
      }
      failed = {
        older: older && error.status !== 409,
        message: error.message || '无法读取历史对话'
      }
      changed()
    }
  }

  return {
    reset,
    sync(connection, version, branchEpoch) {
      if (connection !== target || epoch !== branchEpoch) {
        reset()
        target = connection
        epoch = branchEpoch
      }
      if (version !== wanted && failed && !failed.older) failed = undefined
      wanted = version
      if (version != null && synced !== wanted && !pending && !failed)
        void load(false)
    },
    more() {
      if (failed) void load(failed.older)
      else if (before) void load(true)
    },
    controls() {
      if (!target) return {}
      if (wanted == null)
        return {
          note:
            target.agent === 'codex'
              ? '重新加载 AI Eye 并重新连接，可读取 Codex 历史。'
              : '在原 Pi 中执行 /reload 并重新连接，可读取历史对话。'
        }
      if (failed)
        return { note: '读取历史失败：' + failed.message, action: '重试读取' }
      if (pending?.cursor) return { action: '正在加载…', busy: true }
      if (pending && synced == null) return { note: '正在读取历史对话…' }
      return before ? { action: '加载更早的对话' } : {}
    },
    get waiting() {
      return wanted != null && synced == null
    },
    visible(live) {
      if (synced == null) return live
      const byNativeId = new Map(live.map((turn) => [turn.historyId, turn]))
      const byRequest = new Map(live.map((turn) => [turn.id, turn]))
      const matched = new Set()
      const result = rows.map((stored) => {
        const local =
          byNativeId.get(stored.id) || byRequest.get(stored.clientId)
        if (!local) return stored
        matched.add(local.id)
        const streaming =
          local.status === 'running' ||
          stored.status === 'running' ||
          synced !== wanted
        return {
          ...stored,
          id: local.id,
          answer: streaming ? local.answer || stored.answer : stored.answer,
          status: streaming ? local.status : stored.status,
          activity: local.activity,
          error: streaming ? local.error || stored.error : stored.error
        }
      })
      for (const turn of live) {
        if (matched.has(turn.id)) continue
        // An older, already-persisted turn belongs on its original page. Only new or unpersisted work goes at the tail.
        if (
          !turn.historyId ||
          turn.status === 'running' ||
          (synced !== wanted &&
            !persisted.has(turn.historyId) &&
            turn === live.at(-1))
        )
          result.push(turn)
      }
      return result
    }
  }
}
