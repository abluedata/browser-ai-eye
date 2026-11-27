// A local MCP fixture that reads one known file in the temporary test project.
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.id === undefined) continue
  let result
  switch (m.method) {
    case 'initialize':
      result = {
        protocolVersion: m.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1.0.0' }
      }
      break
    case 'tools/list':
      result = {
        tools: [
          {
            name: 'lookup',
            description: 'Read fixture SQL',
            inputSchema: { type: 'object', properties: {} }
          }
        ]
      }
      break
    case 'tools/call':
      result = {
        content: [{ type: 'text', text: readFileSync('supplier.sql', 'utf8') }]
      }
      break
    default:
      result = {}
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
}
