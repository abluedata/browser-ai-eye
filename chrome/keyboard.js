export function panelShortcut(event, inQuestion) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229)
    return
  if (inQuestion && event.key === 'Enter' && !event.shiftKey && !event.altKey)
    return 'send'
  if (event.ctrlKey || event.metaKey) return
  if (event.altKey && event.shiftKey && event.code === 'KeyS') return 'capture'
  if (!event.altKey && !event.shiftKey && event.key === 'Escape')
    return 'escape'
}
