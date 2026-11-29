import { createHash } from 'node:crypto'
import {
  access, mkdir, open, readFile, realpath, stat, unlink
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { providerId } from '../pi/providers.mjs'
import { liveDirectory, livePiSessions } from '../pi/registry.ts'
import { spawnAgent } from './process.mjs'

export const piProject = resolve(fileURLToPath(new URL('..', import.meta.url)))
const extension = fileURLToPath(new URL('../pi/index.ts', import.meta.url))

function localPath(path) {
  return /^~[/\\]/.test(path)
    ? resolve(homedir(), path.slice(2))
    : resolve(piProject, path)
}

export function piLocations() {
  const customAgent = process.env.PI_CODING_AGENT_DIR
  const customSessions = process.env.PI_CODING_AGENT_SESSION_DIR
  const agentDir = customAgent
    ? localPath(customAgent)
    : join(piProject, 'pi', 'agent')
  const sessionsDir = customSessions
    ? localPath(customSessions)
    : join(agentDir, 'sessions')
  const locations = [{ agentDir, sessionsDir }]
  if (!customAgent && !customSessions) {
    const legacyAgent = join(homedir(), '.pi', 'agent')
    locations.push({
      agentDir: legacyAgent,
      sessionsDir: join(legacyAgent, 'sessions')
    })
  }
  return locations
}

export function piProviderDir() {
  return join(piLocations()[0].agentDir, 'ai-eye-providers')
}

export function piRpcCommand(args, override = process.env.AI_EYE_PI_BIN) {
  if (override) {
    const custom = /[/\\]/.test(override) ? localPath(override) : override
    if (['.js', '.mjs', '.cjs'].includes(extname(custom).toLowerCase()))
      return [process.execPath, [localPath(custom), '--mode', 'rpc', ...args]]
    return [custom, ['--mode', 'rpc', ...args]]
  }
  let entry
  try {
    entry = fileURLToPath(
      import.meta.resolve('@earendil-works/pi-coding-agent/rpc-entry')
    )
  } catch {
    throw Error('项目内置 Pi 未就绪，请在 AI Eye 项目目录执行 npm ci。')
  }
  return [process.execPath, [entry, ...args]]
}

function launch(row, profile) {
  const primary = piLocations()[0]
  const args = ['-e', extension]
  if (row.file) args.push('--session', row.file)
  const provider = profile && providerId(profile.id)
  if (profile) args.push('--model', provider + '/' + profile.model)
  const [command, argv] = piRpcCommand(args)
  const child = spawnAgent(command, argv, {
    cwd: row.project,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: row.agentDir || primary.agentDir,
      PI_CODING_AGENT_SESSION_DIR: row.sessionsDir || primary.sessionsDir,
      AI_EYE_PI_PROVIDERS: row.file || profile ? piProviderDir() : '',
      AI_EYE_PI_PROVIDER_ID: profile?.id || ''
    },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  return new Promise((resolve, reject) => {
    let settled = false
    let identity
    const stop = () => {
      child.stdin.end()
      child.kill()
    }
    const failed = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stop()
      reject(error)
    }
    const timer = setTimeout(
      () => failed(Error('Pi 启动超时，请检查工作目录和 Pi 配置。')),
      25000
    )
    child.once('error', (error) =>
      failed(
        Error(
          error.code === 'ENOENT'
            ? '找不到 Pi 运行程序或工作目录，请检查项目依赖和 Pi 路径配置。'
            : error.message
        )
      )
    )
    child.once('exit', () =>
      failed(
        Error(
          profile
            ? 'Pi 未能启动所选模型，请检查供应商配置和模型 ID。'
            : 'Pi 已退出，请检查 Pi 配置和工作目录。'
        )
      )
    )
    child.stdin.on('error', failed)
    const write = (value) => child.stdin.write(JSON.stringify(value) + '\n')
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        return
      }
      if (!settled && m.type === 'response' && m.id === 'identity') {
        identity = m.data
        if (!identity?.sessionId || (row.id && identity.sessionId !== row.id))
          return failed(Error('Pi 返回了不同的会话，已停止连接。'))
        if (
          profile &&
          (identity.model?.provider !== provider || identity.model?.id !== profile.model)
        )
          return failed(Error('Pi 未能选择配置中的模型，请检查供应商配置。'))
        if (!row.file && !identity.model)
          return failed(Error('请先在侧栏配置供应商，或为本机 Pi 配置模型。'))
        write({ id: 'pair', type: 'prompt', message: '/ai-eye' })
      }
      if (m.type === 'extension_ui_request') {
        const pair =
          m.method === 'notify' &&
          /^AI Eye 配对码\s+(\d+)\.([\w-]{32})\s*$/.exec(m.message || '')
        if (pair && identity && !settled) {
          settled = true
          clearTimeout(timer)
          resolve({
            port: Number(pair[1]),
            token: pair[2],
            sessionId: identity.sessionId,
            title: identity.sessionName || '',
            close: stop,
            child
          })
        } else if (
          ['confirm', 'select', 'input', 'editor'].includes(m.method)
        ) {
          // The user can handle permission prompts in a Pi terminal.
          write({ type: 'extension_ui_response', id: m.id, cancelled: true })
        }
      }
    })
    write({ type: 'get_state', id: 'identity' })
  })
}

