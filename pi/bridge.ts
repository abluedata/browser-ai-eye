import { fail, listenLocal, parseQuestion } from './http.ts'

import { historyPage, piTranscript } from './history.ts'

const maxTurns = 24

export async function startBridge({ context, send, providerName = (id) => id }) {
  const turns = []
  let active = null
  let startupTimer
  let liveText = ''
  let userEntry
  let transcriptLeaf
  let transcript
  let branchEpoch = 0

  // Pi fires message_end just before persisting the message. Resolve its native entry on the next event or read.
  function linkUserEntry() {
    if (!userEntry) return
    const manager = context().sessionManager
    const candidates = manager
      .getChildren(userEntry.parent)
      .filter(
        (child) => child.type === 'message' && child.message.role === 'user'
      )
    let entry = candidates.find((child) => child.message === userEntry.message)
    if (!entry && userEntry.message.timestamp != null) {
      const matches = candidates.filter(
        (child) => child.message.timestamp === userEntry.message.timestamp
      )
      if (matches.length === 1) entry = matches[0]
    }
    if (entry) {
      userEntry.turn.historyId = 'pi:' + entry.id
      userEntry = null
    }
  }

  function settle(status, error) {
    clearTimeout(startupTimer)
    if (!active) return
    if (liveText)
      active.answer = [active.answer, liveText].filter(Boolean).join('\n\n')
    if (error) active.error = error
    active.status = status
    active.activity = ''
    active = null
    liveText = ''
  }

  function event(e) {
    if (e.type === 'session_tree') {
      if (e.oldLeafId !== e.newLeafId) {
        branchEpoch++
        userEntry = null
        transcript = undefined
      }
      return
    }
    linkUserEntry()
    if (!active) return
    if (
      e.type === 'message_end' &&
      e.message.role === 'user' &&
      !active.historyId &&
      !userEntry &&
      context().sessionManager
    ) {
      userEntry = {
        turn: active,
        message: e.message,
        parent: context().sessionManager.getLeafId()
      }
    }
    if (e.type === 'agent_start') clearTimeout(startupTimer)
    if (e.type === 'tool_execution_start') active.activity = e.toolName
    if (e.type === 'tool_execution_end') active.activity = ''
    if (
      e.type === 'message_update' &&
      e.assistantMessageEvent?.type === 'text_delta'
    ) {
      liveText = (liveText + e.assistantMessageEvent.delta).slice(-100000)
    }
    if (e.type === 'message_end' && e.message.role === 'assistant') {
      const text = e.message.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('')
      active.answer = [active.answer, text]
        .filter(Boolean)
        .join('\n\n')
        .slice(-100000)
      liveText = ''
      active.error =
        e.message.stopReason === 'error'
          ? e.message.errorMessage || 'Pi 推理失败'
          : ''
    }
    if (e.type === 'agent_settled')
      settle(e.aborted ? 'cancelled' : active.error ? 'error' : 'done')
  }

  function checkAvailable() {
    const ctx = context()
    if (active || !ctx.isIdle() || ctx.hasPendingMessages())
      fail(409, 'Pi 正在处理其他消息，请稍后发送')
    if (!ctx.model) fail(422, '请在 Pi 终端选择模型，或在侧栏配置供应商后新建会话')
  }

  function ask(body) {
    const { id, question, text, hasOcr } = parseQuestion(body)
    if (turns.some((t) => t.id === id)) return 200
    checkAvailable()
    linkUserEntry()
    userEntry = null
    active = {
      id,
      branchEpoch,
      question,
      image: hasOcr,
      imageMode: hasOcr ? 'ocr' : null,
      answer: '',
      status: 'running',
      activity: '',
      error: ''
    }
    turns.push(active)
    if (turns.length > maxTurns) turns.shift()
    startupTimer = setTimeout(
      () => settle('error', 'Pi 未开始处理，请查看当前终端'),
      30000
    )
    startupTimer.unref()
    try {
      send([{ type: 'text', text }])
    } catch (error) {
      settle('error', error.message)
    }
    return 202
  }

  function info() {
    const ctx = context()
    return {
      agent: 'pi',
      busy: !!active || !ctx.isIdle() || ctx.hasPendingMessages(),
      sessionId: ctx.sessionManager?.getSessionId() || '',
      title: ctx.sessionManager?.getSessionName() || '',
      project: ctx.cwd
    }
  }

  const endpoint = await listenLocal({
    info,
    history(before) {
      linkUserEntry()
      const manager = context().sessionManager
      const leaf = manager?.getLeafId()
      if (!transcript || leaf !== transcriptLeaf) {
        transcript = piTranscript(manager?.getBranch() || [])
        transcriptLeaf = leaf
      }
      return historyPage(transcript, before)
    },
    state() {
      linkUserEntry()
      const ctx = context()
      return {
        ...info(),
        model: ctx.model?.id || '',
        provider: providerName(ctx.model?.provider || ''),
        imageMode: ctx.model ? 'ocr' : null,
        acceptsOcrText: true,
        historyVersion: ctx.sessionManager?.getLeafId() ?? 'empty',
        historyEpoch: branchEpoch,
        turns: turns
          .filter((t) => t.branchEpoch === branchEpoch)
          .map((t) =>
            t === active && liveText
              ? {
                  ...t,
                  answer: [t.answer, liveText].filter(Boolean).join('\n\n')
                }
              : t
          )
      }
    },
    question: ask,
    cancel({ id }) {
      if (!active || id !== active.id) fail(409, '该提问已结束')
      context().abort()
    }
  })
  return {
    ...endpoint,
    event,
    get active() {
      return !!active
    },
    async close() {
      clearTimeout(startupTimer)
      await endpoint.close()
    }
  }
}
