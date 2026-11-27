import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { liveDirectory, livePiSessions } from '../pi/registry.ts'

function launch(row) {
  const extension = fileURLToPath(new URL('../pi/index.ts', import.meta.url))
  const child = spawn(
    process.env.AI_EYE_PI_BIN || 'pi',
    ['--mode', 'rpc', '--session', row.file, '-e', extension],
    {
      cwd: row.project,
      stdio: ['pipe', 'pipe', 'ignore']
    }
  )
  return new Promise((resolve, reject) => {
    let ready = false
    const stop = () => {
      child.stdin.end()
      child.kill()
    }
    const failed = (error) => {
      clearTimeout(timer)
      if (!ready) {
        stop()
        reject(error)
      }
    }
    const timer = setTimeout(
      () =>
        failed(
          Error('Pi 恢复会话超时。可在原 Pi 终端执行 /reload 后刷新列表。')
        ),
      25000
    )
    child.once('error', (error) =>
      failed(
        Error(
          error.code === 'ENOENT'
            ? '找不到 Pi 或会话项目目录，请确认本机 Pi 安装和原项目路径。'
            : error.message
        )
      )
    )
    child.once('exit', () => failed(Error('Pi 已退出，未能恢复该会话。')))
    child.stdin.on('error', failed)
    const write = (value) => child.stdin.write(JSON.stringify(value) + '\n')
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        return
      }
      if (m.type === 'response' && m.id === 'identity') {
        if (m.data?.sessionId !== row.id)
          return failed(Error('Pi 返回了不同的会话，已停止连接。'))
        write({ id: 'pair', type: 'prompt', message: '/ai-eye' })
      }
      if (m.type === 'extension_ui_request') {
        const pair =
          m.method === 'notify' &&
          /^AI Eye 配对码\s+(\d+)\.([\w-]{32})\s*$/.exec(m.message || '')
        if (pair && !ready) {
          ready = true
          clearTimeout(timer)
          resolve({ port: Number(pair[1]), token: pair[2], close: stop, child })
        } else if (
          ['confirm', 'select', 'input', 'editor'].includes(m.method)
        ) {
          // An unattended historical session must never grant a permission prompt for the user.
          write({ type: 'extension_ui_response', id: m.id, cancelled: true })
        }
      }
    })
    write({ type: 'get_state', id: 'identity' })
  })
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
