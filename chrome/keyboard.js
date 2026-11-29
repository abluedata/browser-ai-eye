export function panelShortcut(event, inQuestion, isWindows = false) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229)
    return
  if (inQuestion && event.key === 'Enter' && !event.shiftKey && !event.altKey)
    return 'send'

  const ctrlOrMeta = event.ctrlKey || event.metaKey
  const onlyAlt = event.altKey && !ctrlOrMeta
  const searchModifier = isWindows ? onlyAlt : ctrlOrMeta && !event.altKey
  const key = event.key.toLowerCase()
  if (searchModifier && !event.shiftKey && key === 'k')
    return 'search'
  if (
    onlyAlt &&
    (isWindows
      ? !event.shiftKey && key === 'c'
      : event.shiftKey && event.code === 'KeyS')
  )
    return 'capture'
  if (!ctrlOrMeta && !event.altKey && !event.shiftKey && event.key === 'Escape')
    return 'escape'
}
