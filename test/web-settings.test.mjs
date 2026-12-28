import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
  MAX_BODY_BYTES,
  WEB_SETTINGS_PATH,
  registerWebSettings,
} from '../lib/web-settings.js'
import {
  DEFAULT_THRESHOLD,
  readPublicEngineStats,
  readSettings,
  settingsFile,
  writeSettings,
} from '../lib/shared.js'
import { apply } from '../lib/index.js'

function makeOps(initial = { enabled: true, threshold: DEFAULT_THRESHOLD }) {
  const state = { settings: { ...initial }, stats: null }
  const calls = []
  return {
    state,
    calls,
    ops: {
      async getState() {
        calls.push(['getState'])
        return state
      },
      async setThreshold(threshold) {
        calls.push(['setThreshold', threshold])
        state.settings = { ...state.settings, threshold }
        return state
      },
      async setEnabled(enabled) {
        calls.push(['setEnabled', enabled])
        state.settings = { ...state.settings, enabled }
        return state
      },
      async resetThreshold() {
        calls.push(['resetThreshold'])
        state.settings = { ...state.settings, threshold: DEFAULT_THRESHOLD }
        return state
      },
    },
  }
}

function mountRoute(ops) {
  let route
  let effects = 0
  const ctx = {
    logger: { warn() {} },
    effect(fn) {
      effects += 1
      return fn()
    },
    webServer: {
      register(definition) {
        route = definition
        return () => {}
      },
    },
  }
  registerWebSettings(ctx, ops)
  return { route, getEffects: () => effects }
}

function makeRequest({ method = 'GET', body, headers = {}, omitLength = false } = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  request.method = method
  request.headers = { ...headers }
  if (body !== undefined && !omitLength && request.headers['content-length'] === undefined) {
    request.headers['content-length'] = String(Buffer.byteLength(body))
  }
  return request
}

function makeResponse() {
  return {
    statusCode: undefined,
    headers: undefined,
    body: '',
    destroyed: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    end(body) {
      this.body += body ?? ''
    },
    on() {},
    off() {},
  }
}

async function call(route, options) {
  const request = makeRequest(options)
  const response = makeResponse()
  await route.handler(request, response)
  return {
    request,
    response,
    json: response.body ? JSON.parse(response.body) : null,
  }
}

function makeErroringRequest() {
  const request = new Readable({
    read() {
      setImmediate(() => this.destroy(new Error('read failed')))
    },
  })
  request.method = 'POST'
  request.headers = { 'content-type': 'application/json' }
  return request
}

function withTempHome(fn) {
  const previous = process.env.DSH_HOME
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-context-compressor-test-'))
  process.env.DSH_HOME = home
  try {
    return fn(home)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(home, { recursive: true, force: true })
  }
}

test('web settings route registers as an authenticated exact route under one effect', () => {
  const harness = makeOps()
  const { route, getEffects } = mountRoute(harness.ops)
  assert.equal(getEffects(), 1)
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, WEB_SETTINGS_PATH)
  assert.equal(route.auth, 'required')
  assert.equal(typeof route.handler, 'function')
})

test('web settings GET returns settings, stats and bounds without caching', async () => {
  const harness = makeOps({ enabled: false, threshold: 33 })
  const stats = {
    v: 1,
    updatedAt: 1000,
    totals: { pruneEvents: 1, summaryEvents: 2, prunedNodes: 3, summaryNodes: 4, savedTokens: 500 },
    last: null,
  }
  harness.state.stats = stats
  const { route } = mountRoute(harness.ops)
  const { response, json } = await call(route, { method: 'GET' })
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.deepEqual(json, {
    settings: { enabled: false, threshold: 33 },
    stats,
    bounds: { min: 10, max: 95, defaultValue: DEFAULT_THRESHOLD },
  })
  assert.deepEqual(harness.calls, [['getState']])
})

