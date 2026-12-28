/**
 * Host-global early compaction.
 *
 * The official Basic compaction engine freezes its config at construction, so
 * a host plugin cannot lower its threshold by assigning engine.config. It can
 * instead call the same engine through an inherited view carrying an immutable
 * config override. The engine keeps its own session lock, projections, token
 * meter, retention policy, and summarizer.
 */

const CORDIS_ORIGINAL = Symbol.for('cordis.original')
export const EARLY_RETAIN_TOKEN_CAP = 20_000

/**
 * Cap only an implicit ratio-based retained tail for the early view.
 * Explicit retainTokens and explicit route policies are left untouched; the
 * cap matches the 20k tail already used by the Flash lean configuration.
 */
export function resolveEarlyRetainTokens(config, contextWindow, maxTokens) {
  if (!config || typeof config !== "object") return undefined
  if (Number.isFinite(config.retainTokens)) return undefined
  const ratio = Number(config.retainRatio)
  if (!Number.isFinite(ratio) || ratio <= 0) return undefined
  const window = Number(contextWindow)
  const reserved = Number(maxTokens)
  if (!Number.isFinite(window) || !Number.isFinite(reserved) || window <= reserved) {
    return undefined
  }
  const retained = Math.floor((window - reserved) * ratio)
  return retained > EARLY_RETAIN_TOKEN_CAP ? EARLY_RETAIN_TOKEN_CAP : undefined
}

function unwrapService(service) {
  let current = service
  for (let i = 0; i < 8 && current && typeof current === 'object'; i += 1) {
    const next = current[CORDIS_ORIGINAL]
    if (!next || next === current) break
    current = next
  }
  return current
}

export function routeChanged(header, modelSelection) {
  const config = header && header.config
  if (!config || !modelSelection) return true
  return config.provider !== modelSelection.provider || config.model !== modelSelection.model
}

export function routeKey(header) {
  const config = header && header.config
  if (!config) return "unknown"
  return `${String(config.provider || "")}/${String(config.model || "")}`
}

export function isTargetPressureConfigError(error) {
  return !!error && (
    error.name === "TargetPressureConfigError"
    || (error.constructor && error.constructor.name === "TargetPressureConfigError")
  )
}

export function createLowerThresholdView(engine, thresholdRatio, { route, hostAuto, retainTokens } = {}) {
  const target = unwrapService(engine)
  if (!target || typeof target.compactIfNeeded !== "function") return null
  const config = target.config
  if (!config || typeof config !== "object") return null
  const ratio = Number(thresholdRatio)
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) return null
  if (!Number.isFinite(config.thresholdRatio)) return null
  const auto = hostAuto ?? config.auto !== false
  if (auto && ratio >= config.thresholdRatio) return null
  if (route && Array.isArray(config.modelPolicies)) {
    const policy = config.modelPolicies.find(item =>
      item && item.provider === route.provider && item.model === route.model)
    if (policy && (
      policy.thresholdRatio !== undefined
      || policy.retainTokens !== undefined
      || policy.retainRatio !== undefined
    )) return null
  }
  const viewConfig = { ...config, thresholdRatio: ratio }
  if (Number.isFinite(retainTokens) && retainTokens > 0) {
    viewConfig.retainTokens = Math.floor(retainTokens)
    delete viewConfig.retainRatio
  }
  return Object.create(target, {
    config: { value: Object.freeze(viewConfig) },
  })
}

export function createEarlyCompactor(deps) {
  const unsafeByEngine = new WeakMap()

  function rememberUnsafe(engine, key, ratio) {
    let map = unsafeByEngine.get(engine)
    if (!map) {
      map = new Map()
      unsafeByEngine.set(engine, map)
    }
    map.set(key, ratio)
  }

  async function compact(payload) {
    if (deps.isDisposed && deps.isDisposed()) return null
    const settings = await deps.getSettings()
    if (!settings || settings.enabled === false) return null
    const agent = payload && payload.agent
    const signal = payload && payload.signal
    if (!agent || !signal || signal.aborted) return null
    const sid = typeof deps.sessionIdOf === "function" ? deps.sessionIdOf(agent) : undefined
    if (sid) {
      if (deps.hasInflight && deps.hasInflight(sid)) return null
      if (deps.isSuppressed && deps.isSuppressed(sid)) return null
      if (deps.loadSessionState) {
        const state = await deps.loadSessionState(sid)
        if (state && state.paused) return null
      }
    }
    const engine = deps.engineFor(agent)
    if (!engine || (deps.isSupportedEngine && !deps.isSupportedEngine(engine))) return null
    const session = agent.session
    const header = session && typeof session.requestHeader === "function"
      ? session.requestHeader()
      : undefined
    if (!header || routeChanged(header, payload.modelSelection)) return null
    if (deps.activeLock && deps.activeLock(session) !== false) return null
    const ratio = Number(settings.threshold) / 100
    if (!Number.isFinite(ratio)) return null
    const key = routeKey(header)
    const unsafe = unsafeByEngine.get(engine)
    if (unsafe && unsafe.has(key) && ratio <= unsafe.get(key)) return null
    let retainTokens
    if (typeof deps.resolveRetainTokens === "function") {
      try {
        const resolved = await deps.resolveRetainTokens({ agent, engine, header, ratio, signal })
        if (Number.isFinite(resolved) && resolved > 0) retainTokens = Math.floor(resolved)
      } catch {
        // Keep the engine's own retention policy when capacity is unavailable.
      }
    }
    const view = createLowerThresholdView(engine, ratio, {
      route: header.config,
      hostAuto: engine.config ? engine.config.auto !== false : true,
      retainTokens,
    })
    if (!view) return null
    if (deps.measureTokens && typeof view.compactRegion === "function") {
      const compactRegion = view.compactRegion
      view.compactRegion = async function regionWithStats(start, end, regionAgent, regionSignal) {
        let before
        try {
          before = deps.measureTokens(regionAgent)
        } catch {
          // Stats are optional; compaction proceeds without them.
        }
        const result = await compactRegion.call(this, start, end, regionAgent, regionSignal)
        if (result && before !== undefined && deps.recordSummary) {
          let after
          try {
            after = deps.measureTokens(regionAgent)
          } catch {
            // Leave the action unrecorded when a post-measurement is unavailable.
          }
          if (after !== undefined) {
            try {
              deps.recordSummary({
                sessionId: sid,
                beforeTokens: before,
                afterTokens: after,
                result,
              })
            } catch {
              // Never let telemetry affect compaction.
            }
          }
        }
        return result
      }
    }
    try {
      const result = await view.compactIfNeeded(agent, "pressure", signal)
      if (result && sid && deps.refreshFeeds) deps.refreshFeeds(sid)
      return result
    } catch (error) {
      if (isTargetPressureConfigError(error)) rememberUnsafe(engine, key, ratio)
      return null
    }
  }

  return { compact }
}
