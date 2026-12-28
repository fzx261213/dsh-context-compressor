/**
 * Token slip R1: recoverable tool-result admission compression.
 *
 * Registered in the Host scope, so it covers every preset session. It observes
 * `tools/post-execute` after downstream policies, leaves errors, non-text
 * content and read-like tools alone, and saves the complete original through
 * the host spill store before any lossy replacement.
 */
import { createEngine } from './tool-thrift-engine.mjs'

export const name = 'token-slip-tool-output'
export const inject = ['tools']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config = {}) {
  const engine = createEngine(config, {
    getSpill: () => ctx.get('spillStore'),
    getMeter: () => ctx.get('tokenMeter'),
    logger: ctx.logger,
  })
  if (!engine.config.enabled) {
    ctx.logger?.info?.('token-slip tool-output: disabled')
    return
  }

  // Registered without prepend: the host spill policy wraps this listener, so
  // any replacement still enters its final inline-token bound.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (exec?.signal?.aborted) return decision
      return await engine.handle(exec, result, decision)
    } catch (error) {
      // A throwing waterfall listener becomes an error tool result. Degrade to
      // the untouched downstream decision instead.
      try {
        ctx.logger?.warn?.(`token-slip tool-output: skipped "${exec?.name}": ${String(error)}`)
      } catch { /* logging must not affect the tool result */ }
      return decision
    }
  })

  ctx.logger?.info?.(
    `token-slip tool-output: active (maxResultTokens=${engine.config.maxResultTokens}, keepRatio=${engine.config.keepRatio}, dedupe=${engine.config.dedupe}, adaptive=${engine.config.adaptive})`,
  )
}