test('web settings POST applies setThreshold with a JSON charset header', async () => {
  const harness = makeOps()
  const { route } = mountRoute(harness.ops)
  const body = JSON.stringify({ action: 'setThreshold', threshold: 22 })
  const { response, json } = await call(route, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
  assert.equal(response.statusCode, 200)
  assert.equal(json.settings.threshold, 22)
  assert.deepEqual(harness.calls, [['setThreshold', 22]])
})

test('web settings POST rejects invalid thresholds without calling an operation', async () => {
  for (const threshold of [9, 96, 15.5, '15', null, true]) {
    const harness = makeOps()
    const { route } = mountRoute(harness.ops)
    const { response, json } = await call(route, {
      method: 'POST',
      body: JSON.stringify({ action: 'setThreshold', threshold }),
      headers: { 'content-type': 'application/json' },
    })
    assert.equal(response.statusCode, 400)
    assert.equal(json.error, 'invalid_threshold')
    assert.deepEqual(harness.calls, [])
  }
})

test('web settings POST applies setEnabled and resetThreshold', async () => {
  const harness = makeOps({ enabled: true, threshold: 40 })
  const { route } = mountRoute(harness.ops)
  const disabled = await call(route, {
    method: 'POST',
    body: JSON.stringify({ action: 'setEnabled', enabled: false }),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(disabled.response.statusCode, 200)
  assert.equal(disabled.json.settings.enabled, false)
  const reset = await call(route, {
    method: 'POST',
    body: JSON.stringify({ action: 'resetThreshold' }),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(reset.response.statusCode, 200)
  assert.equal(reset.json.settings.threshold, DEFAULT_THRESHOLD)
  assert.deepEqual(harness.calls, [['setEnabled', false], ['resetThreshold']])
})

test('web settings POST validates enabled, action and body shape', async () => {
  const cases = [
    [{ action: 'setEnabled', enabled: 1 }, 'invalid_enabled'],
    [{ action: 'noop' }, 'invalid_action'],
    [{ action: 'setThreshold' }, 'invalid_threshold'],
    [[], 'invalid_body'],
    ['value', 'invalid_body'],
  ]
  for (const [payload, expected] of cases) {
    const harness = makeOps()
    const { route } = mountRoute(harness.ops)
    const { response, json } = await call(route, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'content-type': 'application/json' },
    })
    assert.equal(response.statusCode, 400)
    assert.equal(json.error, expected)
    assert.deepEqual(harness.calls, [])
  }
})

test('web settings POST rejects wrong methods, content types and invalid JSON', async () => {
  const harness = makeOps()
  const { route } = mountRoute(harness.ops)
  const put = await call(route, { method: 'PUT' })
  assert.equal(put.response.statusCode, 405)
  assert.equal(put.response.headers.allow, 'GET, POST')
  assert.equal(put.json.error, 'method_not_allowed')

  const wrongType = await call(route, {
    method: 'POST',
    body: JSON.stringify({ action: 'resetThreshold' }),
    headers: { 'content-type': 'text/plain' },
  })
  assert.equal(wrongType.response.statusCode, 400)
  assert.equal(wrongType.json.error, 'invalid_content_type')

  const invalidJson = await call(route, {
    method: 'POST',
    body: '{"action":',
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(invalidJson.response.statusCode, 400)
  assert.equal(invalidJson.json.error, 'invalid_json')
  assert.deepEqual(harness.calls, [])
})

test('web settings POST rejects oversized bodies by declared length and by stream size', async () => {
  const body = 'x'.repeat(MAX_BODY_BYTES + 1)
  for (const omitLength of [false, true]) {
    const harness = makeOps()
    const { route } = mountRoute(harness.ops)
    const { request, response, json } = await call(route, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      omitLength,
    })
    assert.equal(response.statusCode, 413)
    assert.equal(response.headers.connection, 'close')
    assert.equal(json.error, 'body_too_large')
    assert.equal(request.destroyed, true)
    assert.deepEqual(harness.calls, [])
  }
})

test('web settings POST returns 503 when the request body cannot be read', async () => {
  const harness = makeOps()
  const { route } = mountRoute(harness.ops)
  const request = makeErroringRequest()
  const response = makeResponse()
  await route.handler(request, response)
  assert.equal(response.statusCode, 503)
  assert.equal(JSON.parse(response.body).error, 'body_unavailable')
  assert.deepEqual(harness.calls, [])
})

test('web settings GET and POST report read and save failures', async () => {
  const readFailure = {
    ...makeOps().ops,
    getState: async () => {
      throw new Error('read failed')
    },
  }
  const readRoute = mountRoute(readFailure).route
  const readResult = await call(readRoute, { method: 'GET' })
  assert.equal(readResult.response.statusCode, 500)
  assert.equal(readResult.json.error, 'read_failed')

  const saveFailure = {
    ...makeOps().ops,
    setThreshold: async () => {
      throw new Error('save failed')
    },
  }
  const saveRoute = mountRoute(saveFailure).route
  const saveResult = await call(saveRoute, {
    method: 'POST',
    body: JSON.stringify({ action: 'setThreshold', threshold: 30 }),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(saveResult.response.statusCode, 500)
  assert.equal(saveResult.json.error, 'save_failed')
})

test('writeSettings preserves the dshGo envelope and unrelated entries', () => {
  withTempHome((home) => {
    assert.deepEqual(readSettings(), {
      threshold: DEFAULT_THRESHOLD,
      enabled: true,
      hintSeen: false,
    })
    const file = settingsFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 7,
        pkg: 'another-package',
        entries: {
          settings: { enabled: false, threshold: 30, hintSeen: true },
          other: { keep: true },
        },
      }),
    )
    const saved = writeSettings({ enabled: false, threshold: 22, hintSeen: true })
    assert.deepEqual(saved, { enabled: false, threshold: 22, hintSeen: true })
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(parsed.v, 7)
    assert.equal(parsed.pkg, 'another-package')
    assert.deepEqual(parsed.entries.other, { keep: true })
    assert.deepEqual(parsed.entries.settings, {
      enabled: false,
      threshold: 22,
      hintSeen: true,
    })
    assert.deepEqual(readSettings(), {
      enabled: false,
      threshold: 22,
      hintSeen: true,
    })
    assert.deepEqual(fs.readdirSync(path.join(home, 'dsh-go', 'plugin-storage', '_dsh-context-compressor')), ['global.json'])
  })
})

test('readPublicEngineStats records counters and last action without session IDs', () => {
  withTempHome(() => {
    const file = path.join(
      path.dirname(settingsFile()),
      'engine-stats.json',
    )
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        updatedAt: 1000.4,
        totals: {
          pruneEvents: 2,
          summaryEvents: 3,
          prunedNodes: 4,
          summaryNodes: 5,
          savedTokens: 600,
        },
        last: {
          at: 999.6,
          kind: 'summary',
          sessionId: 'secret-session',
          beforeTokens: 1000.4,
          afterTokens: 400.2,
          savedTokens: 600.2,
          savedPercent: 59.99,
        },
        sessions: { 'secret-session': { totals: { savedTokens: 600 } } },
      }),
    )
    const stats = readPublicEngineStats()
    assert.equal(stats.updatedAt, 1000)
    assert.deepEqual(stats.totals, {
      pruneEvents: 2,
      summaryEvents: 3,
      prunedNodes: 4,
      summaryNodes: 5,
      savedTokens: 600,
    })
    assert.deepEqual(stats.last, {
      at: 1000,
      kind: 'summary',
      beforeTokens: 1000,
      afterTokens: 400,
      savedTokens: 600,
      savedPercent: 59.99,
    })
    assert.equal('sessions' in stats, false)
    assert.equal('sessionId' in stats.last, false)
  })
})

