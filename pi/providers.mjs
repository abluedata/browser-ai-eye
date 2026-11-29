import { randomUUID } from 'node:crypto'
import {
  mkdir, readFile, readdir, rename, unlink, writeFile
} from 'node:fs/promises'
import { join } from 'node:path'

const protocols = ['openai-completions', 'openai-responses', 'deepseek']
const profileId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export const providerId = (id) => 'ai-eye-' + id

function field(value, label, limit, optional = false) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (
    (value != null && typeof value !== 'string') ||
    (!text && !optional) ||
    text.length > limit ||
    /[\u0000-\u001f\u007f]/.test(text)
  )
    throw Error(label + '格式无效')
  return text
}

function baseAddress(value, protocol) {
  const raw = field(value, 'API 地址', 2048)
  let url
  try {
    url = new URL(raw)
  } catch {
    throw Error('请输入有效的 API 地址')
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('API 地址须为 HTTP 或 HTTPS 基础地址')
  const endpoint = protocol === 'openai-responses' ? '/responses' : '/chat/completions'
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (url.pathname.endsWith(endpoint))
    url.pathname = url.pathname.slice(0, -endpoint.length)
  return url.href.replace(/\/+$/, '')
}

export async function readProvider(dir, id) {
  if (typeof id !== 'string' || !profileId.test(id))
    throw Error('无效的供应商配置 ID')
  let source
  try {
    source = await readFile(join(dir, id + '.json'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('供应商配置已移除，请重新选择')
    throw error
  }
  try {
    const profile = JSON.parse(source)
    if (profile?.id === id && protocols.includes(profile.protocol))
      return profile
  } catch {
    /* JSON parser errors can include part of the file contents. */
  }
  throw Error('本机供应商配置格式无效')
}

export async function listProviders(dir) {
  const files = await readdir(dir).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return Promise.all(
    files
      .filter((file) => file.endsWith('.json') && profileId.test(file.slice(0, -5)))
      .map((file) => readProvider(dir, file.slice(0, -5)))
  )
}

export function publicProvider({ id, name, protocol, baseUrl, model, apiKey }) {
  return { id, name, protocol, baseUrl, model, hasKey: Boolean(apiKey) }
}

export async function saveProvider(dir, config) {
  if (!config || !protocols.includes(config.protocol))
    throw Error('请选择受支持的接口协议')
  const protocol = config.protocol
  const name = field(config.name, '供应商名称', 80)
  const model = field(config.model, '模型 ID', 200)
  const baseUrl = baseAddress(config.baseUrl, protocol)
  const key = field(config.apiKey, 'API Key', 4096, true)
  const previous = config.id ? await readProvider(dir, config.id) : null
  const sameEndpoint =
    previous?.baseUrl === baseUrl && previous.protocol === protocol
  const apiKey = key || (sameEndpoint ? previous.apiKey : '')
  const id = previous?.id || randomUUID()
  const profile = { id, name, protocol, baseUrl, model, apiKey }

  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temporary = join(dir, randomUUID() + '.tmp')
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { mode: 0o600 })
    await rename(temporary, join(dir, id + '.json'))
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
  return publicProvider(profile)
}

export function registerProvider(pi, profile) {
  const deepseek = profile.protocol === 'deepseek'
  // Pi configuration values interpret dollar substitutions and leading shell commands.
  const key = (profile.apiKey || 'unused').replaceAll('$', () => '$$')
  pi.registerProvider(providerId(profile.id), {
    name: profile.name,
    baseUrl: profile.baseUrl,
    api: deepseek ? 'openai-completions' : profile.protocol,
    apiKey: key.startsWith('!') ? '$' + key : key,
    models: [
      {
        id: profile.model,
        name: profile.model,
        reasoning: deepseek,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
        ...(deepseek && {
          compat: {
            thinkingFormat: 'deepseek',
            maxTokensField: 'max_tokens',
            supportsStore: false,
            supportsDeveloperRole: false,
            requiresReasoningContentOnAssistantMessages: true
          }
        })
      }
    ]
  })
}
