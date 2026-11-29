const pairPattern = /(?:^|[^\w-])(\d{1,5})\.([A-Za-z0-9_-]{32})(?=$|[^\w-])/g

/**
 * Parse a pairing code from raw clipboard text or Pi's `/ai-eye` notification.
 * Accepts extra surrounding copy or quotes as long as exactly one valid code exists.
 */
export function parsePair(input) {
  const text = typeof input === 'string' ? input : ''
  const matches = new Map()
  for (const match of text.matchAll(pairPattern)) {
    const port = Number(match[1])
    if (port < 1 || port > 65535) continue
    const token = match[2]
    matches.set(port + '.' + token, { port, token })
  }
  if (matches.size !== 1) {
    throw new Error(
      '未识别到有效配对码。请在 Pi 终端输入 /ai-eye，复制显示的「端口.密钥」。'
    )
  }
  return matches.values().next().value
}

/**
 * Parse inline backtick code spans inside a single paragraph while staying
 * streaming-safe if a backtick has not closed yet.
 */
function parseInlineSpans(text) {
  const spans = []
  let i = 0
  let plainStart = 0
  while (i < text.length) {
    if (text[i] !== '`') {
      i++
      continue
    }
    let tickCount = 1
    while (text[i + tickCount] === '`') tickCount++
    const fence = '`'.repeat(tickCount)
    let close = -1
    let searchFrom = i + tickCount
    while (searchFrom <= text.length - tickCount) {
      const idx = text.indexOf(fence, searchFrom)
      if (idx === -1) break
      const before = idx > 0 ? text[idx - 1] : ''
      const after = text[idx + tickCount] || ''
      if (before !== '`' && after !== '`') {
        close = idx
        break
      }
      searchFrom = idx + 1
    }
    if (close === -1) {
      i += tickCount
      continue
    }
    const content = text.slice(i + tickCount, close)
    if (!content) {
      i = close + tickCount
      continue
    }
    if (i > plainStart) {
      spans.push({ type: 'text', value: text.slice(plainStart, i) })
    }
    spans.push({ type: 'code', value: content })
    i = close + tickCount
    plainStart = i
  }
  if (plainStart < text.length) {
    spans.push({ type: 'text', value: text.slice(plainStart) })
  }
  return spans.length ? spans : [{ type: 'text', value: text }]
}

/**
 * Parse an assistant answer into streaming-safe paragraph and fenced-code blocks
 * for incremental DOM patching without destroying text selections.
 */
export function parseAnswerBlocks(input) {
  const normalized = (typeof input === 'string' ? input : '').replace(
    /\r\n?/g,
    '\n'
  )
  if (!normalized) return []

  const lines = normalized.split('\n')
  const blocks = []
  let paragraphLines = []
  let code = null

  const flushParagraph = () => {
    if (!paragraphLines.length) return
    const value = paragraphLines.join('\n')
    paragraphLines = []
    if (!value.trim()) return
    blocks.push({
      type: 'paragraph',
      spans: parseInlineSpans(value),
      raw: 'p:' + value
    })
  }

  for (const line of lines) {
    if (code) {
      const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (
        closeMatch &&
        closeMatch[1][0] === code.char &&
        closeMatch[1].length >= code.len
      ) {
        const text = code.lines.join('\n')
        blocks.push({
          type: 'code',
          lang: code.lang,
          text,
          closed: true,
          raw: 'c:' + code.lang + ':1:' + text
        })
        code = null
      } else {
        code.lines.push(line)
      }
      continue
    }

    const openMatch = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (openMatch) {
      const fence = openMatch[1]
      const info = openMatch[2]
      if (!(fence[0] === '`' && info.includes('`'))) {
        flushParagraph()
        const lang = info.trim().split(/\s+/)[0] || ''
        code = { char: fence[0], len: fence.length, lang, lines: [] }
        continue
      }
    }

    if (/^[ \t]*$/.test(line)) {
      flushParagraph()
    } else {
      paragraphLines.push(line)
    }
  }

  if (code) {
    const text = code.lines.join('\n')
    blocks.push({
      type: 'code',
      lang: code.lang,
      text,
      closed: false,
      raw: 'c:' + code.lang + ':0:' + text
    })
  } else {
    flushParagraph()
  }

  return blocks
}

/**
 * Extract a concise display name from a project directory path.
 */
export function formatProjectName(cwd) {
  if (typeof cwd !== 'string') return ''
  const parts = cwd.split(/[/\\]/).filter(Boolean)
  return parts.at(-1) || cwd
}

/**
 * Return platform-appropriate shortcut hints for panel copy and tooltips.
 */
export function shortcutHints(isMac, isWindows = false) {
  const captureKey = isWindows ? 'Alt+C' : 'Alt+Shift+S'
  const searchKey = isMac ? 'Meta+K' : isWindows ? 'Alt+K' : 'Control+K'
  return {
    openPanel: isMac ? 'Option+Shift+U' : isWindows ? 'Alt+U' : 'Alt+Shift+U',
    search: isMac ? '⌘K' : isWindows ? searchKey : 'Ctrl+K',
    searchKey,
    capture: isMac ? 'Option+Shift+S' : captureKey,
    captureCompact: isMac ? '⌥⇧S' : captureKey,
    captureKey,
    send: 'Enter',
    newline: 'Shift+Enter',
    stop: 'Esc'
  }
}

export const FONT_SIZES = ['sm', 'md', 'lg']
export const DEFAULT_FONT_SIZE = 'md'

/**
 * Normalize a saved font-size preference to a supported preset key.
 */
export function normalizeFontSize(value) {
  return FONT_SIZES.includes(value) ? value : DEFAULT_FONT_SIZE
}
