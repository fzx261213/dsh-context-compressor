// DSH 上下文压缩 (dsh-context-compressor) - a local DSH Go plugin running inside the DSH engine.
//
// It shows a read-only DSH 上下文压缩 panel and stores whole-sentence threshold
// commands. The legacy ./engine entry is kept for older custom presets; the
// host-scoped R1/R2 rows, native bridge, and early Basic threshold view own
// compaction and measured stats.
//
// It adds no model tools, no system prompt text, no agent preset, no extra
// provider requests (other than the official compaction's own summary call).
// Receipts store numbers/codes only; summary text is never read into storage.

import {
  DEFAULT_THRESHOLD,
  MAX_THRESHOLD,
  MIN_THRESHOLD,
  clampThreshold,
  readEngineStats,
  readPublicEngineStats,
  readSettings,
  recordEngineAction,
  writeSettings,
} from './shared.js'
import { createEarlyCompactor, resolveEarlyRetainTokens } from './early-compaction.js'
import { registerWebSettings } from './web-settings.js'

export const name = 'dsh-context-compressor'

const TICK_MS = 2500
const AUTO_DELAYS_MS = [800, 3000]
const AUTO_PAUSE_FAILURES = 2
const MODEL_INFO_TIMEOUT_MS = 2500
const MODEL_INFO_TTL_MS = 30000
const RECEIPT_SCAN_LIMIT = 500

const RECEIPT_NUMBER_KEYS = [
  'beforeTokens',
  'afterTokens',
  'shadowedNodes',
  'shadowedTokens',
  'durationMs',
]

const USAGE_NUMBER_KEYS = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
]

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function fmtTokens(n) {
  if (!Number.isFinite(n)) return '未知'
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(2)}k`
  return String(Math.round(n))
}

function fmtPercent(ratio) {
  if (!Number.isFinite(ratio)) return '未知'
  const p = ratio * 100
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`
}

