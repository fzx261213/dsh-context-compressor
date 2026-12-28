import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EARLY_RETAIN_TOKEN_CAP,
  createEarlyCompactor,
  createLowerThresholdView,
  isTargetPressureConfigError,
  resolveEarlyRetainTokens,
  routeChanged,
  routeKey,
} from '../lib/early-compaction.js'

function makeEngine({
  thresholdRatio = 0.25,
  auto = true,
  modelPolicies = [],
  mode = 'result',
} = {}) {
  const calls = []
  const engine = {
    config: Object.freeze({ thresholdRatio, auto, modelPolicies }),
    async compactIfNeeded(agent, trigger, signal) {
      calls.push({ ratio: this.config.thresholdRatio, agent, trigger, signal })
      if (mode === 'throw') {
        const error = new Error('retain budget is too large for this threshold')
        error.name = 'TargetPressureConfigError'
        throw error
      }
      return { ok: true }
    },
  }
  return { engine, calls }
}

function makeHarness({
  engine,
  threshold = 15,
  paused = false,
  header = { config: { provider: 'deepseek-account', model: 'deepseek-flash' } },
  selection = { provider: 'deepseek-account', model: 'deepseek-flash' },
  lock = false,
} = {}) {
  const session = {
    id: 's1',
    header: { id: 's1' },
    requestHeader: () => header,
  }
  const agent = { session }
  const payload = {
    agent,
    signal: new AbortController().signal,
    modelSelection: selection,
  }
  let feedRefreshes = 0
  const compactor = createEarlyCompactor({
    isDisposed: () => false,
    getSettings: async () => ({ enabled: true, threshold }),
    sessionIdOf: () => 's1',
    loadSessionState: async () => ({ paused }),
    engineFor: () => engine,
    isSupportedEngine: () => true,
    activeLock: () => lock,
    hasInflight: () => false,
    isSuppressed: () => false,
    refreshFeeds: () => { feedRefreshes += 1 },
  })
  return {
    payload,
    engine,
    compactor,
    getFeedRefreshes: () => feedRefreshes,
  }
}

test('lower-threshold view is separate and does not mutate the frozen engine', () => {
  const { engine } = makeEngine()
  const view = createLowerThresholdView(engine, 0.15)
  assert.ok(view)
  assert.notEqual(view, engine)
  assert.equal(view.config.thresholdRatio, 0.15)
  assert.equal(engine.config.thresholdRatio, 0.25)
  assert.equal(Object.isFrozen(view.config), true)
})

test('threshold view skips an equal or later plugin threshold when host auto is on', () => {
  const { engine } = makeEngine()
  assert.equal(createLowerThresholdView(engine, 0.25), null)
  assert.equal(createLowerThresholdView(engine, 0.3), null)
  assert.ok(createLowerThresholdView(engine, 0.15))
})

test('a disabled host auto lets the plugin threshold take effect', () => {
  const { engine } = makeEngine({ auto: false, thresholdRatio: 0.25 })
  const view = createLowerThresholdView(engine, 0.3)
  assert.ok(view)
  assert.equal(view.config.thresholdRatio, 0.3)
})

test('routes with explicit policy threshold or retention are skipped', () => {
  const { engine } = makeEngine({
    modelPolicies: [
      { provider: 'deepseek-account', model: 'deepseek-flash', thresholdRatio: 0.1 },
      { provider: 'other', model: 'm', retainTokens: 5000 },
    ],
  })
  const route = { provider: 'deepseek-account', model: 'deepseek-flash' }
  assert.equal(createLowerThresholdView(engine, 0.15, { route }), null)
  assert.equal(createLowerThresholdView(engine, 0.15, { route: { provider: 'other', model: 'm' } }), null)
  assert.ok(createLowerThresholdView(engine, 0.15, {
    route: { provider: 'unmatched', model: 'm' },
  }))
})

test('routeChanged compares provider and model, and routeKey is stable', () => {
  const header = { config: { provider: 'p', model: 'm' } }
  assert.equal(routeChanged(header, { provider: 'p', model: 'm' }), false)
  assert.equal(routeChanged(header, { provider: 'p', model: 'other' }), true)
  assert.equal(routeChanged(undefined, { provider: 'p', model: 'm' }), true)
  assert.equal(routeKey(header), 'p/m')
})

test('early compactor lowers the threshold on the official method and refreshes a feed', async () => {
  const { engine, calls } = makeEngine()
  const h = makeHarness({ engine })
  const result = await h.compactor.compact(h.payload)
  assert.ok(result)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].ratio, 0.15)
  assert.equal(engine.config.thresholdRatio, 0.25)
  assert.equal(calls[0].trigger, 'pressure')
  assert.equal(h.getFeedRefreshes(), 1)
})

