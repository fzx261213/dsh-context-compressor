// Compaction engine entry for Token slip. It is loaded only inside the agent
// preset, while lib/index.js is the native DSH Go bridge entry.
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import {
  recordEngineAction,
  readSettings,
  thresholdRatioFromSettings,
} from './shared.js'

function finiteNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/** Mirror Basic's durable compaction lock check without importing its TS internals. */
function hasActiveCompaction(session) {
  let unmatchedStart
  let latestEndSeedSeq
  let lockKnown = false
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    const event = session.eventAt(seq)
    if (!event) continue
    if (latestEndSeedSeq === undefined && event.type === 'session/end-seed') {
      latestEndSeedSeq = event.seq
    }
    if (!lockKnown) {
      if (event.type === 'compaction/start') {
        unmatchedStart = event
        lockKnown = true
      } else if (event.type === 'compaction/end') {
        lockKnown = true
      }
    }
    if (lockKnown && latestEndSeedSeq !== undefined) break
  }
  return unmatchedStart !== undefined
    && !(latestEndSeedSeq !== undefined && latestEndSeedSeq > unmatchedStart.seq)
}

function measureTokens(ctx, session) {
  try {
    const measurement = ctx.tokenMeter.measure(session)
    return finiteNumber(measurement?.totalTokens)
  } catch {
    return undefined
  }
}

export class TokenCompactorEngine extends BasicCompactionEngine {
  constructor(ctx, config = {}) {
    // Compression is the point of this engine: keep automatic pressure and
    // overflow listeners active regardless of the flash-presets compaction mode.
    super(ctx, { ...(config ?? {}), auto: true })
    const base = this.config
    Object.defineProperty(this, 'config', {
      configurable: true,
      enumerable: true,
      get: () => ({ ...base, thresholdRatio: thresholdRatioFromSettings() }),
    })
  }

  async compactIfNeeded(agent, trigger, signal) {
    const session = agent?.session
    const sessionId = session?.id === undefined ? undefined : String(session.id)
    let afterEarlyPrune

    if (trigger === 'pressure') {
      const settings = readSettings()
      if (!settings.enabled) return null

      // Cheap pruning pass before the summary threshold: once pressure reaches
      // half of the configured threshold, trim over-budget tool results every
      // step. This never calls an LLM and may avoid a summary altogether.
      try {
        const header = session?.requestHeader?.()
        const target = header?.config
        if (session && target && !hasActiveCompaction(session)) {
          const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
          const window = info?.context?.contextWindow
          if (Number.isFinite(window) && window > 0) {
            const before = measureTokens(this.ctx, session)
            const floor = Math.floor(window * this.config.thresholdRatio * 0.5)
            if (before !== undefined && before >= floor) {
              const result = this.ctx.get('toolResultPruner')?.pruneSession(session)
              if (result && Array.isArray(result.pruned) && result.pruned.length > 0) {
                const after = measureTokens(this.ctx, session)
                if (after !== undefined) {
                  afterEarlyPrune = after
                  recordEngineAction({
                    kind: 'prune',
                    sessionId,
                    beforeTokens: before,
                    afterTokens: after,
                    prunedNodes: result.pruned.length,
                    removedChars: result.charsRemoved,
                  })
                }
              }
            }
          }
        }
      } catch {
        // Best-effort: let Basic run its normal guarded pressure path next.
      }
    }

    const beforeSummary = trigger === 'pressure' || trigger === 'context-overflow'
      ? (afterEarlyPrune ?? (session ? measureTokens(this.ctx, session) : undefined))
      : undefined
    const result = await super.compactIfNeeded(agent, trigger, signal)
    if (result) {
      try {
        const afterSummary = session ? measureTokens(this.ctx, session) : undefined
        if (beforeSummary !== undefined && afterSummary !== undefined) {
          recordEngineAction({
            kind: 'summary',
            sessionId,
            beforeTokens: beforeSummary,
            afterTokens: afterSummary,
            shadowedNodes: Array.isArray(result.shadowedSeqs) ? result.shadowedSeqs.length : undefined,
          })
        }
      } catch {
        // Telemetry must never change compaction behavior.
      }
    }
    return result
  }
}

export default TokenCompactorEngine
