import { homedir } from 'node:os'
import { join } from 'node:path'
import { listPiFiles, searchSessions } from './catalog.mjs'
import { connectCodex } from './codex-client.mjs'
import { listCodex, openCodex } from './codex.mjs'
import { openPi } from './pi.mjs'
import { livePiSessions } from '../pi/registry.ts'

export function sessionService() {
  const piCache = new Map()
  const catalogs = new Map()
  const opening = new Map()
  const owned = new Map()
  let codex
  let closed = false

  function client() {
    if (!codex) {
      const pending = connectCodex()
      codex = pending
      const forget = () => {
        if (codex !== pending) return
        codex = null
        catalogs.delete('codex')
        for (const [key, endpoint] of owned)
          if (key.startsWith('codex:')) {
            owned.delete(key)
            void endpoint.close()
          }
      }
      pending.then((rpc) => rpc.once('disconnect', forget), forget)
    }
    return codex
  }
  async function readCatalog(agent) {
    if (agent === 'codex') return listCodex(await client())
    const root =
      process.env.PI_CODING_AGENT_SESSION_DIR ||
      join(
        process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'),
        'sessions'
      )
    const [saved, live] = await Promise.all([
      listPiFiles(root, piCache),
      livePiSessions()
    ])
    const key = (row) => JSON.stringify([row.project, row.id])
    const merged = new Map(saved.map((row) => [key(row), row]))
    for (const session of live) {
      const record = merged.get(key(session))
      merged.set(key(session), {
        ...record,
        ...session,
        title: session.title || record?.title,
        updated: record?.updated || Date.now()
      })
    }
    return [...merged.values()]
  }
  function catalog(agent, refresh) {
    const entry = catalogs.get(agent)
    if (entry && (!entry.done || (!refresh && Date.now() - entry.at < 20000)))
      return entry.load
    const next = { at: Date.now(), done: false, load: readCatalog(agent) }
    catalogs.set(agent, next)
    next.load.then(
      () => {
        next.done = true
      },
      () => {
        if (catalogs.get(agent) === next) catalogs.delete(agent)
      }
    )
    return next.load
  }

  // Close only runtimes this host created, after all clients stop polling and the agent is idle.
  const cleanup = setInterval(async () => {
    for (const [key, endpoint] of owned) {
      try {
        const response = await fetch(
          'http://127.0.0.1:' + endpoint.port + '/session',
          {
            headers: { Authorization: 'Bearer ' + endpoint.token },
            redirect: 'error',
            signal: AbortSignal.timeout(3000)
          }
        )
        if (!response.ok) continue
        const { lastSeen, busy } = await response.json()
        if (busy || Date.now() - lastSeen < 15 * 60000) continue
        if (owned.get(key) === endpoint) {
          owned.delete(key)
          await endpoint.close()
        }
      } catch {
        /* A Pi child exit or RPC disconnect removes the endpoint. */
      }
    }
  }, 60000)
  cleanup.unref()

  async function handle({
    op,
    agent,
    query = '',
    offset = 0,
    id,
    project,
    refresh = false
  }) {
    if (!['pi', 'codex'].includes(agent) || !['list', 'open'].includes(op))
      throw Error('不支持的会话操作')
    if (
      typeof query !== 'string' ||
      query.length > 500 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw Error('无效的搜索条件')
    const rows = await catalog(agent, refresh === true)
    if (op === 'list') return searchSessions(rows, query, offset)
    const matching = rows.filter(
      (x) =>
        x.id === id &&
        (agent === 'codex' || project === undefined || x.project === project)
    )
    if (matching.length > 1) throw Error('存在同 ID 的会话，请按项目路径选择。')
    const row = matching[0]
    if (!row) throw Error('会话已移除或已归档，请刷新列表。')
    const key =
      agent === 'codex'
        ? 'codex:' + row.id
        : 'pi:' + JSON.stringify([row.project, row.id])
    if (!opening.has(key)) {
      const task = (async () => {
        let endpoint = owned.get(key)
        if (!endpoint) {
          endpoint =
            agent === 'pi'
              ? await openPi(row)
              : await openCodex(await client(), id)
          if (closed) {
            await endpoint.close?.()
            throw Error('连接器已关闭')
          }
          if (endpoint.close) {
            owned.set(key, endpoint)
            endpoint.child?.once('exit', () => {
              if (owned.get(key) === endpoint) owned.delete(key)
            })
          }
        }
        return {
          agent,
          sessionId: id,
          project: row.project,
          title: row.title || '',
          port: endpoint.port,
          token: endpoint.token
        }
      })()
      opening.set(key, task)
      task.then(
        () => opening.delete(key),
        () => opening.delete(key)
      )
    }
    return opening.get(key)
  }
  return {
    handle,
    async close() {
      closed = true
      clearInterval(cleanup)
      for (const e of owned.values()) await e.close()
      owned.clear()
      if (codex)
        await codex.then(
          (c) => c.close(),
          () => {}
        )
    }
  }
}
