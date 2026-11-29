import { createHistory } from './history.js'
import { createPicker } from './picker.js'
import { readScreenshot } from './ocr.js'
import { panelShortcut } from './keyboard.js'
import {
  formatProjectName,
  normalizeFontSize,
  parseAnswerBlocks,
  parsePair,
  shortcutHints
} from './format.js'

const $ = (id) => document.getElementById(id)
const legacyPairKey = 'aiEyePair'
const panelWindow = await chrome.windows?.getCurrent().catch(() => null)
const key = Number.isInteger(panelWindow?.id)
  ? legacyPairKey + ':' + panelWindow.id
  : legacyPairKey
const fontSizeKey = 'aiEyeFontSize'
const fontLabels = {
  sm: '小（13px）',
  md: '标准（15px）',
  lg: '大（17px）'
}
const platformString =
  navigator.userAgentData?.platform ||
  navigator.platform ||
  navigator.userAgent ||
  ''
const isMac = /mac/i.test(platformString)
const isWindows = /windows|win32|win64/i.test(platformString)
const hints = shortcutHints(isMac, isWindows)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

let pair = null
let state = null
let timer
let sending = false
let recognizing = false
let capturing = false
let stopping = false
let authExpired = false
let picturePending = false
let errorSource = ''
let pendingSubmission = null

let original = ''
let picture = ''
let pictureNeedsReplacement = false
let pictureSeq = 0
let removedShot = null
let undoTimer = null
let disconnectTimer = null
let retry = null
let drag = null
let pollNumber = 0
let silentSync = true
let emptyNode = null

const turnNodes = new Map()
const historyView = createHistory({
  fetchPage(connection, before) {
    return api(
      connection,
      '/history' + (before ? '?' + new URLSearchParams({ before }) : '')
    )
  },
  changed(mode) {
    if (mode && state) renderThread(mode)
    else updateHistoryControls()
  }
})
$('history-more').onclick = () => historyView.more()

function updateHistoryControls() {
  const { note, action, busy } = historyView.controls()
  const button = $('history-more')
  if (!action && document.activeElement === button)
    $('thread').focus({ preventScroll: true })
  $('history-tools').hidden = !note && !action
  $('history-note').textContent = note || ''
  button.hidden = !action
  button.setAttribute('aria-disabled', String(!!busy))
  if (action) button.textContent = action
}

const drafts = new Map()
const agentName = (connection = pair) =>
  connection?.agent === 'codex' ? 'Codex' : 'Pi'
function identity(target) {
  if (!target) return null
  if (target.agent === 'codex') return 'codex:' + target.sessionId
  return target.sessionId
    ? 'pi:' + JSON.stringify([target.project, target.sessionId])
    : target.port + '.' + target.token
}
const picker = createPicker({
  current: () => pair,
  connect: activate,
  back() {
    if (!pair) return
    picker.reset()
    $('setup').hidden = true
    $('workspace').hidden = false
    $('question').focus()
    autoResizeQuestion()
    void poll()
  }
})

function openPicker() {
  if (sending || capturing || picturePending || stopping) return
  cancelDisconnectConfirm()
  $('workspace').hidden = true
  $('setup').hidden = false
  $('pair-code').value = ''
  $('pair-error').textContent = ''
  picker.show()
}
$('switch-session').onclick = openPicker
const reselectSession = { label: '重新选择会话', onClick: openPicker }

async function activate(connection) {
  const data = await api(connection, '/state')
  if (
    connection.sessionId &&
    (data.sessionId !== connection.sessionId ||
      data.agent !== connection.agent ||
      (connection.agent === 'pi' &&
        connection.project &&
        data.project !== connection.project))
  )
    throw Error('所选会话已经改变，请刷新后重新选择。')
  const next = {
    ...connection,
    project: data.project,
    agent: data.agent || connection.agent || 'pi',
    sessionId: data.sessionId || '',
    title: data.title || connection.title || ''
  }
  await chrome.storage.session.set({ [key]: next })
  const previous = identity(pair)
  const different = previous && previous !== identity(next)
  const oldStyleRepair =
    pair &&
    !pair.sessionId &&
    authExpired &&
    !connection.agent &&
    pair.project === next.project &&
    next.agent === 'pi'
  if (different && !oldStyleRepair) {
    if ($('question').value || picture || pendingSubmission) {
      drafts.set(previous, {
        question: $('question').value,
        picture,
        original,
        pictureNeedsReplacement,
        retry,
        pendingSubmission
      })
    } else drafts.delete(previous)
  }
  clearTimeout(timer)
  pollNumber++
  state = null
  pair = next
  if (different) {
    resetThreadDom()
    clearUndoBanner()
    if (!oldStyleRepair) {
      const draft = drafts.get(identity(next))
      drafts.delete(identity(next))
      $('question').value = draft?.question || ''
      original = draft?.original || ''
      await setPicture(draft?.picture || '', {
        keepOriginal: true,
        needsReplacement: draft?.pictureNeedsReplacement ?? false
      })
      retry = draft?.retry || null
      pendingSubmission = draft?.pendingSubmission || null
    }
  }
  setError('')
  $('pair-code').value = ''
  $('pair-error').textContent = ''
  picker.reset()
  showChat(next)
  display(data)
  void poll()
}

function playOnce(el, cls) {
  if (!el || reducedMotion.matches) return
  el.classList.remove(cls)
  void el.offsetWidth
  el.classList.add(cls)
  el.addEventListener('animationend', () => el.classList.remove(cls), {
    once: true
  })
}

function announce(text) {
  const region = $('live-status')
  if (!region || !text) return
  if (region.textContent === text) region.textContent = ''
  region.textContent = text
}

function applyShortcutCopy() {
  $('switch-session').title = `选择本机会话（${hints.search}）`
  $('switch-session').setAttribute('aria-keyshortcuts', hints.searchKey)
  $('session-search').setAttribute('aria-keyshortcuts', hints.searchKey)
  $('capture').title = `截取当前页（${hints.capture}）`
  $('capture').setAttribute('aria-keyshortcuts', hints.captureKey)
  $('stop').title = `停止回答（${hints.stop}）`
  $('stop').setAttribute('aria-keyshortcuts', 'Escape')
  updateHint()
}

