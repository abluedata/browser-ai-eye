import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_FONT_SIZE,
  formatProjectName,
  normalizeFontSize,
  parseAnswerBlocks,
  parsePair,
  shortcutHints
} from '../chrome/format.js'

const sampleToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'

test('parsePair extracts a single valid code from raw or copied Pi notifications', () => {
  assert.deepEqual(parsePair('54321.' + sampleToken), {
    port: 54321,
    token: sampleToken
  })
  assert.deepEqual(parsePair('  AI Eye 配对码  8080.' + sampleToken + '  '), {
    port: 8080,
    token: sampleToken
  })
  assert.deepEqual(parsePair('「9000.' + sampleToken + '」'), {
    port: 9000,
    token: sampleToken
  })
  // Duplicate identical paste should still resolve cleanly.
  assert.deepEqual(parsePair(`9000.${sampleToken}\n9000.${sampleToken}`), {
    port: 9000,
    token: sampleToken
  })
})

test('parsePair rejects invalid ports, malformed tokens, and conflicting codes', () => {
  for (const bad of [
    '',
    '0.' + sampleToken,
    '65536.' + sampleToken,
    '8080.too-short',
    '8080.' + sampleToken + 'X',
    `8080.${sampleToken} 8081.${sampleToken}`
  ]) {
    assert.throws(() => parsePair(bad), /未识别到有效配对码/)
  }
})

test('parseAnswerBlocks splits paragraphs, preserves code indentation, and handles streaming fences', () => {
  const md = [
    '检查 `src/mapper/SupplierMapper.xml` 第 12 行。',
    '',
    '```sql',
    'SELECT supplier_code',
    '  FROM supplier',
    '',
    ' WHERE id_del = 0',
    '```',
    '',
    '第一行\n第二行 `ID_DEL`'
  ].join('\n')

  const blocks = parseAnswerBlocks(md)
  assert.equal(blocks.length, 3)

  assert.equal(blocks[0].type, 'paragraph')
  assert.deepEqual(blocks[0].spans, [
    { type: 'text', value: '检查 ' },
    { type: 'code', value: 'src/mapper/SupplierMapper.xml' },
    { type: 'text', value: ' 第 12 行。' }
  ])

  assert.equal(blocks[1].type, 'code')
  assert.equal(blocks[1].lang, 'sql')
  assert.equal(blocks[1].closed, true)
  assert.equal(
    blocks[1].text,
    'SELECT supplier_code\n  FROM supplier\n\n WHERE id_del = 0'
  )

  assert.equal(blocks[2].type, 'paragraph')
  assert.deepEqual(blocks[2].spans, [
    { type: 'text', value: '第一行\n第二行 ' },
    { type: 'code', value: 'ID_DEL' }
  ])

  const streaming = parseAnswerBlocks('说明中\n\n```ts\nconst x = 1\n  const y = `raw')
  assert.equal(streaming.length, 2)
  assert.equal(streaming[1].type, 'code')
  assert.equal(streaming[1].lang, 'ts')
  assert.equal(streaming[1].closed, false)
  assert.equal(streaming[1].text, 'const x = 1\n  const y = `raw')

  const unclosedInline = parseAnswerBlocks('正在输出 `partial_col')
  assert.deepEqual(unclosedInline[0].spans, [
    { type: 'text', value: '正在输出 `partial_col' }
  ])

  const mixedFence = parseAnswerBlocks('```sql\nSELECT 1;\n`~~\nSELECT 2;\n```')
  assert.equal(mixedFence.length, 1)
  assert.equal(mixedFence[0].type, 'code')
  assert.equal(mixedFence[0].closed, true)
  assert.equal(mixedFence[0].text, 'SELECT 1;\n`~~\nSELECT 2;')
})

test('formatProjectName and shortcutHints handle paths and OS labels', () => {
  assert.equal(formatProjectName('/Users/dev/demo-app/'), 'demo-app')
  assert.equal(formatProjectName('C:\\repo\\erp\\'), 'erp')
  assert.equal(formatProjectName('/'), '/')
  assert.equal(shortcutHints(true).capture, 'Option+Shift+S')
  assert.equal(shortcutHints(false).capture, 'Alt+Shift+S')
  const windows = shortcutHints(false, true)
  assert.equal(windows.capture, 'Alt+C')
  assert.equal(windows.captureCompact, 'Alt+C')
  assert.equal(windows.captureKey, 'Alt+C')
  assert.equal(windows.search, 'Alt+K')
  assert.equal(windows.searchKey, 'Alt+K')
})

test('normalizeFontSize validates preset keys and falls back to default', () => {
  assert.equal(DEFAULT_FONT_SIZE, 'md')
  assert.equal(normalizeFontSize('sm'), 'sm')
  assert.equal(normalizeFontSize('md'), 'md')
  assert.equal(normalizeFontSize('lg'), 'lg')
  assert.equal(normalizeFontSize('xl'), 'md')
  assert.equal(normalizeFontSize(null), 'md')
  assert.equal(normalizeFontSize(undefined), 'md')
})