function fmtTime(ms) {
  if (!Number.isFinite(ms)) return '未知时间'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '未知时间'
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

function formatEngineLast(last) {
  if (!last || !Number.isFinite(last.at)) return '暂无引擎动作记录'
  const kind = last.kind === 'summary' ? '摘要' : '预剪'
  const parts = [kind, fmtTime(last.at)]
  const before = finiteNumber(last.beforeTokens)
  const after = finiteNumber(last.afterTokens)
  if (before !== undefined && after !== undefined) parts.push(`${fmtTokens(before)} → ${fmtTokens(after)}`)
  const saved = finiteNumber(last.savedTokens)
  if (saved !== undefined) parts.push(`-${fmtTokens(saved)} tokens`)
  const percent = finiteNumber(last.savedPercent)
  if (percent !== undefined && percent > 0) parts.push(`-${percent.toFixed(1)}%`)
  return parts.join(' · ')
}

function formatEngineTotals(totals) {
  if (!totals || typeof totals !== 'object') return '暂无累计统计'
  const prunes = finiteNumber(totals.pruneEvents) ?? 0
  const summaries = finiteNumber(totals.summaryEvents) ?? 0
  const saved = finiteNumber(totals.savedTokens) ?? 0
  return `预剪 ${prunes} 次 / 摘要 ${summaries} 次 · 累计 -${fmtTokens(saved)} tokens`
}

function parseThresholdValue(value) {
  let v = value
  if (v !== null && typeof v === 'object') {
    if ('value' in v) v = v.value
    else if ('threshold' in v) v = v.threshold
    else if (v.values && typeof v.values === 'object') v = v.values['data.threshold']
  }
  if (typeof v === 'string' && v.trim() !== '') v = Number(v)
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return clampThreshold(v)
}

export function apply(ctx) {
  install(ctx)

  function install(ctx) {
    const svc = (id) => {
      try {
        return typeof ctx.get === 'function' ? ctx.get(id) : undefined
      } catch {
        return undefined
      }
    }

    function dshGoStorage() {
      try {
        const bridge = svc('dshGo')
        return bridge && bridge.storage
      } catch {
        return undefined
      }
    }

    // ---------------------------------------------------------------------
    // Settings (global, shared by DSH Go and DSH Web) - default ON.
    // ---------------------------------------------------------------------
    const settings = { enabled: true, threshold: DEFAULT_THRESHOLD, hintSeen: false }
    let settingsLoaded = false
    let settingsPromise
    let settingsWrite = Promise.resolve()

    async function loadSettings() {
      if (settingsLoaded) return settings
      if (!settingsPromise) {
        settingsPromise = (async () => {
          let raw
          try {
            const storage = dshGoStorage()
            if (storage && typeof storage.get === 'function') {
              raw = await storage.get('settings')
            }
          } catch {
            raw = undefined
          }
          if (!raw) raw = readSettings()
          if (raw && typeof raw === 'object') {
            if (typeof raw.enabled === 'boolean') settings.enabled = raw.enabled
            if (finiteNumber(raw.threshold) !== undefined) {
              settings.threshold = clampThreshold(raw.threshold)
            }
            if (typeof raw.hintSeen === 'boolean') settings.hintSeen = raw.hintSeen
          }
          settingsLoaded = true
          return settings
        })()
      }
      return settingsPromise
    }

    async function persistSettings() {
      const payload = {
        enabled: settings.enabled,
        threshold: settings.threshold,
        hintSeen: settings.hintSeen,
      }
      const storage = dshGoStorage()
      if (storage && typeof storage.set === 'function') {
        await storage.set('settings', payload)
        return payload
      }
      return writeSettings(payload)
    }

    function saveSettings() {
      return Promise.resolve().then(persistSettings).catch(() => {})
    }

    async function settingsSnapshot() {
      await loadSettings()
      return {
        settings: { enabled: settings.enabled, threshold: settings.threshold },
        stats: readPublicEngineStats(),
      }
    }

    function changeSettings(mutate) {
      const operation = settingsWrite.then(async () => {
        await loadSettings()
        const before = { ...settings }
        mutate(settings)
        try {
          await persistSettings()
        } catch (error) {
          Object.assign(settings, before)
          throw error
        }
        refreshFeeds()
        return settingsSnapshot()
      })
      settingsWrite = operation.then(
        () => undefined,
        () => undefined,
      )
      return operation
    }

    // ---------------------------------------------------------------------
    // Per-session state (paused flag, failure count, last numeric receipt).
    // ---------------------------------------------------------------------
    const sessionStates = new Map()
    const sessionLoads = new Map()

    const defaultState = () => ({ paused: false, failures: 0, lastReceipt: null })

    function pruneReceipt(raw) {
      if (!raw || typeof raw !== 'object') return null
      const out = {}
      const at = finiteNumber(raw.at)
      if (at !== undefined) out.at = at
      out.mode = raw.mode === 'manual' ? 'manual' : 'auto'
      out.ok = raw.ok === true
      if (raw.empty === true) out.empty = true
      if (typeof raw.code === 'string' && raw.code !== '') out.code = raw.code.slice(0, 32)
      for (const key of RECEIPT_NUMBER_KEYS) {
        const n = finiteNumber(raw[key])
        if (n !== undefined && n >= 0) out[key] = Math.round(n)
      }
      if (raw.summaryUsage && typeof raw.summaryUsage === 'object') {
        const usage = {}
        for (const key of USAGE_NUMBER_KEYS) {
          const n = finiteNumber(raw.summaryUsage[key])
          if (n !== undefined && n >= 0) usage[key] = Math.round(n)
        }
        if (Object.keys(usage).length > 0) out.summaryUsage = usage
      }
      return out
    }

    function sanitizeState(raw) {
      const state = defaultState()
      if (!raw || typeof raw !== 'object') return state
      if (typeof raw.paused === 'boolean') state.paused = raw.paused
      const failures = finiteNumber(raw.failures)
      if (failures !== undefined) state.failures = Math.max(0, Math.floor(failures))
      if (raw.lastReceipt && typeof raw.lastReceipt === 'object') {
        state.lastReceipt = pruneReceipt(raw.lastReceipt)
      }
      return state
    }

    function sessionStore(sid) {
      try {
        const storage = dshGoStorage()
        return storage && typeof storage.session === 'function' ? storage.session(sid) : undefined
      } catch {
        return undefined
      }
    }

    async function loadSessionState(sid) {
      if (!sid) return defaultState()
      if (sessionStates.has(sid)) return sessionStates.get(sid)
      if (!sessionLoads.has(sid)) {
        const promise = (async () => {
          let raw
          try {
            const store = sessionStore(sid)
            if (store && typeof store.get === 'function') raw = await store.get('state')
          } catch {
            // Fall through to defaults.
          }
          const state = sanitizeState(raw)
          if (!sessionStates.has(sid)) sessionStates.set(sid, state)
          return sessionStates.get(sid) || state
        })()
        sessionLoads.set(sid, promise)
        promise.finally(() => sessionLoads.delete(sid)).catch(() => {})
      }
      return sessionLoads.get(sid)
    }

    function saveSessionState(sid, state) {
      if (!sid) return Promise.resolve()
      sessionStates.set(sid, state)
      const store = sessionStore(sid)
      if (!store || typeof store.set !== 'function') return Promise.resolve()
      try {
        return Promise.resolve(store.set('state', state)).catch(() => {})
      } catch {
        return Promise.resolve()
      }
    }

    // ---------------------------------------------------------------------
    // Live coordination state (memory only).
    // ---------------------------------------------------------------------
    const pendingConfirm = new Set()
    const inflight = new Map()
    const suppressed = new Set()
    const evaluating = new Set()
    const feeds = new Map()
    const timers = new Set()
    const modelInfoCache = new Map()
    let disposed = false
    let nativeTurnScheduling = false

    function currentAgent(sid) {
      try {
        const agents = svc('agents')
        if (!agents || typeof agents.get !== 'function') return undefined
        return agents.get(sid)
      } catch {
        return undefined
      }
    }

    function engineFor(agent) {
      try {
        const presets = svc('agentPresets')
        if (!presets || typeof presets.serviceFor !== 'function') return undefined
        return presets.serviceFor(agent, 'compaction')
      } catch {
        return undefined
      }
    }

    function isBasicEngine(engine) {
      return (
        !!engine &&
        typeof engine.compactNow === 'function' &&
        !!engine.constructor &&
        (engine.constructor.name === 'BasicCompactionEngine' ||
          engine.constructor.name === 'TokenCompactorEngine') &&
        !!engine.config &&
        typeof engine.config === 'object'
      )
    }

    // Mirror Basic's durable compaction lock scan: an unmatched compaction/start
    // older than the newest session/end-seed belongs to an earlier lifecycle.
    // Returns true (active), false (inactive) or null (unknown -> do not trigger).
    function activeLock(session) {
      if (!session) return null
      const seq = finiteNumber(session.seq)
      if (seq === undefined || typeof session.eventAt !== 'function') return null
      let latestSeed
      let unmatchedStart
      let known = false
      try {
        for (let i = Math.floor(seq) - 1; i >= 0; i -= 1) {
          const ev = session.eventAt(i)
          if (!ev || typeof ev.type !== 'string') continue
          const evSeq = finiteNumber(ev.seq) === undefined ? i : ev.seq
          if (latestSeed === undefined && ev.type === 'session/end-seed') latestSeed = evSeq
          if (!known) {
            if (ev.type === 'compaction/start') {
              unmatchedStart = evSeq
              known = true
            } else if (ev.type === 'compaction/end') {
              known = true
            }
          }
          if (known && latestSeed !== undefined) break
        }
      } catch {
        return null
      }
      if (unmatchedStart === undefined) return false
      if (latestSeed !== undefined && latestSeed > unmatchedStart) return false
      return true
    }

    function modelInfoSignal() {
      try {
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          return AbortSignal.timeout(MODEL_INFO_TIMEOUT_MS)
        }
      } catch {
        // Fall through.
      }
      try {
        return new AbortController().signal
      } catch {
        return undefined
      }
    }

    async function resolveModelInfoForRoute(route, signal) {
      const llm = svc('llm')
      if (
        !llm
        || typeof llm.resolveModelInfo !== 'function'
        || !route
        || typeof route.provider !== 'string'
        || typeof route.model !== 'string'
      ) return undefined
      const key = `${route.provider}/${route.model}`
      const cached = modelInfoCache.get(key)
      if (cached && Date.now() - cached.at < MODEL_INFO_TTL_MS) return cached.value
      let info
      try {
        info = await llm.resolveModelInfo(route.provider, route.model, signal || modelInfoSignal())
      } catch {
        info = undefined
      }
      modelInfoCache.set(key, { at: Date.now(), value: info })
      return info
    }

    const emptyInfo = () => ({
      route: undefined,
      pressure: undefined,
      window: undefined,
      reservedOut: undefined,
      headroom: undefined,
      pressureBudget: undefined,
      thresholdRatio: undefined,
      hostAuto: undefined,
      hostThreshold: undefined,
    })

    // Reproduces the official Basic threshold formula from source:
    //   policy = modelPolicies[provider/model] ?? engine.config
    //   threshold = floor(min(window * thresholdRatio, window - maxTokens - headroom))
    // and reads pressure the same way Basic does: tokenMeter.measure(session, header).
    async function collectInfo(agent, engine) {
      const out = emptyInfo()
      const session = agent && agent.session
      if (!session) return out
      const cfg = engine && engine.config
      if (cfg && typeof cfg === 'object') out.hostAuto = cfg.auto !== false

      let header
      try {
        header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
      } catch {
        header = undefined
      }
      const headerConfig = header && header.config
      if (
        headerConfig &&
        typeof headerConfig.provider === 'string' &&
        typeof headerConfig.model === 'string'
      ) {
        out.route = {
          provider: headerConfig.provider,
          model: headerConfig.model,
          maxTokens: finiteNumber(headerConfig.maxTokens),
        }
      }

      const meter = svc('tokenMeter')
      if (meter && typeof meter.measure === 'function') {
        try {
          const m = meter.measure(session, header)
          const total = finiteNumber(m && m.totalTokens)
          if (total !== undefined) out.pressure = total
        } catch {
          // Keep trying the cheaper projection below.
        }
      }
      if (out.pressure === undefined && meter && typeof meter.contextPressure === 'function') {
        try {
          const cp = meter.contextPressure(session)
          if (cp && finiteNumber(cp.pressureTokens) !== undefined) out.pressure = cp.pressureTokens
          if (cp && finiteNumber(cp.contextWindow) !== undefined) out.window = cp.contextWindow
        } catch {
          // Leave unknown.
        }
      }

      if (!out.route) return out
      const llm = svc('llm')
      let modelInfo
      if (llm && typeof llm.resolveModelInfo === 'function') {
        const key = `${out.route.provider}/${out.route.model}`
        const cached = modelInfoCache.get(key)
        if (cached && Date.now() - cached.at < MODEL_INFO_TTL_MS) {
          modelInfo = cached.value
        } else {
          try {
            modelInfo = await llm.resolveModelInfo(
              out.route.provider,
              out.route.model,
              modelInfoSignal(),
            )
          } catch {
            modelInfo = undefined
          }
          modelInfoCache.set(key, { at: Date.now(), value: modelInfo })
        }
      }
      const window = finiteNumber(modelInfo && modelInfo.context && modelInfo.context.contextWindow)
      if (window !== undefined && window > 0) out.window = window
      const defaultMax = finiteNumber(modelInfo && modelInfo.defaultMaxTokens)
      if (out.window !== undefined && out.window > 0) {
        const maxTokens = out.route.maxTokens !== undefined ? out.route.maxTokens : defaultMax || 0
        if (maxTokens >= 0 && cfg && typeof cfg === 'object') {
          const override = Array.isArray(cfg.modelPolicies)
            ? cfg.modelPolicies.find(
                (p) =>
                  p &&
                  p.provider === out.route.provider &&
                  p.model === out.route.model,
              )
            : undefined
          const ratio =
            override && finiteNumber(override.thresholdRatio) !== undefined
              ? override.thresholdRatio
              : finiteNumber(cfg.thresholdRatio)
          const headroom =
            override && finiteNumber(override.headroomTokens) !== undefined
              ? override.headroomTokens
              : finiteNumber(cfg.headroomTokens)
          out.reservedOut = maxTokens
          if (ratio !== undefined) out.thresholdRatio = ratio
          if (headroom !== undefined) out.headroom = headroom
          if (ratio !== undefined && headroom !== undefined) {
            const messageBudget = out.window - maxTokens
            const pressureBudget = messageBudget - headroom
            if (messageBudget > 0 && pressureBudget > 0) {
              out.pressureBudget = pressureBudget
              out.hostThreshold = Math.floor(Math.min(out.window * ratio, pressureBudget))
            }
          }
        }
      }
      return out
    }

    function computeTriggers(info, percent) {
      const empty = {
        raw: null,
        effective: null,
        known: false,
        hostDefer: false,
        hostUnknown: false,
        capped: false,
        text: '未知（尚未取得模型窗口）',
      }
      if (!Number.isFinite(info.window) || info.window <= 0) return empty
      const raw = Math.floor((info.window * percent) / 100)
      if (info.hostAuto === true) {
        if (!Number.isFinite(info.hostThreshold)) {
          return {
            raw,
            effective: null,
            known: false,
            hostDefer: false,
            hostUnknown: true,
            capped: false,
            text: `约 ${fmtTokens(raw)} tokens（宿主阈值未知，不自动触发）`,
          }
        }
        if (raw > info.hostThreshold) {
          return {
            raw,
            effective: null,
            known: false,
            hostDefer: true,
            hostUnknown: false,
            capped: false,
            text: `约 ${fmtTokens(raw)} tokens（晚于宿主自动压缩，交给宿主）`,
          }
        }
        if (raw === info.hostThreshold) {
          return {
            raw,
            effective: null,
            known: false,
            hostDefer: true,
            hostUnknown: false,
            capped: false,
            text: `约 ${fmtTokens(raw)} tokens（由压缩器自动触发）`,
          }
        }
        return {
          raw,
          effective: raw,
          known: true,
          hostDefer: false,
          hostUnknown: false,
          capped: false,
          text: `约 ${fmtTokens(raw)} tokens`,
        }
      }
      let effective = raw
      let capped = false
      if (info.hostAuto === false && Number.isFinite(info.pressureBudget) && effective > info.pressureBudget) {
        effective = info.pressureBudget
        capped = true
      }
      if (info.hostAuto !== false) return empty
      return {
        raw,
        effective,
        known: true,
        hostDefer: false,
        hostUnknown: false,
        capped,
        text: `约 ${fmtTokens(effective)} tokens${capped ? '（已按窗口安全上限约束）' : ''}`,
      }
    }

    function receiptTexts(receipt) {
      if (!receipt || typeof receipt !== 'object' || finiteNumber(receipt.at) === undefined) {
        return {
          line: '上次压缩：暂无记录',
          detail: '回执只记录数字、时间与错误码，不保存摘要正文。',
        }
      }
      const mode = receipt.mode === 'manual' ? '手动' : '自动'
      const time = fmtTime(receipt.at)
      let line
      if (receipt.ok && receipt.empty) line = `上次${mode}：无需压缩 · ${time}`
      else if (receipt.ok) line = `上次${mode}：成功 · ${time}`
      else line = `上次${mode}：失败（${typeof receipt.code === 'string' ? receipt.code : 'error'}） · ${time}`
      const parts = []
      if (finiteNumber(receipt.beforeTokens) !== undefined || finiteNumber(receipt.afterTokens) !== undefined) {
        parts.push(`上下文 ${fmtTokens(receipt.beforeTokens)} → ${fmtTokens(receipt.afterTokens)}`)
      }
      if (finiteNumber(receipt.shadowedNodes) !== undefined) parts.push(`替换 ${receipt.shadowedNodes} 条`)
      if (finiteNumber(receipt.shadowedTokens) !== undefined) {
        parts.push(`压缩区估算 ${fmtTokens(receipt.shadowedTokens)} tokens`)
      }
      if (receipt.summaryUsage && typeof receipt.summaryUsage === 'object') {
        const u = receipt.summaryUsage
        if (finiteNumber(u.inputTokens) !== undefined || finiteNumber(u.outputTokens) !== undefined) {
          parts.push(`摘要调用 入${fmtTokens(u.inputTokens)}/出${fmtTokens(u.outputTokens)}`)
        }
      }
      if (finiteNumber(receipt.durationMs) !== undefined) {
        parts.push(`耗时 ${(receipt.durationMs / 1000).toFixed(1)}s`)
      }
      if (typeof receipt.code === 'string' && receipt.code !== '') parts.push(`错误码 ${receipt.code}`)
      return {
        line,
        detail: parts.length > 0 ? parts.join(' · ') : '回执只记录数字、时间与错误码，不保存摘要正文。',
      }
    }

    function emptySnapshot() {
      const receipt = receiptTexts(null)
      return {
        threshold: settings.threshold,
        thresholdLine: `${settings.threshold}%`,
        triggerLine: '未知',
        usageLine: '未知',
        usagePercent: 0,
        usageTone: 'info',
        hostLine: '未知',
        engineLine: '未知',
        engineLastLine: '暂无引擎动作记录',
        engineTotalLine: '暂无累计统计',
        sessionLine: '未知',
        stateLine: '读取状态失败，稍后重试',
        stateTone: 'warn',
        pauseLabel: '暂停/恢复',
        enableLabel: '关闭/开启',
        receiptLine: receipt.line,
        receiptDetail: receipt.detail,
      }
    }

    async function computeSnapshot(scope) {
      await loadSettings()
      const sid =
        scope && typeof scope.sessionId === 'string' && scope.sessionId !== ''
          ? scope.sessionId
          : undefined
      const state = sid ? await loadSessionState(sid) : defaultState()
      const snapshot = emptySnapshot()
      snapshot.pauseLabel = state.paused ? '恢复本会话' : '暂停本会话'
      snapshot.enableLabel = settings.enabled ? '关闭省流' : '开启省流'
      const receipt = receiptTexts(state.lastReceipt)
      snapshot.receiptLine = receipt.line
      snapshot.receiptDetail = receipt.detail

      let agent
      let engine
      let lock
      let info = emptyInfo()
      if (sid) {
        agent = currentAgent(sid)
        if (agent) {
          engine = engineFor(agent)
          lock = activeLock(agent.session)
          try {
            info = await collectInfo(agent, engine)
          } catch {
            info = emptyInfo()
          }
        }
      }
      const basic = isBasicEngine(engine)
      const triggers = computeTriggers(info, settings.threshold)
      const busy = !!(sid && inflight.has(sid))

      const warnPercent = settings.threshold * 0.8
      snapshot.thresholdLine = `${settings.threshold}%`
      snapshot.triggerLine = triggers.text

      if (Number.isFinite(info.pressure) && Number.isFinite(info.window) && info.window > 0) {
        const ratio = info.pressure / info.window
        const pct = (ratio * 100).toFixed(1)
        snapshot.usageLine = `约 ${fmtTokens(info.pressure)} / ${fmtTokens(info.window)}（${pct}%）`
        snapshot.usagePercent = Math.min(100, Math.max(0, Number(pct)))
        snapshot.usageTone =
          ratio * 100 >= settings.threshold ? 'bad' : ratio * 100 >= warnPercent ? 'warn' : 'good'
      } else if (Number.isFinite(info.pressure)) {
        snapshot.usageLine = `约 ${fmtTokens(info.pressure)}（窗口未知）`
      } else {
        snapshot.usageLine = '未知（暂无官方用量）'
      }

      if (!sid) snapshot.sessionLine = '未连接会话'
      else if (!agent) snapshot.sessionLine = '无活动会话'
      else if (busy || lock === true) snapshot.sessionLine = '压缩中'
      else if (lock === null) snapshot.sessionLine = '压缩锁状态未知'
      else if (agent.status !== 'idle') snapshot.sessionLine = '运行中'
      else snapshot.sessionLine = '空闲'

      if (!agent) snapshot.engineLine = '未知（会话未连接）'
      else if (!engine) snapshot.engineLine = '未找到压缩服务'
      else if (engine.constructor && engine.constructor.name === 'TokenCompactorEngine') {
        snapshot.engineLine = 'DSH 上下文压缩引擎'
      } else if (basic) snapshot.engineLine = '官方 compaction-basic'
      else snapshot.engineLine = `其他引擎（${(engine.constructor && engine.constructor.name) || '未知'}），不干预`

      if (!agent || !engine || !basic) snapshot.hostLine = '未知'
      else if (info.hostAuto === true) {
        const hostText = Number.isFinite(info.hostThreshold)
          ? `自动开启 · 约 ${fmtTokens(info.hostThreshold)} tokens（${fmtPercent(info.thresholdRatio)} 窗口）`
          : '自动开启（阈值未知）'
        const pluginEarlier =
          settings.enabled
          && Number.isFinite(info.window)
          && info.window > 0
          && Number.isFinite(info.hostThreshold)
          && Math.floor((info.window * settings.threshold) / 100) < info.hostThreshold
        snapshot.hostLine = pluginEarlier
          ? `${hostText} · 插件提前至 ${settings.threshold}%`
          : hostText
      } else if (info.hostAuto === false) snapshot.hostLine = '自动关闭 · 由 DSH 上下文压缩按阈值判断'
      else snapshot.hostLine = '未知'

      try {
        const stats = readEngineStats()
        const sessionStats =
          sid && stats && stats.sessions && typeof stats.sessions === 'object'
            ? stats.sessions[sid]
            : undefined
        const last = sessionStats?.last || (!sid ? stats?.last : undefined)
        const totals = stats && stats.totals
        snapshot.engineLastLine = formatEngineLast(last)
        snapshot.engineTotalLine = formatEngineTotals(totals)
      } catch {
        // Keep the default telemetry labels when the stats file is unavailable.
      }

      let tone = 'good'
      let stateLine
      if (!settings.enabled) {
        tone = 'warn'
        stateLine = '省流模式已关闭：不再自动触发'
      } else if (state.paused) {
        tone = 'warn'
        stateLine = '本会话已暂停自动触发；说「恢复省流」可恢复'
      } else if (!sid) {
        tone = 'info'
        stateLine = '省流模式已开启（默认）；当前未连接会话'
      } else if (!agent) {
        tone = 'info'
        stateLine = '省流模式已开启；会话未连接或已结束'
      } else if (busy) {
        tone = 'info'
        stateLine = '正在压缩本会话，请稍候…'
      } else if (!engine) {
        tone = 'warn'
        stateLine = '已开启；未找到压缩服务，不自动触发'
      } else if (!basic) {
        tone = 'warn'
        stateLine = '已开启；当前压缩引擎不受支持，不干预'
      } else if (lock === null) {
        tone = 'warn'
        stateLine = '已开启；压缩锁状态未知，暂不自动触发'
      } else if (lock === true) {
        tone = 'info'
        stateLine = '检测到正在进行的压缩，暂不触发'
      } else if (triggers.hostDefer) {
        if (Number.isFinite(info.hostThreshold) && triggers.raw === info.hostThreshold) {
          tone = 'good'
          stateLine = '已开启；由压缩器在阈值处自动触发'
        } else {
          tone = 'warn'
          stateLine = '已开启；阈值晚于宿主自动压缩，交给宿主'
        }
      } else if (triggers.hostUnknown || !triggers.known) {
        tone = 'warn'
        stateLine = '已开启；窗口或路由信息未知，暂不自动触发'
      } else {
        tone = 'good'
        stateLine = '已开启；到阈值后在下一次模型请求前压缩'
      }
      snapshot.stateLine = stateLine
      snapshot.stateTone = tone
      return snapshot
    }

    function refreshFeeds(sid) {
      for (const entry of [...feeds.values()]) {
        if (sid === undefined || entry.sessionId === sid) {
          void entry.publish()
        }
      }
    }

    function makeFeed(scope, emit) {
      const safeScope = scope && typeof scope === 'object' ? { ...scope } : {}
      const key = JSON.stringify(safeScope)
      const entry = {
        sessionId: typeof safeScope.sessionId === 'string' ? safeScope.sessionId : undefined,
        scope: safeScope,
        emit,
        timer: undefined,
        stopped: false,
        publishing: false,
        dirty: false,
        publish: null,
      }
      entry.publish = async () => {
        if (entry.stopped) return
        if (entry.publishing) {
          entry.dirty = true
          return
        }
        entry.publishing = true
        try {
          do {
            entry.dirty = false
            let snapshot
            try {
              snapshot = await computeSnapshot(entry.scope)
            } catch {
              snapshot = emptySnapshot()
            }
            if (entry.stopped) return
            try {
              entry.emit(snapshot)
            } catch {
              // App subscription closed; the cancel callback cleans up.
            }
          } while (entry.dirty && !entry.stopped)
        } finally {
          entry.publishing = false
        }
      }
      feeds.set(key, entry)
      void entry.publish()
      const timer = setInterval(() => {
        void entry.publish()
      }, TICK_MS)
      if (timer && typeof timer.unref === 'function') timer.unref()
      entry.timer = timer
      return () => {
        entry.stopped = true
        if (entry.timer !== undefined) clearInterval(entry.timer)
        if (feeds.get(key) === entry) feeds.delete(key)
      }
    }

    function kvItems() {
      return [
        ['当前阈值', { $: 'data.thresholdLine' }],
        ['预计触发点', { $: 'data.triggerLine' }],
        ['当前上下文', { $: 'data.usageLine' }],
        ['宿主自动压缩', { $: 'data.hostLine' }],
        ['压缩引擎', { $: 'data.engineLine' }],
        ['引擎最近动作', { $: 'data.engineLastLine' }],
        ['全局累计移除', { $: 'data.engineTotalLine' }],
        ['会话状态', { $: 'data.sessionLine' }],
      ]
    }

    function v2Supported(caps) {
      const components = caps && Array.isArray(caps.components) ? caps.components : null
      if (!components) return false
      return components.includes('callout') && components.includes('keyValue')
    }

    function buildView(scope, caps) {
      const children = []
      const useV2 = v2Supported(caps)
      const components = caps && Array.isArray(caps.components) ? caps.components : []
      children.push({ type: 'callout', text: { $: 'data.stateLine' } })
      if (useV2 && components.includes('progress')) {
        children.push({
          type: 'progress',
          value: { $: 'data.usagePercent' },
          max: 100,
          label: '上下文占用',
          caption: { $: 'data.usageLine' },
          tone: { $: 'data.usageTone' },
        })
      }
      children.push({ type: 'keyValue', items: kvItems() })
      children.push({
        type: 'text',
        text: `面板只读。改阈值说一句：「把省流阈值调到 ${DEFAULT_THRESHOLD}%」（范围 ${MIN_THRESHOLD}–${MAX_THRESHOLD}%）。`,
      })
      children.push({ type: 'text', text: '也可说：开启省流、关闭省流。', tone: 'muted' })
      if (useV2) {
        children[0].tone = { $: 'data.stateTone' }
        return { v: 2, type: 'stack', title: 'DSH 上下文压缩', children }
      }
      return { type: 'stack', title: 'DSH 上下文压缩', children }
    }

    // ---------------------------------------------------------------------
    // Compaction execution (always through the session's active official engine).
    // ---------------------------------------------------------------------
    function measureNow(agent) {
      const meter = svc('tokenMeter')
      if (!meter || typeof meter.measure !== 'function' || !agent || !agent.session) return undefined
      try {
        const header =
          typeof agent.session.requestHeader === 'function' ? agent.session.requestHeader() : undefined
        const m = meter.measure(agent.session, header)
        return finiteNumber(m && m.totalTokens)
      } catch {
        return undefined
      }
    }

    async function retainTokensForEarlyCompaction(agent, engine, header, signal) {
      const cfg = engine && engine.config
      if (!cfg || finiteNumber(cfg.retainTokens) !== undefined) return undefined
      if (finiteNumber(cfg.retainRatio) === undefined) return undefined
      let window
      try {
        const meter = svc('tokenMeter')
        const cp = meter && typeof meter.contextPressure === 'function'
          ? meter.contextPressure(agent && agent.session)
          : undefined
        window = finiteNumber(cp && cp.contextWindow)
      } catch {
        window = undefined
      }
      const route = header && header.config
      let modelInfo
      if (window === undefined) {
        modelInfo = await resolveModelInfoForRoute(route, signal)
        window = finiteNumber(modelInfo && modelInfo.context && modelInfo.context.contextWindow)
      }
      if (window === undefined) return undefined
      let maxTokens = finiteNumber(route && route.maxTokens)
      if (maxTokens === undefined) {
        if (!modelInfo) modelInfo = await resolveModelInfoForRoute(route, signal)
        maxTokens = finiteNumber(modelInfo && modelInfo.defaultMaxTokens) ?? 0
      }
      return resolveEarlyRetainTokens(cfg, window, maxTokens)
    }

    function summaryUsageFor(session, compactionId, fallbackSummary) {
      if (fallbackSummary && typeof fallbackSummary === 'object') {
        const usage = {}
        for (const key of USAGE_NUMBER_KEYS) {
          const n = finiteNumber(fallbackSummary[key])
          if (n !== undefined && n >= 0) usage[key] = Math.round(n)
        }
        if (Object.keys(usage).length > 0) return usage
      }
      if (!session || typeof session.eventAt !== 'function' || typeof compactionId !== 'string') {
        return undefined
      }
      const seq = finiteNumber(session.seq)
      if (seq === undefined) return undefined
      for (let i = Math.floor(seq) - 1, scanned = 0; i >= 0 && scanned < RECEIPT_SCAN_LIMIT; i -= 1, scanned += 1) {
        let ev
        try {
          ev = session.eventAt(i)
        } catch {
          return undefined
        }
        if (!ev || ev.type !== 'compaction/summary') continue
        const data = ev.data
        if (!data || data.compactionId !== compactionId) continue
        const raw = data.usage
        if (!raw || typeof raw !== 'object') return undefined
        const usage = {}
        for (const key of USAGE_NUMBER_KEYS) {
          const n = finiteNumber(raw[key])
          if (n !== undefined && n >= 0) usage[key] = Math.round(n)
        }
        return Object.keys(usage).length > 0 ? usage : undefined
      }
      return undefined
    }

    function startCompaction(sid, mode, agent, engine) {
      if (disposed || inflight.has(sid)) return false
      let controller
      try {
        controller = new AbortController()
      } catch {
        return false
      }
      const startedAt = Date.now()
      const entry = { controller, mode, startedAt }
      inflight.set(sid, entry)
      suppressed.add(sid)
      pendingConfirm.delete(sid)
      refreshFeeds(sid)
      ;(async () => {
        const receipt = {
          at: startedAt,
          mode,
          ok: false,
          beforeTokens: undefined,
          afterTokens: undefined,
          durationMs: 0,
        }
        try {
          receipt.beforeTokens = measureNow(agent)
          const result = await engine.compactNow(agent, controller.signal)
          receipt.ok = true
          if (result === null || result === undefined) {
            receipt.empty = true
          } else {
            if (Array.isArray(result.shadowedSeqs)) receipt.shadowedNodes = result.shadowedSeqs.length
            const shadowed = finiteNumber(result.shadowedTokenCount)
            if (shadowed !== undefined) receipt.shadowedTokens = shadowed
            receipt.summaryUsage = summaryUsageFor(
              agent.session,
              typeof result.compactionId === 'string' ? result.compactionId : undefined,
              result.usage,
            )
            if (receipt.summaryUsage === undefined) delete receipt.summaryUsage
          }
        } catch (error) {
          const aborted = controller.signal.aborted
          let code = 'error'
          if (error && typeof error.code === 'string' && error.code !== '') code = error.code
          else if (aborted) code = 'cancelled'
          else if (error && error.name === 'AbortError') code = 'cancelled'
          receipt.ok = false
          receipt.code = code
        }
        try {
          receipt.afterTokens = measureNow(agent)
        } catch {
          // Ignore.
        }
        receipt.durationMs = Math.max(0, Date.now() - startedAt)
        const clean = pruneReceipt(receipt)
        try {
          const state = await loadSessionState(sid)
          const next = { ...state, lastReceipt: clean }
          if (receipt.ok) {
            next.failures = 0
          } else if (receipt.code !== 'busy' && receipt.code !== 'cancelled') {
            next.failures = (finiteNumber(state.failures) || 0) + 1
            if (next.failures >= AUTO_PAUSE_FAILURES) next.paused = true
          }
          await saveSessionState(sid, next)
        } catch {
          // Ignore storage failures.
        }
        inflight.delete(sid)
        refreshFeeds(sid)
      })().catch(() => {
        inflight.delete(sid)
        refreshFeeds(sid)
      })
      return true
    }

    function manualReadiness(sid) {
      if (disposed) return { ok: false, reason: '插件正在卸载' }
      const agent = currentAgent(sid)
      if (!agent) return { ok: false, reason: '会话未连接' }
      if (inflight.has(sid)) return { ok: false, reason: '正在压缩，请稍候' }
      const engine = engineFor(agent)
      if (!isBasicEngine(engine)) return { ok: false, reason: '当前压缩引擎不受支持' }
      if (agent.status !== 'idle') return { ok: false, reason: '会话运行中，空闲后再试' }
      const lock = activeLock(agent.session)
      if (lock === true) return { ok: false, reason: '压缩锁已激活，请稍候' }
      if (lock === null) return { ok: false, reason: '压缩锁状态未知，暂不压缩' }
      return { ok: true, agent, engine }
    }

    async function evaluate(sid) {
      if (disposed || !sid || evaluating.has(sid)) return
      evaluating.add(sid)
      try {
        await loadSettings()
        if (!settings.enabled || inflight.has(sid) || suppressed.has(sid)) return
        const state = await loadSessionState(sid)
        if (state.paused) return
        const agent = currentAgent(sid)
        if (!agent || agent.status !== 'idle') return
        const engine = engineFor(agent)
        if (!isBasicEngine(engine)) return
        if (activeLock(agent.session) !== false) return
        const info = await collectInfo(agent, engine)
        if (!info.route) return
        const triggers = computeTriggers(info, settings.threshold)
        if (!triggers.known || !Number.isFinite(triggers.effective)) return
        if (!Number.isFinite(info.pressure)) return
        if (info.hostAuto === true) {
          if (!Number.isFinite(info.hostThreshold)) return
          // At or past the host's own threshold: let DSH's automatic pass handle it.
          if (info.pressure >= info.hostThreshold) return
        }
        if (info.pressure < triggers.effective) return

        // Late re-check immediately before calling the official maintenance API.
        if (disposed || !settings.enabled || inflight.has(sid) || suppressed.has(sid)) return
        const state2 = await loadSessionState(sid)
        if (state2.paused) return
        const agent2 = currentAgent(sid)
        if (!agent2 || agent2.status !== 'idle') return
        const engine2 = engineFor(agent2)
        if (!isBasicEngine(engine2)) return
        if (activeLock(agent2.session) !== false) return
        startCompaction(sid, 'auto', agent2, engine2)
      } catch {
        // Never break the official lifecycle because of this plugin's checks.
      } finally {
        evaluating.delete(sid)
      }
    }

    function scheduleAuto(sid) {
      if (disposed || !sid) return
      for (const delay of AUTO_DELAYS_MS) {
        const timer = setTimeout(() => {
          timers.delete(timer)
          void evaluate(sid)
        }, delay)
        if (timer && typeof timer.unref === 'function') timer.unref()
        timers.add(timer)
      }
    }

    function completeTurn(sid) {
      suppressed.delete(sid)
      pendingConfirm.delete(sid)
      refreshFeeds(sid)
      scheduleAuto(sid)
    }

    function sessionIdOf(scope) {
      return scope && typeof scope.sessionId === 'string' && scope.sessionId !== ''
        ? scope.sessionId
        : undefined
    }

    function agentSessionId(agent) {
      const session = agent && agent.session
      if (!session) return undefined
      const headerId = session.header && typeof session.header.id === 'string'
        ? session.header.id
        : undefined
      if (headerId) return headerId
      return typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    }

    // Host-global early compaction: run before the preset's official Basic
    // pre-step listener. The view only lowers the threshold (and, for an
    // implicit ratio retention, caps the retained tail for this call); the
    // real engine, its frozen config, and its session lock stay authoritative.
    const earlyCompactor = createEarlyCompactor({
      isDisposed: () => disposed,
      getSettings: async () => {
        await loadSettings()
        return settings
      },
      sessionIdOf: agentSessionId,
      loadSessionState,
      engineFor,
      isSupportedEngine: isBasicEngine,
      activeLock,
      hasInflight: (sid) => inflight.has(sid),
      isSuppressed: (sid) => suppressed.has(sid),
      refreshFeeds,
      resolveRetainTokens: ({ agent, engine, header, signal }) =>
        retainTokensForEarlyCompaction(agent, engine, header, signal),
      measureTokens: (agent) => measureNow(agent),
      recordSummary: ({ sessionId, beforeTokens, afterTokens, result }) => {
        if (!sessionId || !Number.isFinite(beforeTokens) || !Number.isFinite(afterTokens)) return
        recordEngineAction({
          sessionId,
          kind: 'summary',
          beforeTokens,
          afterTokens,
          shadowedNodes: Array.isArray(result?.shadowedSeqs) ? result.shadowedSeqs.length : undefined,
          at: Date.now(),
        })
      },
    })
    ctx.on('agent/pre-step', async (payload, next) => {
      try {
        await earlyCompactor.compact(payload)
      } catch {
        // Never block an agent step because of this plugin's early compaction.
      }
      return next()
    }, { prepend: true })

    // Ordinary DSH Web has no dshGo native turn.completed event. Mirror the
    // native end-of-turn reset and idle auto-compaction trigger once the
    // native bridge is absent (or has no event subscription).
    ctx.on('session/event', (session, event) => {
      if (nativeTurnScheduling || disposed) return
      try {
        if (!event || event.type !== 'turn/end') return
        const sid = session && typeof session.id === 'string' ? session.id : ''
        if (!sid) return
        completeTurn(sid)
      } catch {
        // Never break the official session event stream.
      }
    })

    ctx.inject(['webServer'], (scope) => {
      registerWebSettings(scope, {
        getState: settingsSnapshot,
        setThreshold: (threshold) => changeSettings((current) => { current.threshold = threshold }),
        setEnabled: (enabled) => changeSettings((current) => { current.enabled = enabled }),
        resetThreshold: () => changeSettings((current) => { current.threshold = DEFAULT_THRESHOLD }),
      })
    })

    // ---------------------------------------------------------------------
    // Panel data + view.
    // ---------------------------------------------------------------------
    ctx.inject(['dshGo'], (nativeCtx) => {
      const dshGo = nativeCtx.dshGo
      if (!dshGo) return
      const onEvent = typeof dshGo.onEvent === 'function' ? dshGo.onEvent.bind(dshGo) : undefined

      dshGo.panel?.('slip', {
      view: (scope, caps) => buildView(scope, caps),
      data: (scope, emit) => makeFeed(scope, emit),
      actions: {
        thresholdChanged: async (scope, event) => {
          const next = parseThresholdValue(event && event.value)
          if (next === null) return { patch: { threshold: settings.threshold } }
          settings.threshold = next
          settingsLoaded = true
          void saveSettings()
          refreshFeeds()
          return { patch: { threshold: next } }
        },
        thresholdDown: async () => {
          await loadSettings()
          settings.threshold = clampThreshold(settings.threshold - 5)
          void saveSettings()
          refreshFeeds()
          return { patch: { threshold: settings.threshold }, toast: `阈值 ${settings.threshold}%` }
        },
        thresholdUp: async () => {
          await loadSettings()
          settings.threshold = clampThreshold(settings.threshold + 5)
          void saveSettings()
          refreshFeeds()
          return { patch: { threshold: settings.threshold }, toast: `阈值 ${settings.threshold}%` }
        },
        resetThreshold: async () => {
          await loadSettings()
          settings.threshold = DEFAULT_THRESHOLD
          void saveSettings()
          refreshFeeds()
          return [
            { toast: `已恢复推荐值 ${DEFAULT_THRESHOLD}%` },
            { type: 'refresh', id: 'slip' },
          ]
        },
        togglePause: async (scope) => {
          const sid = sessionIdOf(scope)
          if (!sid) return { toast: '当前没有会话' }
          const state = await loadSessionState(sid)
          const next = { ...state, paused: !state.paused }
          if (!next.paused) next.failures = 0
          await saveSessionState(sid, next)
          refreshFeeds(sid)
          return { toast: next.paused ? '本会话已暂停自动压缩' : '本会话已恢复自动压缩' }
        },
        toggleEnabled: async () => {
          await loadSettings()
          settings.enabled = !settings.enabled
          void saveSettings()
          refreshFeeds()
          return { toast: settings.enabled ? '省流模式已开启' : '省流模式已关闭' }
        },
        requestCompact: async (scope) => {
          const sid = sessionIdOf(scope)
          if (!sid) return { toast: '当前没有会话' }
          const ready = manualReadiness(sid)
          if (!ready.ok) return { toast: ready.reason }
          pendingConfirm.add(sid)
          return { type: 'refresh', id: 'slip' }
        },
        confirmCompact: async (scope) => {
          const sid = sessionIdOf(scope)
          if (!sid) return { toast: '当前没有会话' }
          pendingConfirm.delete(sid)
          const ready = manualReadiness(sid)
          if (!ready.ok) {
            return [{ toast: ready.reason }, { type: 'refresh', id: 'slip' }]
          }
          if (!startCompaction(sid, 'manual', ready.agent, ready.engine)) {
            return [{ toast: '正在压缩，请稍候' }, { type: 'refresh', id: 'slip' }]
          }
          return [{ toast: '已开始压缩' }, { type: 'refresh', id: 'slip' }]
        },
        cancelCompact: async (scope) => {
          const sid = sessionIdOf(scope)
          if (!sid) return { toast: '当前没有会话' }
          if (inflight.has(sid)) {
            const entry = inflight.get(sid)
            try {
              entry.controller.abort()
            } catch {
              // Ignore.
            }
            return [{ toast: '已请求取消压缩' }, { type: 'refresh', id: 'slip' }]
          }
          pendingConfirm.delete(sid)
          return [{ toast: '已取消' }, { type: 'refresh', id: 'slip' }]
        },
      },
    })

    // Natural-language-only settings control. Only a short whole-message
    // command changes anything; ordinary sentences that merely mention a
    // threshold never match.
    const THRESHOLD_CMD_RE =
      /^(?:请\s*)?(?:把\s*)?(?:省流\s*)?阈值\s*(?:调(?:成|到)|设(?:为|成)|改(?:成|为))\s*(\d{1,3})\s*[%％]?\s*[。.!！]?$/
    const ENABLE_CMD_RE = /^(?:请\s*)?(?:开启|打开)省流(?:模式)?[。.!！]?$/
    const DISABLE_CMD_RE = /^(?:请\s*)?关闭省流(?:模式)?[。.!！]?$/

    if (typeof dshGo.onBeforeSend === 'function') {
      dshGo.onBeforeSend(async (request) => {
        try {
          await loadSettings()
          const text = request && typeof request.text === 'string' ? request.text.trim() : ''
          if (!text) return { allow: true }

          const match = THRESHOLD_CMD_RE.exec(text)
          if (match) {
            const raw = Number(match[1])
            if (!Number.isFinite(raw) || raw < MIN_THRESHOLD || raw > MAX_THRESHOLD) {
              return {
                allow: true,
                warning: `省流阈值范围是 ${MIN_THRESHOLD}–${MAX_THRESHOLD}%，本次未修改`,
              }
            }
            settings.threshold = Math.round(raw)
            await saveSettings()
            refreshFeeds()
            return { allow: true, warning: `已把省流阈值调到 ${settings.threshold}%` }
          }

          if (DISABLE_CMD_RE.test(text)) {
            settings.enabled = false
            await saveSettings()
            refreshFeeds()
            return { allow: true, warning: '省流已关闭，不再自动触发' }
          }
          if (ENABLE_CMD_RE.test(text)) {
            settings.enabled = true
            await saveSettings()
            refreshFeeds()
            return { allow: true, warning: '省流已开启' }
          }
        } catch {
          // Fail open: a plugin error must not block sending the message.
        }
        return { allow: true }
      })
    }

    // ---------------------------------------------------------------------
    // Lifecycle hooks (fast, synchronous; compaction evaluation is async).
    // ---------------------------------------------------------------------
      onEvent?.('turn.completed', (payload) => {
      try {
        const scope = payload && payload.scope
        const sid = scope && typeof scope.sessionId === 'string' ? scope.sessionId : undefined
        const backend = scope && scope.backend
        if (!sid) {
          refreshFeeds()
          return
        }
        if (typeof backend === 'string' && backend !== 'dsh') {
          refreshFeeds(sid)
          return
        }
        completeTurn(sid)
      } catch {
        // Never break the hook contract.
      }
      })
      if (onEvent) nativeTurnScheduling = true

      onEvent?.('session.opened', (payload) => {
      try {
        const scope = payload && payload.scope
        refreshFeeds(scope && typeof scope.sessionId === 'string' ? scope.sessionId : undefined)
      } catch {
        // Ignore.
      }
      })

      onEvent?.('app.foreground', () => {
      try {
        refreshFeeds()
      } catch {
        // Ignore.
      }
      })
    })

    // Cleanup local timers/subscriptions when the plugin is unloaded. An
    // in-flight official compaction is left to finish on its own.
    const cleanup = () => {
      disposed = true
      for (const timer of timers) {
        try {
          clearTimeout(timer)
        } catch {
          // Ignore.
        }
      }
      timers.clear()
      for (const entry of feeds.values()) {
        entry.stopped = true
        if (entry.timer !== undefined) clearInterval(entry.timer)
      }
      feeds.clear()
      pendingConfirm.clear()
      evaluating.clear()
    }
    try {
      if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
    } catch {
      // Best effort.
    }
  }
}