function autoResizeQuestion() {
  const el = $('question')
  el.style.height = 'auto'
  const maxHeight = Math.max(84, Math.round(window.innerHeight * 0.26))
  el.style.height = Math.min(el.scrollHeight, maxHeight) + 'px'
}

function isNearBottom(thread) {
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 44
}

function updateJumpButton() {
  const thread = $('thread')
  const jump = $('jump-bottom')
  if (!state || !turnNodes.size || isNearBottom(thread)) {
    jump.hidden = true
    return
  }
  const wasHidden = jump.hidden
  const hasRunning = state.turns.some((t) => t.status === 'running')
  jump.textContent = hasRunning ? '新回答 ↓' : '回到底部 ↓'
  jump.hidden = false
  if (wasHidden) playOnce(jump, 'pill-enter')
}

function status(text, online, { busy = false, warn = false } = {}) {
  const el = $('connection')
  if (el.textContent !== text) {
    el.textContent = text
    playOnce(el, 'micro-fade')
  }
  el.classList.toggle('on', !!online)
  el.classList.toggle('busy', !!busy)
  el.classList.toggle('warn', !!warn)
}

function configureErrorAction(btn, spec) {
  if (spec) {
    btn.textContent = spec.label
    btn.onclick = spec.onClick
    btn.hidden = false
  } else {
    btn.hidden = true
    btn.onclick = null
  }
}

function setError(
  text,
  { source = 'general', action = null, altAction = null } = {}
) {
  const bar = $('error-bar')
  const errEl = $('error')
  if (!text) {
    errorSource = ''
    errEl.textContent = ''
    configureErrorAction($('error-action'), null)
    configureErrorAction($('error-action-alt'), null)
    bar.hidden = true
    return
  }
  errorSource = source
  errEl.textContent = text
  configureErrorAction($('error-action'), action)
  configureErrorAction($('error-action-alt'), altAction)
  const wasHidden = bar.hidden
  bar.hidden = false
  if (wasHidden) playOnce(bar, 'notice-enter')
}

function cancelDisconnectConfirm() {
  clearTimeout(disconnectTimer)
  disconnectTimer = null
  const btn = $('disconnect')
  if (btn.classList.contains('confirming')) {
    btn.classList.remove('confirming')
    btn.textContent = '断开'
  }
}

function updateHint() {
  const active = state?.turns.find((t) => t.status === 'running')
  if (picturePending) {
    $('composer-hint').textContent = '正在处理截图，完成后即可发送…'
  } else if (recognizing) {
    $('composer-hint').textContent =
      '正在浏览器中识字，完成后交给' + agentName() + '…'
  } else if (pictureNeedsReplacement) {
    $('composer-hint').textContent = '请重新截图、粘贴新图或移除上一张截图后发送'
  } else if (state?.imageMode === null) {
    $('composer-hint').textContent = '请在 Pi 终端选择模型，或在侧栏配置供应商后新建会话'
  } else if (state?.busy && !active && !sending) {
    $('composer-hint').textContent = agentName() + ' 正在处理任务，完成后可发送'
  } else {
    $('composer-hint').textContent =
      `${hints.send} 发送 · ${hints.newline} 换行 · ${hints.captureCompact} 截图`
  }
}

function buttons() {
  const active = state?.turns.find((t) => t.status === 'running')
  if (!active) stopping = false
  $('stop').hidden = !active
  $('stop').disabled = !active || stopping
  $('stop').textContent = stopping ? '正在停止…' : '停止'

  $('send').disabled =
    !state ||
    state.busy ||
    sending ||
    capturing ||
    picturePending ||
    pictureNeedsReplacement ||
    state.imageMode === null ||
    !$('question').value.trim()
  $('send').textContent = recognizing
    ? '正在浏览器中识字…'
    : sending
      ? '发送中…'
      : '发送 ↑'

  $('switch-session').disabled =
    sending || capturing || picturePending || stopping
  $('capture').disabled = capturing || sending || picturePending
  $('capture-label').textContent = capturing ? '截取中…' : '截取当前页'
  $('ocr-language').disabled = sending
  updateHint()
}

async function api(connection, path, body) {
  const options = {
    method: body ? 'POST' : 'GET',
    credentials: 'omit',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + connection.token },
    signal: AbortSignal.timeout(path.startsWith('/history') ? 45000 : 6000)
  }
  if (body) {
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  let response
  try {
    response = await fetch(
      'http://127.0.0.1:' + connection.port + path,
      options
    )
  } catch {
    throw Object.assign(
      new Error(
        '连接不到' + agentName(connection) + ' 会话。请在会话列表中重新选择。'
      ),
      { network: true }
    )
  }
  let data = {}
  try {
    data = await response.json()
  } catch {
    data = {}
  }
  if (!response.ok) {
    throw Object.assign(
      new Error(data.error || agentName(connection) + ' 请求失败'),
      {
        status: response.status
      }
    )
  }
  return data
}

function formatTurnStatus(turn) {
  return [agentName(), formatTurnStateBadge(turn)].filter(Boolean).join(' · ')
}

function formatTurnStateBadge(turn) {
  if (turn.activity) return '正在调用 ' + turn.activity
  return (
    {
      running: '正在思考…',
      cancelled: '已停止',
      error: '出错',
      done: ''
    }[turn.status] || ''
  )
}

function terminalStatusAnnouncement(statusValue) {
  if (statusValue === 'done') return agentName() + ' 已完成回答'
  if (statusValue === 'cancelled') return '已停止本轮回答'
  if (statusValue === 'error') return '本轮回答出错'
  return ''
}

function getTextOffset(root, targetNode, targetOffset) {
  const range = document.createRange()
  range.selectNodeContents(root)
  range.setEnd(targetNode, targetOffset)
  return range.toString().length
}

function locateTextOffset(root, offset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let remaining = Math.max(0, offset)
  let node
  let lastNode = null
  while ((node = walker.nextNode())) {
    lastNode = node
    if (remaining <= node.length) return { node, offset: remaining }
    remaining -= node.length
  }
  if (lastNode) return { node: lastNode, offset: lastNode.length }
  return { node: root, offset: root.childNodes.length }
}