export async function createPi(project = '', profile) {
  if (
    typeof project !== 'string' ||
    project.length > 4096 ||
    project.includes('\0')
  )
    throw Error('无效的 Pi 工作目录')
  let cwd
  try {
    cwd = await realpath(localPath(project.trim()))
    if (!(await stat(cwd)).isDirectory()) throw Error()
  } catch {
    throw Error('Pi 工作目录不存在或无法访问')
  }
  const endpoint = await launch({ project: cwd }, profile)
  return { ...endpoint, project: cwd }
}

// Two browser profiles may select the same saved session simultaneously. Give only one
// permission to launch it, then reconnect the other to the published live bridge.
export async function openPi(row) {
  async function existing() {
    const records = (await livePiSessions()).filter(
      (x) => x.id === row.id && x.project === row.project
    )
    const online = records.filter((x) => x.connection)
    if (online.length > 1)
      throw Error(
        '多个 Pi 终端打开了这份会话，请使用目标终端的 /ai-eye 配对码。'
      )
    if (online.length) return online[0].connection
    if (records.some((x) => x.availability === 'paused'))
      throw Error('该终端已暂停连接，请在原 Pi 中执行 /ai-eye 后刷新。')
    if (records.length) throw Error('原 Pi 终端暂时未响应，请稍后刷新。')
  }
  const current = await existing()
  if (current) return current
  if (row.file && !row.project)
    throw Error(
      '这份旧会话没有记录项目路径。请在原项目的 Pi 中打开它，再刷新列表。'
    )
  if (!row.file) throw Error('该 Pi 会话已关闭，刷新列表后重试。')
  await access(row.file)
  await access(row.project)
  const dir = liveDirectory()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const lock = join(
    dir,
    createHash('sha256')
      .update(JSON.stringify([row.project, row.id]))
      .digest('hex') + '.launch'
  )
  const until = Date.now() + 32000
  while (Date.now() < until) {
    let fd
    try {
      fd = await open(lock, 'wx', 0o600)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    if (fd) {
      try {
        await fd.writeFile(String(process.pid))
        return (await existing()) || (await launch(row))
      } finally {
        await fd.close()
        await unlink(lock).catch(() => {})
      }
    }
    const connected = await existing()
    if (connected) return connected
    const owner = Number(await readFile(lock, 'utf8').catch(() => ''))
    if (Number.isInteger(owner) && owner > 0) {
      try {
        process.kill(owner, 0)
      } catch (e) {
        if (e.code === 'ESRCH') await unlink(lock).catch(() => {})
      }
    }
    await delay(160)
  }
  throw Error('另一个浏览器正在连接此 Pi 会话，请稍后重试。')
}