test('plugin core and Web settings mount without a dshGo service', async () => {
  await withTempHomeAsync(async () => {
    const settingsPath = settingsFile()
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        v: 1,
        pkg: 'dsh-context-compressor',
        entries: {
          settings: { enabled: false, threshold: 30, hintSeen: true },
          other: { keep: true },
        },
      }),
    )
    fs.writeFileSync(
      path.join(path.dirname(settingsPath), 'engine-stats.json'),
      JSON.stringify({
        v: 1,
        updatedAt: 2000,
        totals: { pruneEvents: 0, summaryEvents: 1, savedTokens: 300 },
        last: {
          at: 2000,
          kind: 'summary',
          sessionId: 'private',
          beforeTokens: 800,
          afterTokens: 500,
          savedTokens: 300,
          savedPercent: 37.5,
        },
        sessions: { private: { totals: { savedTokens: 300 } } },
      }),
    )

    const handlers = new Map()
    const routes = []
    const disposers = []
    const logger = { warn() {}, info() {} }
    const ctx = {
      logger,
      get() {
        return undefined
      },
      on(event, fn) {
        handlers.set(event, fn)
        return () => {}
      },
      effect(fn) {
        const result = fn()
        if (typeof result === 'function') disposers.push(result)
        return result
      },
      inject(names, callback) {
        if (!names.includes('webServer')) return
        const scope = {
          logger,
          effect(fn) {
            const result = fn()
            if (typeof result === 'function') disposers.push(result)
            return result
          },
          webServer: {
            register(route) {
              routes.push(route)
              return () => {}
            },
          },
        }
        callback(scope)
      },
    }
    apply(ctx)
    assert.equal(handlers.has('agent/pre-step'), true)
    assert.equal(handlers.has('session/event'), true)
    assert.equal(routes.length, 1)
    assert.equal(routes[0].path, WEB_SETTINGS_PATH)
    assert.equal(routes[0].auth, 'required')

    const getResult = await call(routes[0], { method: 'GET' })
    assert.equal(getResult.response.statusCode, 200)
    assert.deepEqual(getResult.json.settings, { enabled: false, threshold: 30 })
    assert.equal(getResult.json.stats.totals.summaryEvents, 1)
    assert.equal('sessions' in getResult.json.stats, false)
    assert.equal('sessionId' in getResult.json.stats.last, false)

    const postResult = await call(routes[0], {
      method: 'POST',
      body: JSON.stringify({ action: 'setThreshold', threshold: 22 }),
      headers: { 'content-type': 'application/json' },
    })
    assert.equal(postResult.response.statusCode, 200)
    assert.deepEqual(postResult.json.settings, { enabled: false, threshold: 22 })
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    assert.equal(saved.entries.settings.threshold, 22)
    assert.equal(saved.entries.settings.enabled, false)
    assert.deepEqual(saved.entries.other, { keep: true })

    // A non-turn event must return safely on the Host event path.
    assert.doesNotThrow(() => {
      handlers.get('session/event')({ id: 'session-1' }, { type: 'assistant/message' })
    })
    for (const dispose of disposers) dispose()
  })
})

