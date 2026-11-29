import WebSocket from 'ws'
import { connect } from 'node:net'
import { EventEmitter, once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnAgent } from './process.mjs'

async function connectSharedCodex() {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex')
  const socket = join(home, 'app-server-control', 'app-server-control.sock')
  // Connect to the resolved path because macOS limits the length of Unix socket addresses.
  try {
    const endpoint = await realpath(socket)
    const candidate = new WebSocket('ws://localhost/', {
      createConnection(_options, done) {
        const stream = connect(endpoint)
        stream.once('error', done)
        stream.once('connect', () => {
          stream.removeListener('error', done)
          done(null, stream)
        })
      },
      handshakeTimeout: 5000,
      perMessageDeflate: false
    })
    await once(candidate, 'open')
    return candidate
  } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error
  }
}

export async function connectCodex() {
  // Node exposes named pipes on Windows, while Codex uses a Unix socket.
  const ws = process.platform === 'win32' ? null : await connectSharedCodex()
  const rpc = new EventEmitter()
  const pending = new Map()
  let serial = 0
  let failure
  let write
  function lost(error) {
    if (failure) return
    failure = error
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
    rpc.emit('disconnect', error)
  }
  if (ws) {
    ws.on('error', lost)
    ws.on('close', () =>
      lost(new Error('本机 Codex 服务已断开，请重新选择会话。'))
    )
    ws.on('message', (bytes) => receive(bytes.toString()))
    write = (msg) => ws.send(JSON.stringify(msg))
    rpc.close = () => ws.close()
  } else {
    const child = spawnAgent(
      process.env.AI_EYE_CODEX_BIN || 'codex',
      ['app-server', '--listen', 'stdio://'],
      { stdio: ['pipe', 'pipe', 'ignore'] }
    )
    const closed = new Promise((resolve) => child.once('close', resolve))
    child.once('error', (e) =>
      lost(
        new Error(
          e.code === 'ENOENT'
            ? '本机找不到 codex，请安装 Codex CLI 后重新安装连接器。'
            : e.message
        )
      )
    )
    child.once('exit', () =>
      lost(new Error('本机 Codex 服务已断开，请重新选择会话。'))
    )
    child.stdin.on('error', lost)
    createInterface({ input: child.stdout }).on('line', receive)
    write = (msg) => child.stdin.write(JSON.stringify(msg) + '\n')
    rpc.close = async () => {
      child.stdin.end()
      // Let the agent release its session writer before stopping its launcher.
      const timeout = setTimeout(() => child.kill(), 2500)
      try {
        await closed
      } finally {
        clearTimeout(timeout)
      }
    }
  }
  rpc.request = (method, params) =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure)
      const id = ++serial
      const timer = setTimeout(
        () => {
          pending.delete(id)
          reject(new Error('本机 Codex 响应超时（' + method + '）'))
        },
        method === 'initialize' ? 12000 : 30000
      )
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        }
      })
      write({ method, params, id })
    })
  function receive(line) {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (!msg.method && msg.id != null) {
      const request = pending.get(msg.id)
      if (!request) return
      pending.delete(msg.id)
      if (msg.error)
        request.reject(
          Object.assign(new Error(msg.error.message || 'Codex 请求失败'), {
            code: msg.error.code
          })
        )
      else request.resolve(msg.result)
    } else if (msg.method && msg.id == null) {
      rpc.emit('notification', msg.method, msg.params || {})
    } else if (msg.method) {
      // Another client owns interactive requests and dynamic tools on the shared server.
      if (ws) return
      write({
        id: msg.id,
        error: { code: -32601, message: '此操作需要在 Codex 客户端中处理。' }
      })
    }
  }
  try {
    await rpc.request('initialize', {
      clientInfo: { name: 'ai_eye', title: 'AI Eye', version: '0.5.0' },
      capabilities: { experimentalApi: true }
    })
    write({ method: 'initialized' })
    return rpc
  } catch (error) {
    await rpc.close()
    throw error
  }
}
