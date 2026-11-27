import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'

const maxBody = 256 * 1024
const idPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/

export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    fail(415, '需要 JSON 请求')
  if (Number(req.headers['content-length']) > maxBody)
    fail(413, '请求过大，请更新侧栏或缩小识别区域')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBody) fail(413, '请求过大，请更新侧栏或缩小识别区域')
    chunks.push(chunk)
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString())
    if (input && typeof input === 'object' && !Array.isArray(input))
      return input
  } catch {
    /* invalid JSON */
  }
  fail(400, '请求格式无效')
}

export function parseQuestion(body) {
  if (typeof body.id !== 'string' || !idPattern.test(body.id))
    fail(400, '请求编号无效')
  if (
    typeof body.question !== 'string' ||
    !body.question.trim() ||
    body.question.length > 12000
  )
    fail(400, '请输入 1–12000 字的问题')
  if (body.image != null && body.image !== '')
    fail(422, '请重新加载 AI Eye 浏览器扩展，在浏览器中识字后发送。')
  const hasOcr = body.ocrText !== undefined
  if (
    hasOcr &&
    (typeof body.ocrText !== 'string' ||
      !body.ocrText.trim() ||
      body.ocrText.length > 32000)
  )
    fail(422, '需要 1–32000 字的 OCR 结果，请框选需要识别的区域。')
  const id = body.id
  const question = body.question.trim()
  const text = hasOcr
    ? question + '\n\n[IMAGE OCR TEXT]\n' + body.ocrText.trim()
    : question
  return { id, question, text, hasOcr }
}

export async function listenLocal({ state, question, cancel, info, history }) {
  const token = randomBytes(24).toString('base64url')
  const bearer = Buffer.from('Bearer ' + token)
  let port
  let lastSeen = Date.now()
  const server = http.createServer(async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(data === undefined ? undefined : JSON.stringify(data))
    }
    try {
      if (req.headers.host !== '127.0.0.1:' + port) fail(403, 'Host 无效')
      const origin = req.headers.origin
      if (origin && !extensionOrigin.test(origin)) fail(403, '来源无效')
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
      }
      if (req.method === 'OPTIONS') {
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type'
        )
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST')
        return reply(204)
      }
      const given = Buffer.from(req.headers.authorization || '')
      if (given.length !== bearer.length || !timingSafeEqual(given, bearer))
        fail(401, '配对码已失效')
      if (req.url !== '/session') lastSeen = Date.now()
      if (req.method === 'GET' && req.url === '/state')
        return reply(200, state())
      if (req.method === 'GET' && req.url === '/session' && info)
        return reply(200, { ...info(), lastSeen })
      if (
        history &&
        req.method === 'GET' &&
        req.url.split('?')[0] === '/history'
      ) {
        const params = new URL(req.url, 'http://127.0.0.1').searchParams
        if ((params.get('before')?.length || 0) > 8192)
          fail(400, '无效的历史游标')
        try {
          return reply(200, await history(params.get('before')))
        } catch (error) {
          fail(error.status || 503, error.message || '无法读取会话历史')
        }
      }
      if (req.method === 'POST' && req.url === '/question')
        return reply(await question(await readBody(req)), { ok: true })
      if (req.method === 'POST' && req.url === '/cancel') {
        await cancel(await readBody(req))
        return reply(200, { ok: true })
      }
      fail(404, '未知请求')
    } catch (e) {
      if (!res.destroyed && !res.headersSent)
        reply(e.status || 500, { error: e.status ? e.message : '本地会话出错' })
    }
  })
  server.requestTimeout = 20000
  server.headersTimeout = 10000
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  port = server.address().port
  return {
    port,
    token,
    async close() {
      if (!server.listening) return
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
  }
}
