import test from 'node:test'
import assert from 'node:assert/strict'
import {
  apply as applyToolOutput,
  inject as toolOutputInject,
  name as toolOutputName,
} from '../lib/tool-output.js'
import {
  apply as applyPtcSlim,
  foldToolOutputMap,
  inject as ptcSlimInject,
  name as ptcSlimName,
} from '../lib/ptc-slim.js'

function makeCtx(extra = {}) {
  const handlers = []
  const infos = []
  const warns = []
  const registeredTools = []
  const ctx = {
    logger: { info: (m) => infos.push(m), warn: (m) => warns.push(m) },
    get: (service) => (service === 'spillStore' ? extra.spill : undefined),
    on: (event, fn) => { handlers.push({ event, fn }); return () => {} },
    tools: { register: (definition) => { registeredTools.push(definition); return () => {} } },
  }
  return { ctx, handlers, infos, warns, registeredTools }
}

function makeExec(name = 'bash') {
  return {
    name,
    callId: 'call-1',
    signal: new AbortController().signal,
    agent: { session: { header: { id: 'session-integration' } } },
  }
}

function longLog(lines = 800) {
  return Array.from({ length: lines }, (_, i) => `line ${i + 1} payload=${'x'.repeat(48)}${i === 400 ? ' ERROR boom' : ''}`).join('\n')
}

test('R1 registers one waterfall listener and no extra model tool', async () => {
  const saved = []
  const spill = {
    async saveText(input) {
      saved.push(input)
      return { locator: '/tmp/token-slip-spill.txt', bytes: input.content.length, retrievalHint: 'read it' }
    },
  }
  const { ctx, handlers, registeredTools, infos } = makeCtx({ spill })
  applyToolOutput(ctx, { maxResultTokens: 300, minSavedTokens: 50 })

  assert.equal(toolOutputName, 'token-slip-tool-output')
  assert.deepEqual(toolOutputInject, ['tools'])
  assert.equal(handlers.length, 1)
  assert.equal(handlers[0].event, 'tools/post-execute')
  assert.equal(registeredTools.length, 0)
  assert.ok(infos.some((line) => line.includes('tool-output: active')))

  const original = longLog()
  let nextCalled = false
  const decision = await handlers[0].fn(makeExec(), { isError: false, content: [{ type: 'text', text: original }] }, async () => {
    nextCalled = true
    return { kind: 'accept' }
  })
  assert.equal(nextCalled, true)
  assert.notEqual(decision.content[0].text, original)
  assert.ok(decision.content[0].text.includes('[token-slip]'))
  assert.ok(decision.content[0].text.includes('/tmp/token-slip-spill.txt'))
  assert.ok(decision.content[0].text.includes('L401'))
  assert.equal(saved.length, 1)
  assert.equal(saved[0].content, original)
})

test('R1 keeps the downstream decision when recovery storage fails', async () => {
  const spill = { async saveText() { throw new Error('disk full') } }
  const { ctx, handlers, warns } = makeCtx({ spill })
  applyToolOutput(ctx, { maxResultTokens: 300, minSavedTokens: 50 })
  const downstream = { kind: 'accept' }
  const out = await handlers[0].fn(
    makeExec(),
    { isError: false, content: [{ type: 'text', text: longLog() }] },
    async () => downstream,
  )
  assert.equal(out, downstream)
  assert.ok(warns.length >= 1)
})

test('R1 leaves configured read/user-answer tools untouched', async () => {
  let spillCalls = 0
  const spill = { async saveText() { spillCalls += 1; return { locator: '/tmp/unused.txt' } } }
  const { ctx, handlers } = makeCtx({ spill })
  applyToolOutput(ctx, { maxResultTokens: 300, minSavedTokens: 50, skipTools: ['read', 'ask_user_question'] })
  for (const tool of ['read', 'ask_user_question']) {
    const downstream = { kind: 'accept' }
    const out = await handlers[0].fn(
      makeExec(tool),
      { isError: false, content: [{ type: 'text', text: longLog() }] },
      async () => downstream,
    )
    assert.equal(out, downstream)
  }
  assert.equal(spillCalls, 0)
})

