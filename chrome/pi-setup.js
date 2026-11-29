const $ = (id) => document.getElementById(id)
const providerKey = 'aiEyePiProvider'
const baseUrls = {
  'openai-completions': 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com'
}

export function createPiSetup({ request, start, perform, clearError, report }) {
  const section = $('pi-setup')
  const newButton = $('pi-new-toggle')
  const providerButton = $('pi-provider-toggle')
  const newForm = $('pi-new-form')
  const providerForm = $('pi-provider-form')
  const provider = $('pi-provider')
  const profile = $('pi-profile')
  const project = $('pi-project')
  const name = $('pi-provider-name')
  const protocol = $('pi-protocol')
  const baseUrl = $('pi-base-url')
  const model = $('pi-model')
  const apiKey = $('pi-api-key')
  const status = $('pi-setup-status')
  const fields = section.querySelectorAll('fieldset')
  let view = null,
    profiles = [],
    generation = 0,
    loading = false,
    locked = false,
    selected = localStorage.getItem(providerKey) || ''

  function syncDisabled() {
    newButton.disabled = locked
    providerButton.disabled = locked
    for (const fieldset of fields) fieldset.disabled = loading || locked
  }

  function select(id) {
    selected = id
    provider.value = id
    localStorage.setItem(providerKey, id)
  }

  function renderOptions(edit = '') {
    const sorted = [...profiles].sort((a, b) => a.name.localeCompare(b.name))
    provider.replaceChildren(
      new Option('使用 Pi 配置', ''),
      ...sorted.map((p) => new Option(p.name + ' · ' + p.model, p.id))
    )
    provider.value = profiles.some((p) => p.id === selected) ? selected : ''
    profile.replaceChildren(
      new Option('新增供应商', ''),
      ...sorted.map((p) => new Option(p.name, p.id))
    )
    profile.hidden = $('pi-profile-label').hidden = !sorted.length
    profile.value = edit
  }

  function fill() {
    const record = profiles.find((p) => p.id === profile.value)
    name.value = record?.name || ''
    protocol.value = record?.protocol || 'openai-completions'
    baseUrl.value = record?.baseUrl || baseUrls[protocol.value]
    model.value = record?.model || ''
    apiKey.value = ''
    setKeyHint()
  }

  function setKeyHint() {
    const record = profiles.find((p) => p.id === profile.value)
    const keepKey =
      record?.hasKey &&
      record.protocol === protocol.value &&
      record.baseUrl === baseUrl.value.trim().replace(/\/+$/, '')
    $('pi-key-hint').textContent = keepKey
      ? '留空沿用已保存的 Key'
      : '无需鉴权的服务可留空'
  }

  function show(next) {
    generation++
    loading = false
    view = next
    apiKey.value = ''
    status.textContent = ''
    newForm.hidden = next !== 'new'
    providerForm.hidden = next !== 'provider'
    newButton.setAttribute('aria-expanded', String(!newForm.hidden))
    providerButton.setAttribute('aria-expanded', String(!providerForm.hidden))
    syncDisabled()
  }

  function close(returnFocus = false) {
    if (!view) return false
    const button = view === 'new' ? newButton : providerButton
    show(null)
    if (returnFocus) {
      clearError()
      button.focus()
    }
    return true
  }

  async function open(next) {
    if (view === next) {
      close()
      return
    }
    clearError()
    show(next)
    const seq = generation
    loading = true
    syncDisabled()
    status.textContent = '正在读取 Pi 配置…'
    try {
      const config = await request({ op: 'options', agent: 'pi' })
      if (seq !== generation) return
      profiles = config.providers
      project.placeholder = config.project
      renderOptions(profiles.some((p) => p.id === selected) ? selected : '')
      fill()
      status.textContent = ''
      loading = false
      syncDisabled()
      const focus = next === 'new' ? provider : profile.hidden ? name : profile
      focus.focus()
    } catch (error) {
      if (seq === generation) {
        close()
        report(error)
      }
    }
  }

  newButton.onclick = () => open('new')
  providerButton.onclick = () => open('provider')
  provider.onchange = () => select(provider.value)
  profile.onchange = fill
  baseUrl.oninput = setKeyHint
  protocol.onchange = () => {
    if (!baseUrl.value || Object.values(baseUrls).includes(baseUrl.value))
      baseUrl.value = baseUrls[protocol.value]
    setKeyHint()
  }
  newForm.onsubmit = async (event) => {
    event.preventDefault()
    status.textContent = '正在启动本机 Pi…'
    await start({
      op: 'create',
      providerId: provider.value,
      project: project.value
    })
    status.textContent = ''
  }
  providerForm.onsubmit = (event) => {
    event.preventDefault()
    void perform(async () => {
      status.textContent = '正在保存供应商…'
      try {
        const saved = await request({
          op: 'save-provider',
          agent: 'pi',
          provider: {
            id: profile.value,
            name: name.value,
            protocol: protocol.value,
            baseUrl: baseUrl.value,
            model: model.value,
            apiKey: apiKey.value
          }
        })
        profiles = [...profiles.filter((p) => p.id !== saved.id), saved]
        select(saved.id)
        renderOptions()
        show('new')
        status.textContent = '已保存并选中 ' + saved.name
      } catch (error) {
        status.textContent = ''
        throw error
      }
      return provider
    })
  }
  return {
    show(visible) {
      close()
      section.hidden = !visible
    },
    close,
    lock(value) {
      locked = value
      syncDisabled()
    }
  }
}