function preserveSelectionAround(oldEl, replaceFn) {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    return replaceFn()
  }
  const range = sel.getRangeAt(0)
  const startInside = oldEl.contains(range.startContainer)
  const endInside = oldEl.contains(range.endContainer)
  if (!startInside && !endInside) {
    return replaceFn()
  }
  const startOff = startInside
    ? getTextOffset(oldEl, range.startContainer, range.startOffset)
    : null
  const endOff = endInside
    ? getTextOffset(oldEl, range.endContainer, range.endOffset)
    : null
  const anchorWasStart =
    sel.anchorNode === range.startContainer &&
    sel.anchorOffset === range.startOffset
  const newEl = replaceFn()
  if (!newEl) return newEl
  const nextRange = document.createRange()
  const s =
    startOff !== null
      ? locateTextOffset(newEl, startOff)
      : { node: range.startContainer, offset: range.startOffset }
  const e =
    endOff !== null
      ? locateTextOffset(newEl, endOff)
      : { node: range.endContainer, offset: range.endOffset }
  nextRange.setStart(s.node, s.offset)
  nextRange.setEnd(e.node, e.offset)
  sel.removeAllRanges()
  if (anchorWasStart) {
    sel.addRange(nextRange)
  } else {
    sel.setBaseAndExtent(e.node, e.offset, s.node, s.offset)
  }
  return newEl
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const prevFocus = document.activeElement
    const sel = window.getSelection()
    const savedRanges = []
    if (sel) {
      for (let i = 0; i < sel.rangeCount; i++) {
        savedRanges.push(sel.getRangeAt(i).cloneRange())
      }
    }
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    let copied = false
    try {
      document.body.append(ta)
      ta.select()
      copied = document.execCommand('copy')
    } catch {
      copied = false
    } finally {
      ta.remove()
      if (sel) {
        sel.removeAllRanges()
        for (const r of savedRanges) sel.addRange(r)
      }
      if (prevFocus && typeof prevFocus.focus === 'function') {
        prevFocus.focus({ preventScroll: true })
      }
    }
    return copied
  }
}

function createCodeBlockNode(block) {
  const wrap = document.createElement('div')
  wrap.className = 'code-block'

  const head = document.createElement('div')
  head.className = 'code-head'

  const langEl = document.createElement('span')
  langEl.className = 'code-lang'
  langEl.textContent = block.lang || '代码'

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'quiet copy-btn'
  copyBtn.textContent = '复制'

  const stateObj = {
    ...block,
    el: wrap,
    langEl,
    codeEl: null,
    copyText: block.text
  }

  copyBtn.onclick = async () => {
    const ok = await copyText(stateObj.copyText)
    copyBtn.textContent = ok ? '✓ 已复制' : '复制失败'
    copyBtn.classList.toggle('copied', ok)
    playOnce(copyBtn, 'micro-fade')
    announce(ok ? '已复制代码块' : '复制代码失败，请手动选中复制')
    clearTimeout(copyBtn._timer)
    copyBtn._timer = setTimeout(() => {
      copyBtn.textContent = '复制'
      copyBtn.classList.remove('copied')
    }, 1600)
  }

  head.append(langEl, copyBtn)

  const pre = document.createElement('pre')
  const codeEl = document.createElement('code')
  codeEl.append(document.createTextNode(block.text))
  pre.append(codeEl)
  wrap.append(head, pre)

  stateObj.codeEl = codeEl
  return stateObj
}

function createParagraphNode(block) {
  const p = document.createElement('p')
  p.className = 'answer-p'
  for (const span of block.spans) {
    if (span.type === 'code') {
      const code = document.createElement('code')
      code.textContent = span.value
      p.append(code)
    } else {
      p.append(document.createTextNode(span.value))
    }
  }
  return { ...block, el: p }
}

function renderBlockState(block) {
  return block.type === 'code'
    ? createCodeBlockNode(block)
    : createParagraphNode(block)
}

function patchAnswerBlocks(entry, answerText) {
  const nextBlocks = parseAnswerBlocks(answerText)
  const prevBlocks = entry.blocks
  const container = entry.answerEl

  if (!nextBlocks.length) {
    container.hidden = true
    if (prevBlocks.length) {
      container.replaceChildren()
      entry.blocks = []
    }
    return
  }

  container.hidden = false

  while (prevBlocks.length > nextBlocks.length) {
    const dropped = prevBlocks.pop()
    dropped.el?.remove()
  }

  for (let i = 0; i < nextBlocks.length; i++) {
    const next = nextBlocks[i]
    const prev = prevBlocks[i]
    if (prev && prev.raw === next.raw) continue

    if (prev && prev.type === 'code' && next.type === 'code' && prev.el) {
      const nextLang = next.lang || '代码'
      if (prev.langEl.textContent !== nextLang)
        prev.langEl.textContent = nextLang
      if (prev.copyText !== next.text) {
        const textNode = prev.codeEl.firstChild
        if (
          textNode?.nodeType === Node.TEXT_NODE &&
          next.text.startsWith(prev.copyText)
        ) {
          textNode.appendData(next.text.slice(prev.copyText.length))
        } else if (textNode?.nodeType === Node.TEXT_NODE) {
          preserveSelectionAround(prev.el, () => {
            textNode.data = next.text
            return prev.el
          })
        } else {
          prev.codeEl.textContent = next.text
        }
      }
      prev.copyText = next.text
      prev.raw = next.raw
      prev.closed = next.closed
      continue
    }

    if (
      prev &&
      prev.type === 'paragraph' &&
      next.type === 'paragraph' &&
      prev.spans.length === next.spans.length &&
      prev.el?.childNodes.length === next.spans.length
    ) {
      const last = next.spans.length - 1
      const prefixMatches = prev.spans
        .slice(0, last)
        .every(
          (s, idx) =>
            s.type === next.spans[idx].type && s.value === next.spans[idx].value
        )
      if (
        prefixMatches &&
        prev.spans[last]?.type === 'text' &&
        next.spans[last]?.type === 'text' &&
        prev.el.childNodes[last]?.nodeType === Node.TEXT_NODE
      ) {
        const textNode = prev.el.childNodes[last]
        const prevVal = prev.spans[last].value
        const nextVal = next.spans[last].value
        if (nextVal.startsWith(prevVal)) {
          textNode.appendData(nextVal.slice(prevVal.length))
        } else {
          preserveSelectionAround(prev.el, () => {
            textNode.data = nextVal
            return prev.el
          })
        }
        prev.spans = next.spans
        prev.raw = next.raw
        continue
      }
    }

    const rendered = renderBlockState(next)
    if (prev?.el) {
      preserveSelectionAround(prev.el, () => {
        prev.el.replaceWith(rendered.el)
        return rendered.el
      })
    } else {
      container.append(rendered.el)
    }
    prevBlocks[i] = rendered
  }
}