test('Web settings and the native hook share the dshGo bridge storage', async () => {
  await withTempHomeAsync(async () => {
    const settingsPath = settingsFile()
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        v: 1,
        pkg: 'dsh-context-compressor',
        entries: {
          settings: { enabled: false, threshold: 30, hintSeen: true },
          other: { keep: true },
        },
      }),
    )

    let bridged = { enabled: false, threshold: 44, hintSeen: true }
    const storageCalls = []
    const storage = {
      async get(key) {
        storageCalls.push(['get', key])
        return key === 'settings' ? { ...bridged } : undefined
      },
      async set(key, value) {
        storageCalls.push(['set', key, { ...value }])
        if (key === 'settings') bridged = { ...value }
      },
    }
    const panels = []
    const events = []
    const beforeSend = []
    const dshGo = {
      storage,
      panel(id, def) {
        panels.push([id, def])
        return () => {}
      },
      onEvent(name, fn) {
        events.push(name)
        return () => {}
      },
      onBeforeSend(fn) {
        beforeSend.push(fn)
        return () => {}
      },
    }

    const routes = []
    const disposers = []
    const logger = { warn() {}, info() {} }
    const ctx = {
      logger,
      get(name) {
        return name === 'dshGo' ? dshGo : undefined
      },
      on() {
        return () => {}
      },
      effect(fn) {
        const result = fn()
        if (typeof result === 'function') disposers.push(result)
        return result
      },
      inject(names, callback) {
        if (names.includes('webServer')) {
          callback({
            logger,
            effect(fn) {
              const result = fn()
              if (typeof result === 'function') disposers.push(result)
              return result
            },
            webServer: {
              register(route) {
                routes.push(route)
                return () => {}
              },
            },
          })
        }
        if (names.includes('dshGo')) callback({ logger, dshGo })
      },
    }

    apply(ctx)
    assert.deepEqual(panels.map(([id]) => id), ['slip'])
    assert.deepEqual(events.sort(), ['app.foreground', 'session.opened', 'turn.completed'])
    assert.equal(beforeSend.length, 1)
    assert.equal(routes.length, 1)

    const getResult = await call(routes[0], { method: 'GET' })
    assert.equal(getResult.response.statusCode, 200)
    assert.deepEqual(getResult.json.settings, { enabled: false, threshold: 44 })
    assert.deepEqual(storageCalls, [['get', 'settings']])

    const postResult = await call(routes[0], {
      method: 'POST',
      body: JSON.stringify({ action: 'setThreshold', threshold: 22 }),
      headers: { 'content-type': 'application/json' },
    })
    assert.equal(postResult.response.statusCode, 200)
    assert.deepEqual(postResult.json.settings, { enabled: false, threshold: 22 })
    assert.deepEqual(storageCalls[1], ['set', 'settings', { enabled: false, threshold: 22, hintSeen: true }])
    assert.equal(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).entries.settings.threshold, 30)
    assert.equal(bridged.threshold, 22)

    const nativeReply = await beforeSend[0]({ text: '把省流阈值调到 25%' })
    assert.equal(nativeReply.allow, true)
    assert.equal(nativeReply.warning, '已把省流阈值调到 25%')
    assert.equal(bridged.threshold, 25)
    assert.equal(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).entries.settings.threshold, 30)

    const afterNative = await call(routes[0], { method: 'GET' })
    assert.deepEqual(afterNative.json.settings, { enabled: false, threshold: 25 })
    for (const dispose of disposers) dispose()
  })
})

async function withTempHomeAsync(fn) {
  const previous = process.env.DSH_HOME
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-context-compressor-apply-'))
  process.env.DSH_HOME = home
  try {
    return await fn(home)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(home, { recursive: true, force: true })
  }
}
