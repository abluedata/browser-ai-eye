import { endianness } from 'node:os'
import { sessionService } from './sessions.mjs'

const app = sessionService()
let buffer = Buffer.alloc(0)
const little = endianness() === 'LE'
function reply(value) {
  const body = Buffer.from(JSON.stringify(value))
  const header = Buffer.alloc(4)
  if (little) header.writeUInt32LE(body.length)
  else header.writeUInt32BE(body.length)
  process.stdout.write(Buffer.concat([header, body]))
}
async function handle(text) {
  let msg
  try {
    msg = JSON.parse(text)
    const data = await app.handle(msg)
    reply({ requestId: msg.requestId, data })
  } catch (e) {
    reply({ requestId: msg?.requestId, error: e.message })
  }
}
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (buffer.length >= 4) {
    const length = little ? buffer.readUInt32LE() : buffer.readUInt32BE()
    if (length > 65536) {
      void shutdown()
      return
    }
    if (buffer.length < length + 4) return
    const text = buffer.toString('utf8', 4, length + 4)
    buffer = buffer.subarray(length + 4)
    void handle(text)
  }
})
let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  try {
    await app.close()
  } finally {
    process.exit(0)
  }
}
process.stdin.on('end', shutdown)
process.stdout.on('error', shutdown)
process.on('SIGTERM', shutdown)
