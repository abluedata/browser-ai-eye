// Clicking the toolbar action grants activeTab for this tab.
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error)
})

// A single native host per browser profile keeps selected runtimes alive across panel reloads.
let host
const requests = new Map()
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('panel.html') ||
    message?.type !== 'session-picker' ||
    (!['list', 'open'].includes(message.op) &&
      !(message.agent === 'pi' &&
        ['options', 'save-provider', 'create'].includes(message.op)))
  )
    return
  if (!host) {
    host = chrome.runtime.connectNative('local.ai_eye.sessions')
    host.onMessage.addListener((result) => {
      const pending = requests.get(result.requestId)
      if (pending) {
        requests.delete(result.requestId)
        pending(result)
      }
    })
    host.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || ''
      const missing = /not found|forbidden|failed to start/i.test(reason)
      for (const pending of requests.values())
        pending({
          error: missing
            ? '请先安装本机会话连接器，然后点刷新。'
            : '本机会话连接器已断开，请点刷新。',
          hostUnavailable: true
        })
      requests.clear()
      host = null
    })
  }
  const requestId = crypto.randomUUID()
  requests.set(requestId, respond)
  try {
    host.postMessage({
      op: message.op,
      agent: message.agent,
      query: message.query,
      offset: message.offset,
      refresh: message.refresh,
      id: message.id,
      project: message.project,
      provider: message.provider,
      providerId: message.providerId,
      requestId
    })
  } catch {
    requests.delete(requestId)
    respond({ error: '连接器已断开，请点刷新。', hostUnavailable: true })
  }
  return true
})

chrome.windows.onRemoved.addListener((windowId) => {
  void chrome.storage.session.remove('aiEyePair:' + windowId)
})