function applyTurnStatusClass(statusEl, statusValue) {
  statusEl.className = 'turn-status is-' + (statusValue || 'done')
}

function createTurnEntry(turn) {
  const article = document.createElement('article')
  article.dataset.turnId = turn.id

  const askGroup = document.createElement('div')
  askGroup.className = 'ask-group'

  const tagEl = document.createElement('span')
  tagEl.className = 'ask-tag'
  tagEl.hidden = true

  const askEl = document.createElement('p')
  askEl.className = 'ask'
  const srPrefix = document.createElement('span')
  srPrefix.className = 'sr'
  srPrefix.textContent = '你的提问：'
  const qEl = document.createTextNode('')
  askEl.append(srPrefix, qEl)

  const ocr = document.createElement('details')
  ocr.className = 'history-ocr'
  ocr.hidden = true
  const summary = document.createElement('summary')
  summary.textContent = '截图识别文字'
  const ocrBody = document.createElement('pre')
  ocr.append(summary, ocrBody)
  askGroup.append(tagEl, askEl, ocr)

  const replyGroup = document.createElement('div')
  replyGroup.className = 'reply-group'

  const statusEl = document.createElement('div')
  const dotEl = document.createElement('span')
  dotEl.className = 'turn-dot'
  dotEl.setAttribute('aria-hidden', 'true')
  const actorEl = document.createElement('span')
  actorEl.className = 'turn-actor'
  actorEl.textContent = agentName()
  const stateEl = document.createElement('span')
  stateEl.className = 'turn-state'
  stateEl.hidden = true
  statusEl.append(dotEl, actorEl, stateEl)

  const answerEl = document.createElement('div')
  answerEl.className = 'answer'
  answerEl.hidden = true

  const errorEl = document.createElement('p')
  errorEl.className = 'error'
  errorEl.hidden = true

  replyGroup.append(statusEl, answerEl, errorEl)
  article.append(askGroup, replyGroup)

  const entry = {
    article,
    askGroup,
    replyGroup,
    ocr,
    ocrBody,
    askEl,
    tagEl,
    qEl,
    statusEl,
    stateEl,
    answerEl,
    errorEl,
    blocks: [],
    sig: '',
    lastStateBadge: '',
    lastStatus: ''
  }
  updateTurnEntry(entry, turn, false)
  return entry
}

function updateTurnEntry(entry, turn, canAnnounce) {
  if (entry.lastTurn === turn) return
  entry.lastTurn = turn
  const sig = JSON.stringify([
    turn.question,
    !!turn.image,
    turn.imageMode || '',
    turn.status,
    turn.activity || '',
    turn.ocrText || '',
    turn.answer || '',
    turn.error || ''
  ])
  if (entry.sig === sig) return

  if (turn.image) {
    entry.tagEl.hidden = false
    entry.tagEl.textContent = turn.imageMode === 'ocr' ? '本机识字' : '附图片'
  } else {
    entry.tagEl.hidden = true
  }
  entry.askGroup.hidden = !turn.question && !turn.image
  entry.askEl.hidden = !turn.question
  entry.replyGroup.hidden =
    !turn.answer && !turn.error && turn.status === 'done'
  entry.ocr.hidden = !turn.ocrText
  if (entry.ocrBody.textContent !== (turn.ocrText || ''))
    entry.ocrBody.textContent = turn.ocrText || ''
  if (entry.qEl.data !== turn.question) entry.qEl.data = turn.question

  const nextStateBadge = formatTurnStateBadge(turn)
  applyTurnStatusClass(entry.statusEl, turn.status)
  if (entry.lastStateBadge !== nextStateBadge) {
    entry.stateEl.textContent = nextStateBadge
    entry.stateEl.hidden = !nextStateBadge
    if (canAnnounce && nextStateBadge) {
      playOnce(entry.stateEl, 'micro-fade')
      if (turn.activity) announce(formatTurnStatus(turn))
    }
    entry.lastStateBadge = nextStateBadge
  }
  if (canAnnounce && entry.lastStatus !== turn.status) {
    const note = terminalStatusAnnouncement(turn.status)
    if (note) announce(note)
  }
  entry.lastStatus = turn.status

  patchAnswerBlocks(entry, turn.answer || '')

  if (turn.error) {
    entry.errorEl.textContent = turn.error
    entry.errorEl.hidden = false
  } else {
    entry.errorEl.textContent = ''
    entry.errorEl.hidden = true
  }

  entry.sig = sig
}

function syncSessionHeader(data) {
  const projectName = formatProjectName(data.project)
  if ($('project').textContent !== projectName) {
    $('project').textContent = projectName
  }
  $('project').title = data.project
  const sessionTitle = $('session-title')
  sessionTitle.hidden = false
  sessionTitle.textContent = [
    agentName(),
    data.title || pair?.title || data.sessionId?.slice(0, 8)
  ]
    .filter(Boolean)
    .join(' · ')
  sessionTitle.title = [sessionTitle.textContent, data.sessionId]
    .filter(Boolean)
    .join(' · ')

  const modelText =
    [data.provider, data.model].filter(Boolean).join(' / ') ||
    agentName() + ' 尚未选择模型'
  if ($('model').textContent !== modelText) {
    $('model').textContent = modelText
  }

  const pill = $('session-mode')
  const hasModel = !!data.model
  pill.textContent = hasModel ? '浏览器识字（OCR）' : '未选模型'
  pill.classList.toggle('is-warn', !hasModel)
  pill.hidden = false
  const previewMode = hasModel ? '仅发送识别文字' : '未选模型'
  if ($('image-mode').textContent !== previewMode) {
    $('image-mode').textContent = previewMode
  }

  status(data.busy ? agentName() + ' 处理中' : '已连接', true, {
    busy: data.busy
  })
}