test('early compactor records net token stats around compactRegion only when it runs', async () => {
  let tokens = 1000
  let regionCalls = 0
  const engine = {
    config: Object.freeze({ thresholdRatio: 0.25, auto: true, modelPolicies: [] }),
    async compactIfNeeded() {
      return this.compactRegion(1, 2, { session: { id: 's1' } }, new AbortController().signal)
    },
    async compactRegion() {
      regionCalls += 1
      tokens = 400
      return { shadowedSeqs: [1, 2], shadowedTokenCount: 600 }
    },
  }
  const recorded = []
  const session = {
    id: 's1',
    header: { id: 's1' },
    requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-flash' } }),
  }
  const compactor = createEarlyCompactor({
    getSettings: async () => ({ enabled: true, threshold: 15 }),
    sessionIdOf: () => 's1',
    loadSessionState: async () => ({ paused: false }),
    engineFor: () => engine,
    isSupportedEngine: () => true,
    activeLock: () => false,
    hasInflight: () => false,
    isSuppressed: () => false,
    measureTokens: () => tokens,
    recordSummary: (entry) => recorded.push(entry),
  })
  await compactor.compact({
    agent: { session },
    signal: new AbortController().signal,
    modelSelection: { provider: 'deepseek-account', model: 'deepseek-flash' },
  })
  assert.equal(regionCalls, 1)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].sessionId, 's1')
  assert.equal(recorded[0].beforeTokens, 1000)
  assert.equal(recorded[0].afterTokens, 400)
  assert.equal(recorded[0].result.shadowedSeqs.length, 2)
})

test('the early retention cap only affects implicit ratio retention above 20k', () => {
  assert.equal(
    resolveEarlyRetainTokens({ thresholdRatio: 0.8, retainRatio: 0.16 }, 1_048_576, 256_000),
    EARLY_RETAIN_TOKEN_CAP,
  )
  assert.equal(
    resolveEarlyRetainTokens(
      { thresholdRatio: 0.8, retainRatio: 0.16, retainTokens: 20_000 },
      1_048_576,
      256_000,
    ),
    undefined,
  )
  assert.equal(
    resolveEarlyRetainTokens({ thresholdRatio: 0.8, retainRatio: 0.02 }, 1_048_576, 256_000),
    undefined,
  )
  assert.equal(
    resolveEarlyRetainTokens({ thresholdRatio: 0.8, retainRatio: 0.16 }, 100_000, 0),
    undefined,
  )
  assert.equal(
    resolveEarlyRetainTokens({ thresholdRatio: 0.8 }, 1_048_576, 256_000),
    undefined,
  )
})

test('early compactor passes a resolved retention cap into the inherited view', async () => {
  let seenConfig
  const engine = {
    config: Object.freeze({ thresholdRatio: 0.8, retainRatio: 0.16, auto: true }),
    async compactIfNeeded() {
      seenConfig = this.config
      return { ok: true }
    },
  }
  const session = {
    id: 's1',
    header: { id: 's1' },
    requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-flash' } }),
  }
  const compactor = createEarlyCompactor({
    getSettings: async () => ({ enabled: true, threshold: 15 }),
    sessionIdOf: () => 's1',
    loadSessionState: async () => ({ paused: false }),
    engineFor: () => engine,
    isSupportedEngine: () => true,
    activeLock: () => false,
    hasInflight: () => false,
    isSuppressed: () => false,
    resolveRetainTokens: ({ engine: current }) =>
      resolveEarlyRetainTokens(current.config, 1_048_576, 256_000),
  })
  await compactor.compact({
    agent: { session },
    signal: new AbortController().signal,
    modelSelection: { provider: 'deepseek-account', model: 'deepseek-flash' },
  })
  assert.equal(seenConfig.thresholdRatio, 0.15)
  assert.equal(seenConfig.retainTokens, EARLY_RETAIN_TOKEN_CAP)
  assert.equal('retainRatio' in seenConfig, false)
})

test('early compactor skips paused sessions, model switches, and active locks', async () => {
  for (const options of [
    { paused: true },
    { selection: { provider: 'deepseek-account', model: 'other-model' } },
    { lock: true },
  ]) {
    const { engine, calls } = makeEngine()
    const h = makeHarness({ engine, ...options })
    assert.equal(await h.compactor.compact(h.payload), null)
    assert.equal(calls.length, 0)
  }
})

test('retention/config errors are remembered and skipped at the same or lower ratio', async () => {
  const { engine, calls } = makeEngine({ mode: 'throw' })
  const h = makeHarness({ engine, threshold: 15 })
  assert.equal(await h.compactor.compact(h.payload), null)
  assert.equal(calls.length, 1)
  assert.equal(isTargetPressureConfigError(new Error('x')), false)

  assert.equal(await h.compactor.compact(h.payload), null)
  assert.equal(calls.length, 1)
})
