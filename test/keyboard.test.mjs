import test from 'node:test'
import assert from 'node:assert/strict'
import { panelShortcut } from '../chrome/keyboard.js'

test('Enter sends from the composer, while modified Enter and IME confirmation stay native', () => {
  const enter = { key: 'Enter', code: 'Enter' }
  for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
    assert.equal(panelShortcut({ ...enter, ...modifiers }, true), 'send')
  }
  for (const modifiers of [
    { shiftKey: true },
    { altKey: true },
    { isComposing: true },
    { keyCode: 229 }
  ]) {
    assert.equal(panelShortcut({ ...enter, ...modifiers }, true), undefined)
  }
  assert.equal(panelShortcut(enter, false), undefined)
})

test('capture uses the physical S key on macOS and Escape respects the input method', () => {
  assert.equal(
    panelShortcut(
      { key: 'Í', code: 'KeyS', altKey: true, shiftKey: true },
      false
    ),
    'capture'
  )
  assert.equal(panelShortcut({ key: 'Escape' }, true), 'escape')
  assert.equal(
    panelShortcut({ key: 'Escape', isComposing: true }, true),
    undefined
  )
  assert.equal(
    panelShortcut({ key: 'Escape', defaultPrevented: true }, true),
    undefined
  )
})

test('Windows search and capture use Alt without Shift and respect IME input', () => {
  for (const [letter, action] of [['K', 'search'], ['C', 'capture']]) {
    const event = { key: letter.toLowerCase(), code: 'Key' + letter, altKey: true }
    assert.equal(panelShortcut(event, true, true), action)
    for (const modifiers of [
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { isComposing: true },
      { keyCode: 229 },
      { defaultPrevented: true }
    ]) {
      assert.equal(panelShortcut({ ...event, ...modifiers }, true, true), undefined)
    }
  }
  assert.equal(
    panelShortcut({ key: 'S', code: 'KeyS', altKey: true, shiftKey: true }, true, true),
    undefined
  )
  const key = { key: 'k', code: 'KeyK' }
  assert.equal(panelShortcut({ ...key, ctrlKey: true }, false, true), undefined)
  assert.equal(panelShortcut({ ...key, ctrlKey: true }, false), 'search')
  assert.equal(panelShortcut({ ...key, metaKey: true }, false), 'search')
})