function display(data) {
  state = data
  syncSessionHeader(data)
  historyView.sync(pair, data.historyVersion, data.historyEpoch)
  renderThread()
  buttons()
}

function renderThread(mode) {
  const turns = historyView.visible(state.turns)
  const thread = $('thread')
  const messages = $('messages')
  const anchor = mode === 'prepend' ? messages.querySelector('article') : null
  const top = anchor?.getBoundingClientRect().top
  const follow = !anchor && (silentSync || isNearBottom(thread))
  const quiet = silentSync || Boolean(mode)
  updateHistoryControls()

  const activeIds = new Set(turns.map((t) => t.id))
  for (const [id, entry] of turnNodes) {
    if (!activeIds.has(id)) {
      entry.article.remove()
      turnNodes.delete(id)
    }
  }
  if (!turns.length && !historyView.waiting) {
    if (!emptyNode) {
      emptyNode = document.createElement('div')
      emptyNode.className = 'empty-state'
      emptyNode.textContent =
        '截取当前页后可直接拖动框选结果区再提问，或直接输入问题排查项目代码。'
    }
    if (!emptyNode.isConnected) messages.append(emptyNode)
  } else emptyNode?.remove()

  let next = messages.firstElementChild
  for (const turn of turns) {
    let entry = turnNodes.get(turn.id)
    if (entry) updateTurnEntry(entry, turn, !quiet)
    else {
      entry = createTurnEntry(turn)
      if (!quiet) {
        playOnce(entry.article, 'turn-enter')
        const note = terminalStatusAnnouncement(turn.status)
        if (note) announce(note)
        else if (turn.activity) announce(formatTurnStatus(turn))
      }
      turnNodes.set(turn.id, entry)
    }
    if (entry.article !== next) messages.insertBefore(entry.article, next)
    next = entry.article.nextElementSibling
  }
  if (anchor?.isConnected)
    thread.scrollTop += anchor.getBoundingClientRect().top - top
  else if (follow) thread.scrollTop = thread.scrollHeight
  silentSync = false
  updateJumpButton()
}

async function poll() {
  const target = pair
  if (!target) return
  const sequence = ++pollNumber
  clearTimeout(timer)
  try {
    const data = await api(target, '/state')
    if (pair !== target || sequence !== pollNumber) return
    if (
      !target.agent ||
      !target.project ||
      (!target.sessionId && data.sessionId)
    ) {
      Object.assign(target, {
        agent: data.agent || target.agent || 'pi',
        project: data.project,
        sessionId: data.sessionId || target.sessionId || '',
        title: data.title || target.title || ''
      })
    }
    authExpired = false
    if (
      pendingSubmission &&
      data.turns.some((t) => t.id === pendingSubmission.id)
    ) {
      if ($('question').value.trim() === pendingSubmission.question) {
        $('question').value = ''
        autoResizeQuestion()
      }
      if (picture === pendingSubmission.image) await setPicture('')
      retry = null
      pendingSubmission = null
      if (errorSource === 'submit') setError('')
    }
    display(data)
    if (errorSource === 'poll') setError('')
  } catch (err) {
    if (pair !== target || sequence !== pollNumber) return
    state = null
    silentSync = true
    if (err.status === 401) {
      authExpired = true
      status('连接已失效', false, { warn: true })
      setError('当前连接已失效，请重新选择会话。', {
        source: 'auth',
        action: reselectSession
      })
      buttons()
      return
    }
    status('连接中断', false, { warn: true })
    if (errorSource !== 'submit') {
      setError(err.message, {
        source: 'poll',
        action: { label: '立即重连', onClick: () => poll() },
        altAction: reselectSession
      })
    }
    buttons()
  }
  if (
    pair === target &&
    sequence === pollNumber &&
    !authExpired &&
    (!document.hidden || state?.busy)
  ) {
    timer = setTimeout(poll, state?.busy ? 450 : 2200)
  }
}

function resetThreadDom() {
  turnNodes.clear()
  silentSync = true
  emptyNode = null
  historyView.reset()
  updateHistoryControls()
  $('messages').replaceChildren()
  $('jump-bottom').hidden = true
}

function showChat(connection, { animate = true } = {}) {
  pair = connection
  authExpired = false
  cancelDisconnectConfirm()
  $('setup').hidden = true
  $('workspace').hidden = false
  if (animate) playOnce($('workspace'), 'view-enter')
  $('question').focus()
  autoResizeQuestion()
  status('连接中…', false)
  buttons()
}

function clearUndoBanner() {
  clearTimeout(undoTimer)
  undoTimer = null
  removedShot = null
  $('attachment-undo').hidden = true
}

function closeKeyboardCrop(returnFocus = false) {
  if ($('crop-bar').hidden) return
  $('crop-bar').hidden = true
  $('selection').hidden = true
  if (returnFocus && !$('attachment').hidden) $('preview').focus()
}

function readKeyboardCropRect() {
  const img = $('shot')
  const bounds = img.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return null
  const xPct = Math.max(0, Math.min(90, Number($('crop-x').value) || 0))
  const yPct = Math.max(0, Math.min(90, Number($('crop-y').value) || 0))
  const wPct = Math.max(
    10,
    Math.min(100 - xPct, Number($('crop-w').value) || 100 - xPct)
  )
  const hPct = Math.max(
    10,
    Math.min(100 - yPct, Number($('crop-h').value) || 100 - yPct)
  )
  return {
    x: (xPct / 100) * bounds.width,
    y: (yPct / 100) * bounds.height,
    w: (wPct / 100) * bounds.width,
    h: (hPct / 100) * bounds.height
  }
}

