import { createPiSetup } from './pi-setup.js'

const $ = (id) => document.getElementById(id)

async function request(payload) {
  const result = await chrome.runtime.sendMessage({
    type: 'session-picker',
    ...payload
  })
  if (!result || result.error)
    throw Object.assign(
      new Error(result?.error || '本机会话连接器没有响应。'),
      { hostUnavailable: !result || result.hostUnavailable }
    )
  return result.data
}

export function createPicker({ current, connect, back }) {
  let agent = 'pi',
    generation = 0,
    timer,
    next = null,
    opening = false
  const search = $('session-search')
  const list = $('session-results')
  const sources = [...document.querySelectorAll('[data-agent]')]
  const piSetup = createPiSetup({
    request,
    start: connectTo,
    perform,
    clearError,
    report
  })

  function source(value) {
    agent = value
    for (const el of sources)
      el.setAttribute('aria-pressed', String(el.dataset.agent === agent))
    $('manual-pair').hidden = agent !== 'pi'
    piSetup.show(agent === 'pi')
    $('session-locate').hidden =
      !current()?.sessionId || current()?.agent !== agent
  }

  function clearError() {
    $('picker-error').textContent = ''
    $('host-help').hidden = true
  }
  function report(error) {
    $('picker-error').textContent = error.message
    $('host-help').hidden = !error.hostUnavailable
  }
  function invalidate() {
    clearTimeout(timer)
    generation++
    next = null
    list.replaceChildren()
    $('session-more').hidden = true
    clearError()
    $('session-count').textContent = '正在查找会话…'
  }
  function lock(locked) {
    opening = locked
    piSetup.lock(locked)
    for (const el of [
      ...sources,
      search,
      $('session-more'),
      $('session-refresh'),
      $('picker-back'),
      $('session-locate'),
      $('pair-submit')
    ])
      el.disabled = locked
    for (const el of list.children) el.disabled = locked
  }
  async function perform(action, message) {
    if (opening) return
    lock(true)
    clearError()
    const count = $('session-count')
    const previous = count.textContent
    if (message) count.textContent = message
    let focus
    try {
      focus = await action()
    } catch (error) {
      report(error)
    } finally {
      if (message && count.textContent === message) count.textContent = previous
      lock(false)
      focus?.focus()
    }
  }
  function connectTo(payload) {
    return perform(
      async () => connect(await request({ agent, ...payload })),
      payload.op === 'open' ? '正在连接所选会话…' : ''
    )
  }
  function item(row) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.disabled = opening
    btn.className = 'session-row'
    btn.dataset.session = row.id
    const title = document.createElement('strong')
    title.textContent = row.title || '未命名会话'
    const project = document.createElement('small')
    project.className = 'session-path'
    const path = document.createElement('bdi')
    path.dir = 'ltr'
    path.textContent = row.project || '项目路径未知'
    project.append(path)
    const detail = document.createElement('small')
    const selected =
      current()?.agent === agent &&
      current()?.sessionId === row.id &&
      (agent === 'codex' ||
        !current()?.project ||
        current().project === row.project)
    if (selected) btn.setAttribute('aria-current', 'true')
    detail.textContent = [
      selected ? '当前' : '',
      { paused: '已暂停连接', unreachable: '暂未响应' }[row.availability] ||
        (row.live ? '已打开' : ''),
      row.id
    ]
      .filter(Boolean)
      .join(' · ')
    btn.title = [title.textContent, project.textContent, row.id].join('\n')
    btn.append(title, project, detail)
    btn.onclick = () => connectTo({ op: 'open', id: row.id, project: row.project })
    return btn
  }
  async function load({ append = false, refresh = false } = {}) {
    if (opening) return
    if (!append) invalidate()
    const seq = ++generation
    $('session-more').disabled = true
    try {
      const page = await request({
        op: 'list',
        agent,
        query: search.value.trim(),
        offset: append ? next : 0,
        refresh
      })
      if (seq !== generation) return
      const buttons = page.rows.map(item)
      list.append(...buttons)
      next = page.next
      $('session-more').hidden = next === null
      $('session-count').textContent = page.total
        ? '共 ' + page.total + ' 个会话'
        : search.value.trim()
          ? '没有匹配的会话'
          : agent === 'pi'
            ? '暂无 Pi 会话，可在上方新建'
            : '未找到本机 Codex 会话'
      if (append) buttons[0]?.focus()
    } catch (e) {
      if (seq !== generation) return
      $('session-count').textContent = ''
      report(e)
    } finally {
      if (seq === generation) $('session-more').disabled = false
    }
  }
  for (const el of sources)
    el.onclick = () => {
      source(el.dataset.agent)
      search.focus()
      void load()
    }
  $('session-refresh').onclick = () => load({ refresh: true })
  $('session-more').onclick = () => load({ append: true })
  $('session-locate').onclick = () => {
    search.value = current().sessionId
    search.focus()
    void load({ refresh: true })
  }
  $('picker-back').onclick = back
  search.oninput = () => {
    invalidate()
    timer = setTimeout(load, 100)
  }
  $('setup').addEventListener('keydown', (e) => {
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      opening
    )
      return
    if (e.key === 'Escape' && piSetup.close(true)) {
      e.preventDefault()
      return
    }
    if (e.key === 'Escape' && !$('picker-back').hidden) {
      e.preventDefault()
      back()
      return
    }
    const inList = list.contains(e.target)
    if (e.target !== search && !inList) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (e.target === search)
        (e.key === 'ArrowDown'
          ? list.firstElementChild
          : list.lastElementChild
        )?.focus()
      else
        (e.key === 'ArrowDown'
          ? e.target.nextElementSibling || e.target
          : e.target.previousElementSibling || search
        ).focus()
    } else if (e.key === 'Enter' && e.target === search) {
      e.preventDefault()
      if (!e.repeat) list.firstElementChild?.click()
    }
  })
  return {
    show() {
      const target = current()
      source(target?.agent || agent)
      $('picker-back').hidden = !target
      search.value = ''
      search.focus()
      void load({ refresh: true })
    },
    async manual(target) {
      if (opening) return
      lock(true)
      try {
        await connect(target)
      } finally {
        lock(false)
      }
    },
    reset() {
      piSetup.close()
      invalidate()
    }
  }
}
