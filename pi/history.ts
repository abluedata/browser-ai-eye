import { fail } from './http.ts'

export const historyPageSize = 20
const ocrMarker = '\n\n[IMAGE OCR TEXT]\n'

export function textContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
}

export function historyTurn(id, content = []) {
  const parts = Array.isArray(content) ? content : []
  const text =
    typeof content === 'string'
      ? content
      : parts
          .map((part) => {
            if (part?.type === 'text') return part.text
            if (part?.type === 'skill' || part?.type === 'mention')
              return part.name
            if (part?.type === 'audio' || part?.type === 'localAudio')
              return '〔语音〕'
            return ''
          })
          .filter(Boolean)
          .join('\n')
  const marker = text.indexOf(ocrMarker)
  return {
    id,
    question: marker === -1 ? text : text.slice(0, marker),
    image:
      marker !== -1 ||
      parts.some((p) => p?.type === 'image' || p?.type === 'localImage'),
    imageMode: marker !== -1 ? 'ocr' : null,
    ocrText: marker === -1 ? '' : text.slice(marker + ocrMarker.length),
    answer: '',
    status: 'done',
    error: ''
  }
}

export function historyPage(rows, before) {
  const end =
    before == null ? rows.length : rows.findIndex((row) => row.id === before)
  if (end < 0) fail(409, '会话历史已变化，请重新读取。')
  const start = Math.max(0, end - historyPageSize)
  return {
    turns: rows.slice(start, end),
    nextCursor: start ? rows[start].id : null
  }
}

// getBranch() supplies the transcript from the root to the selected leaf, including pre-compaction messages.
export function piTranscript(branch) {
  const rows = []
  let current
  for (const entry of branch) {
    if (entry.type !== 'message') continue
    const message = entry.message
    if (message.role === 'user') {
      current = historyTurn('pi:' + entry.id, message.content)
      rows.push(current)
    } else if (message.role === 'assistant') {
      const answer = textContent(message.content)
      const stopped =
        message.stopReason === 'aborted' || message.stopReason === 'error'
      if (!answer && !stopped) continue
      if (!current) {
        current = historyTurn('pi:' + entry.id)
        rows.push(current)
      }
      if (answer)
        current.answer = [current.answer, answer].filter(Boolean).join('\n\n')
      current.status =
        message.stopReason === 'aborted'
          ? 'cancelled'
          : message.stopReason === 'error'
            ? 'error'
            : 'done'
      current.error =
        current.status === 'error' ? message.errorMessage || 'Pi 推理失败' : ''
    }
  }
  return rows
}