function showSelectionRect(r) {
  const box = $('selection')
  const img = $('shot')
  const bounds = img.getBoundingClientRect()
  box.hidden = false
  box.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`
  box.style.width = r.w + 'px'
  box.style.height = r.h + 'px'
  if (bounds.width > 0 && bounds.height > 0 && img.naturalWidth > 0) {
    const nw = Math.max(1, Math.round((r.w * img.naturalWidth) / bounds.width))
    const nh = Math.max(
      1,
      Math.round((r.h * img.naturalHeight) / bounds.height)
    )
    $('selection-size').textContent = `${nw} × ${nh}`
  }
}

function openKeyboardCrop() {
  if (!$('shot').naturalWidth || sending) return
  $('crop-x').value = '10'
  $('crop-y').value = '10'
  $('crop-w').value = '80'
  $('crop-h').value = '80'
  $('crop-bar').hidden = false
  const r = readKeyboardCropRect()
  if (r) showSelectionRect(r)
  $('crop-x').focus()
}

function setPictureNeedsReplacement(value) {
  pictureNeedsReplacement = value
  $('shot-title').textContent = value
    ? '上一张截图（待替换）'
    : picture && picture !== original
      ? '已框选局部'
      : '待发送截图'
}

async function setPicture(
  url,
  { keepOriginal = false, swap = false, seqOverride = null, needsReplacement } = {}
) {
  const seq = seqOverride ?? ++pictureSeq
  retry = null
  drag = null
  closeKeyboardCrop(false)
  if (url) clearUndoBanner()

  if (!url) {
    picturePending = false
    picture = ''
    if (!keepOriginal) original = ''
    $('attachment').hidden = true
    $('selection').hidden = true
    $('undo').hidden = true
    $('shot').removeAttribute('src')
    $('size').textContent = ''
    setPictureNeedsReplacement(false)
    buttons()
    return true
  }

  picturePending = true
  buttons()

  const probe = new Image()
  probe.src = url
  try {
    await probe.decode()
  } catch {
    if (seq === pictureSeq) {
      picturePending = false
      buttons()
    }
    throw new Error('无法解码图片，请重新截取或粘贴有效截图。')
  }
  if (seq !== pictureSeq) return false

  const wasHidden = $('attachment').hidden
  picturePending = false
  picture = url
  if (!keepOriginal) original = url
  const isCropped = picture !== original

  setPictureNeedsReplacement(needsReplacement ?? (keepOriginal && pictureNeedsReplacement))
  $('shot').src = url
  $('size').textContent =
    probe.naturalWidth && probe.naturalHeight
      ? `${probe.naturalWidth} × ${probe.naturalHeight} · ${isCropped ? '可继续裁剪' : '拖动框选局部'}`
      : isCropped
        ? '可继续裁剪'
        : '拖动框选局部'
  $('selection').hidden = true
  $('undo').hidden = !isCropped
  $('attachment').hidden = false

  if (wasHidden) playOnce($('attachment'), 'attach-enter')
  else if (swap) playOnce($('shot'), 'shot-swap')
  buttons()
  return true
}

async function cropPreviewRect(r) {
  const img = $('shot')
  const bounds = img.getBoundingClientRect()
  if (!bounds.width || !bounds.height || r.w < 3 || r.h < 3) return
  const sx = img.naturalWidth / bounds.width
  const sy = img.naturalHeight / bounds.height
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(r.w * sx))
  canvas.height = Math.max(1, Math.round(r.h * sy))
  canvas
    .getContext('2d')
    .drawImage(
      img,
      r.x * sx,
      r.y * sy,
      r.w * sx,
      r.h * sy,
      0,
      0,
      canvas.width,
      canvas.height
    )
  const committed = await setPicture(canvas.toDataURL('image/png'), {
    keepOriginal: true,
    swap: true
  })
  if (committed) {
    announce(`已裁剪为 ${canvas.width} × ${canvas.height}`)
    $('question').focus()
  }
}

$('pair-form').onsubmit = async (e) => {
  e.preventDefault()
  const submit = $('pair-submit')
  submit.disabled = true
  try {
    const connection = parsePair($('pair-code').value)
    await picker.manual(connection)
  } catch (err) {
    $('pair-error').textContent = err.message
  } finally {
    submit.disabled = false
  }
}

$('disconnect').onclick = async () => {
  const btn = $('disconnect')
  if (!btn.classList.contains('confirming')) {
    btn.classList.add('confirming')
    btn.textContent = '确认断开'
    playOnce(btn, 'micro-fade')
    clearTimeout(disconnectTimer)
    disconnectTimer = setTimeout(cancelDisconnectConfirm, 3500)
    return
  }
  drafts.delete(identity(pair))
  pair = null
  state = null
  retry = null
  pendingSubmission = null
  authExpired = false
  pollNumber++
  clearTimeout(timer)
  cancelDisconnectConfirm()
  clearUndoBanner()
  $('workspace').hidden = true
  $('setup').hidden = false
  playOnce($('setup'), 'view-enter')
  $('question').value = ''
  autoResizeQuestion()
  resetThreadDom()
  await setPicture('')
  setError('')
  $('pair-error').textContent = ''
  status('未连接', false)
  picker.show()
  await chrome.storage.session.remove(key)
}

$('remove').onclick = async () => {
  if (!picture) return
  removedShot = { picture, original, needsReplacement: pictureNeedsReplacement }
  if (pictureNeedsReplacement && errorSource === 'capture') setError('')
  await setPicture('')
  $('attachment-undo').hidden = false
  playOnce($('attachment-undo'), 'notice-enter')
  announce('已移除截图，可撤销')
  clearTimeout(undoTimer)
  undoTimer = setTimeout(clearUndoBanner, 6000)
  $('question').focus()
}

$('restore-removed').onclick = async () => {
  if (!removedShot) return
  const snapshot = removedShot
  clearUndoBanner()
  const prevOriginal = original
  original = snapshot.original
  try {
    await setPicture(snapshot.picture, {
      keepOriginal: true,
      needsReplacement: snapshot.needsReplacement
    })
    announce('已恢复截图')
    $('question').focus()
  } catch (err) {
    original = prevOriginal
    setError(err.message, { source: 'capture' })
  }
}

$('undo').onclick = async () => {
  if (!original) return
  try {
    await setPicture(original, { keepOriginal: true, swap: true })
    announce('已还原原图')
    $('question').focus()
  } catch (err) {
    setError(err.message, { source: 'capture' })
  }
}

$('capture').onclick = async () => {
  const target = pair
  capturing = true
  if (picture) setPictureNeedsReplacement(true)
  if (removedShot) removedShot.needsReplacement = true
  buttons()
  if (errorSource === 'capture' || errorSource === 'paste') setError('')
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab) throw new Error('找不到当前标签页，请切换到目标网页后再试。')
    const data = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'png'
    })
    const [now] = await chrome.tabs.query({
      active: true,
      windowId: tab.windowId
    })
    if (now?.id !== tab.id) throw new Error('当前页已切换，请再截取一次。')
    if (target === pair) {
      const committed = await setPicture(data)
      if (committed) {
        announce('已截取当前页')
        $('question').focus()
      }
    }
  } catch (err) {
    if (target === pair) {
      const text = err?.message || ''
      const msg =
        text.startsWith('找不到') ||
        text.startsWith('当前页已切换') ||
        text.startsWith('无法解码')
          ? text
          : `截图失败。请在目标标签页按 ${hints.openPanel} 或点击工具栏的 AI Eye，再截取当前页。`
      setError(msg, {
        source: 'capture',
        action: { label: '重试截图', onClick: () => $('capture').click() }
      })
    }
  } finally {
    capturing = false
    buttons()
  }
}

const preview = $('preview')

function point(e) {
  const b = $('shot').getBoundingClientRect()
  return {
    x: Math.max(0, Math.min(b.width, e.clientX - b.left)),
    y: Math.max(0, Math.min(b.height, e.clientY - b.top))
  }
}

function rect(e) {
  const p = point(e)
  return {
    x: Math.min(p.x, drag.x),
    y: Math.min(p.y, drag.y),
    w: Math.abs(p.x - drag.x),
    h: Math.abs(p.y - drag.y)
  }
}

preview.onpointerdown = (e) => {
  if (sending || e.button !== 0 || !$('shot').naturalWidth) return
  closeKeyboardCrop(false)
  drag = { ...point(e), pointer: e.pointerId }
  preview.setPointerCapture(e.pointerId)
}

preview.onpointermove = (e) => {
  if (!drag || e.pointerId !== drag.pointer) return
  showSelectionRect(rect(e))
}

preview.onpointerup = async (e) => {
  if (!drag || drag.pointer !== e.pointerId) return
  const r = rect(e)
  drag = null
  $('selection').hidden = true
  try {
    await cropPreviewRect(r)
  } catch (err) {
    setError(err.message, { source: 'capture' })
  }
}

preview.onpointercancel = () => {
  drag = null
  $('selection').hidden = true
}

preview.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    if ($('crop-bar').hidden) openKeyboardCrop()
    else closeKeyboardCrop(false)
  }
})

for (const id of ['crop-x', 'crop-y', 'crop-w', 'crop-h']) {
  $(id).addEventListener('input', () => {
    const r = readKeyboardCropRect()
    if (r) showSelectionRect(r)
  })
  $(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      $('crop-apply').click()
    }
  })
}

$('crop-apply').onclick = async () => {
  const r = readKeyboardCropRect()
  if (!r) return
  try {
    await cropPreviewRect(r)
  } catch (err) {
    setError(err.message, { source: 'capture' })
  }
}

$('crop-cancel').onclick = () => {
  closeKeyboardCrop(true)
  announce('已取消键盘裁剪')
}

$('workspace').addEventListener('paste', async (e) => {
  if (!pair || sending) return
  const items = Array.from(e.clipboardData?.items || [])
  const imgItem = items.find((item) => item.type.startsWith('image/'))
  if (!imgItem) return
  const file = imgItem.getAsFile()
  if (!file) return
  e.preventDefault()
  const editSeq = ++pictureSeq
  picturePending = true
  buttons()
  if (errorSource === 'paste') setError('')
  try {
    let dataUrl
    if (file.type === 'image/png') {
      dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('读取剪贴板图片失败'))
        reader.readAsDataURL(file)
      })
    } else {
      const bitmap = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d').drawImage(bitmap, 0, 0)
      bitmap.close?.()
      dataUrl = canvas.toDataURL('image/png')
    }
    if (editSeq !== pictureSeq) return
    const committed = await setPicture(dataUrl, { seqOverride: editSeq })
    if (committed) {
      if (errorSource === 'capture') setError('')
      announce('已从剪贴板粘贴截图')
      $('question').focus()
    }
  } catch (err) {
    if (editSeq === pictureSeq) {
      picturePending = false
      buttons()
      setError(err?.message || '无法读取剪贴板中的图片，请使用“截取当前页”。', {
        source: 'paste'
      })
    }
  }
})

$('question').oninput = () => {
  retry = null
  pendingSubmission = null
  if (errorSource === 'submit') setError('')
  autoResizeQuestion()
  buttons()
}

$('thread').addEventListener('scroll', updateJumpButton, { passive: true })

$('jump-bottom').onclick = () => {
  const thread = $('thread')
  thread.scrollTo({
    top: thread.scrollHeight,
    behavior: reducedMotion.matches ? 'auto' : 'smooth'
  })
  $('jump-bottom').hidden = true
}

function closeFontMenu(returnFocus = false) {
  const menu = $('font-menu')
  if (menu.hidden) return
  menu.hidden = true
  $('font-toggle').setAttribute('aria-expanded', 'false')
  $('font-toggle').classList.remove('is-open')
  if (returnFocus) $('font-toggle').focus()
}

function openFontMenu() {
  const menu = $('font-menu')
  menu.hidden = false
  $('font-toggle').setAttribute('aria-expanded', 'true')
  $('font-toggle').classList.add('is-open')
  playOnce(menu, 'menu-enter')
}

function applyFontSize(size, { persist = false, notify = false } = {}) {
  const normalized = normalizeFontSize(size)
  document.documentElement.dataset.fontSize = normalized
  for (const btn of document.querySelectorAll('.font-opt')) {
    const active = btn.dataset.size === normalized
    btn.classList.toggle('is-active', active)
    btn.setAttribute('aria-pressed', String(active))
  }
  $('font-toggle').title = `调整字号（当前：${fontLabels[normalized]}）`
  if (!$('workspace').hidden) {
    autoResizeQuestion()
    updateJumpButton()
  }
  if (persist) {
    try {
      localStorage.setItem(fontSizeKey, normalized)
    } catch {
      /* ignore */
    }
    chrome.storage?.local?.set?.({ [fontSizeKey]: normalized }).catch(() => {})
  }
  if (notify) {
    announce('字号已设为' + fontLabels[normalized])
  }
}

$('font-toggle').onclick = () => {
  if ($('font-menu').hidden) openFontMenu()
  else closeFontMenu(false)
}

for (const btn of document.querySelectorAll('.font-opt')) {
  btn.onclick = () => {
    applyFontSize(btn.dataset.size, { persist: true, notify: true })
    closeFontMenu(true)
  }
}

document.addEventListener('pointerdown', (e) => {
  if (!$('font-menu').hidden && !e.target.closest?.('.font-control')) {
    closeFontMenu(false)
  }
  if (
    $('disconnect').classList.contains('confirming') &&
    e.target !== $('disconnect')
  ) {
    cancelDisconnectConfirm()
  }
})

document.addEventListener('keydown', (e) => {
  const shortcut = panelShortcut(e, e.target === $('question'), isWindows)
  if (!shortcut) return
  if (shortcut === 'escape' && !$('font-menu').hidden) {
    e.preventDefault()
    closeFontMenu(true)
    return
  }
  if (shortcut === 'search') {
    e.preventDefault()
    if ($('setup').hidden) openPicker()
    else $('session-search').focus()
    return
  }
  if (!pair || !$('setup').hidden) return
  if (shortcut === 'send') {
    e.preventDefault()
    if (!e.repeat && !$('send').disabled) $('ask-form').requestSubmit()
  } else if (shortcut === 'capture') {
    e.preventDefault()
    if (!e.repeat) $('capture').click()
  } else if (shortcut === 'escape') {
    if (drag) {
      try {
        preview.releasePointerCapture(drag.pointer)
      } catch {
        /* ignore */
      }
      drag = null
      $('selection').hidden = true
      announce('已取消框选')
    } else if (!$('crop-bar').hidden) {
      closeKeyboardCrop(true)
      announce('已取消键盘裁剪')
    } else if ($('disconnect').classList.contains('confirming')) {
      cancelDisconnectConfirm()
    } else if (!$('stop').hidden && !$('stop').disabled) {
      if (!e.repeat) $('stop').click()
    } else {
      return
    }
    e.preventDefault()
  }
})

$('ask-form').onsubmit = async (e) => {
  e.preventDefault()
  if ($('send').disabled) return
  const target = pair
  const question = $('question').value.trim()
  const image = picture
  const id = (retry ??= crypto.randomUUID())
  sending = true
  pendingSubmission = null
  setError('')
  clearUndoBanner()
  recognizing = !!image
  if (recognizing) announce('正在浏览器中识别截图文字')
  buttons()
  let accepted = false
  try {
    const body = { id, question }
    if (image) {
      if ($('shot').naturalWidth * $('shot').naturalHeight > 40000000)
        throw new Error('截图过大，请先框选需要识别的区域。')
      const ocrText = await readScreenshot(image, $('ocr-language').value)
      if (target !== pair || picture !== image) return
      recognizing = false
      buttons()
      if (state?.acceptsOcrText) {
        body.ocrText = ocrText
      } else {
        // Previous Pi extensions only accept the question field for plain text.
        body.question += '\n\n[IMAGE OCR TEXT]\n' + ocrText
        if (body.question.length > 12000)
          throw new Error(
            '文字超过旧版 Pi 的 12000 字限制，请缩小框选区域，或在 Pi 重载扩展后重新配对。'
          )
      }
    }
    await api(target, '/question', body)
    accepted = true
    if (target !== pair) return
    if ($('question').value.trim() === question) {
      $('question').value = ''
      autoResizeQuestion()
    }
    if (picture === image) await setPicture('')
    retry = null
  } catch (err) {
    if (target === pair) {
      if (err.status === 401) {
        authExpired = true
        status('连接已失效', false, { warn: true })
        setError('当前连接已失效。请重新选择原会话以继续发送草稿。', {
          source: 'auth',
          action: reselectSession
        })
      } else if (err.network) {
        pendingSubmission = { id, question, image }
        setError(err.message, {
          source: 'submit',
          action: {
            label: '重试发送',
            onClick: () => $('ask-form').requestSubmit()
          },
          altAction: reselectSession
        })
      } else {
        setError(err.message, { source: 'submit' })
      }
    }
  } finally {
    if (target === pair && !authExpired && (accepted || !pendingSubmission)) {
      await poll()
    }
    recognizing = false
    sending = false
    buttons()
  }
}

$('stop').onclick = async () => {
  const active = state?.turns.find((t) => t.status === 'running')
  if (!active || stopping) return
  stopping = true
  buttons()
  try {
    await api(pair, '/cancel', { id: active.id })
    await poll()
  } catch (err) {
    stopping = false
    buttons()
    setError(err.message, {
      source: 'submit',
      altAction: err.network ? reselectSession : null
    })
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && pair && !authExpired) poll()
})

window.addEventListener('resize', () => {
  if (!$('workspace').hidden) {
    autoResizeQuestion()
    updateJumpButton()
  }
})

const languageSelect = $('ocr-language')
const savedLanguage = localStorage.getItem('aiEyeOcrLanguage')
if (
  [...languageSelect.options].some((option) => option.value === savedLanguage)
)
  languageSelect.value = savedLanguage
languageSelect.onchange = () => {
  localStorage.setItem('aiEyeOcrLanguage', languageSelect.value)
  retry = null
}

applyFontSize(localStorage.getItem(fontSizeKey))
chrome.storage?.local
  ?.get?.(fontSizeKey)
  .then((stored) => {
    if (stored?.[fontSizeKey]) applyFontSize(stored[fontSizeKey])
  })
  .catch(() => {})

applyShortcutCopy()

const savedConnections = await chrome.storage.session.get([key, legacyPairKey])
const saved = savedConnections[key] || savedConnections[legacyPairKey]
if (key !== legacyPairKey && savedConnections[legacyPairKey]) {
  if (!savedConnections[key]) await chrome.storage.session.set({ [key]: saved })
  await chrome.storage.session.remove(legacyPairKey)
}
if (saved && Number.isInteger(saved.port) && typeof saved.token === 'string') {
  try {
    showChat(
      { ...saved, ...parsePair(saved.port + '.' + saved.token) },
      { animate: false }
    )
    await poll()
  } catch {
    await chrome.storage.session.remove(key)
    picker.show()
  }
} else {
  picker.show()
}