test('R1 line dictionary shrinks repeated lines and keeps a unique middle marker', async () => {
  const { ctx, handlers } = makeCtx()
  applyToolOutput(ctx, {
    maxResultTokens: 200,
    minSavedTokens: 1,
    allowLossy: false,
    lineDictionary: true,
  })
  const block = Array.from({ length: 400 }, (_, i) => `row ${String(i).padStart(4, '0')} payload=${'z'.repeat(30)}`).join('\n')
  const marker = 'VERIFY_MARKER=ANS-linedict-test'
  const original = `${block}\n${block.slice(0, 5000)}\n${marker}\n${block.slice(0, 5000)}\n${block}`
  const decision = await handlers[0].fn(
    makeExec('bash'),
    { isError: false, content: [{ type: 'text', text: original }] },
    async () => ({ kind: 'accept' }),
  )
  assert.ok(decision.content[0].text.length < original.length)
  assert.ok(decision.content[0].text.includes('[token-slip] line dictionary'))
  assert.ok(decision.content[0].text.includes(marker))
})

const SDK = [
  'interface ToolArgsMap {',
  '  read: { path?: string };',
  '  exit_plan_mode: { plan: string };',
  '}',
  '',
  'interface ToolOutputMap {',
  '  read: string;',
  '  exit_plan_mode: string;',
  '}',
  '',
  'type ToolName = keyof ToolOutputMap',
  '',
  'declare const tools: {',
  '  read(args: ToolArgsMap["read"]): Promise<string>;',
  '};',
].join('\n')

test('R2 folds only ToolOutputMap and keeps arguments and tools intact', () => {
  const folded = foldToolOutputMap(SDK)
  assert.equal(folded.changed, true)
  assert.ok(folded.savedChars > 0)
  assert.ok(folded.text.includes('type ToolOutputMap = { [K in keyof ToolArgsMap]: unknown };'))
  assert.ok(!folded.text.includes('interface ToolOutputMap {'))
  assert.ok(folded.text.includes('interface ToolArgsMap {'))
  assert.ok(folded.text.includes('read: { path?: string };'))
  assert.ok(folded.text.includes('type ToolName = keyof ToolOutputMap'))
  assert.ok(folded.text.includes('declare const tools: {'))
  assert.ok(folded.text.includes('read(args: ToolArgsMap["read"]): Promise<string>;'))

  const alreadyFolded = foldToolOutputMap(folded.text)
  assert.equal(alreadyFolded.changed, false)
  assert.equal(alreadyFolded.text, folded.text)
  const truncated = foldToolOutputMap('interface ToolOutputMap { read: string;')
  assert.equal(truncated.changed, false)
  assert.equal(truncated.text, 'interface ToolOutputMap { read: string;')
})

test('R2 registers a prompt assembly listener that transforms the final presentation', async () => {
  const { ctx, handlers } = makeCtx()
  applyPtcSlim(ctx, { mode: 'on' })
  assert.equal(ptcSlimName, 'token-slip-ptc-slim')
  assert.deepEqual(ptcSlimInject, ['systemPrompt'])
  assert.equal(handlers.length, 1)
  assert.equal(handlers[0].event, 'system-prompt/assemble')

  const assembly = {
    sections: [
      { name: 'tools:sdk', text: SDK },
      { name: 'persona', text: 'keep me' },
    ],
  }
  let nextCalled = false
  const out = await handlers[0].fn(assembly, {}, async () => {
    nextCalled = true
    return assembly
  })
  assert.equal(nextCalled, true)
  assert.equal(out.sections[1], assembly.sections[1])
  assert.ok(out.sections[0].text.includes('type ToolOutputMap = { [K in keyof ToolArgsMap]: unknown };'))
})
