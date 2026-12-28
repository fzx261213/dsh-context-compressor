// DSH Web settings endpoint for dsh-context-compressor.
//
// The route is admitted by the host with `auth: 'required'`: WebServer and the
// active Connection listener handle the login cookie, Host and source checks
// before this handler runs. The handler only owns method/content checks,
// bounded body reading, action validation and JSON responses.

import { DEFAULT_THRESHOLD, MAX_THRESHOLD, MIN_THRESHOLD } from './shared.js'

export const WEB_SETTINGS_PATH = '/api/dsh-context-compressor'
export const MAX_BODY_BYTES = 4096

function send(response, status, body, headers = {}) {
  if (response.destroyed) return
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  })
  response.end(JSON.stringify(body))
}

function publicState(state) {
  return {
    settings: {
      enabled: state?.settings?.enabled !== false,
      threshold: state?.settings?.threshold,
    },
    stats: state?.stats ?? null,
    bounds: {
      min: MIN_THRESHOLD,
      max: MAX_THRESHOLD,
      defaultValue: DEFAULT_THRESHOLD,
    },
  }
}

function readBody(request, signal) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      request.off('data', onData)
      request.off('end', onEnd)
      request.off('error', onError)
      signal.removeEventListener('abort', onAbort)
      if (result.status === 'too-large') request.pause()
      else request.resume()
      resolve(result)
    }
    const onData = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.byteLength
      if (size > MAX_BODY_BYTES) {
        finish({ status: 'too-large' })
        return
      }
      chunks.push(buffer)
    }
    const onEnd = () => {
      finish({ status: 'body', text: Buffer.concat(chunks, size).toString('utf8') })
    }
    const onError = () => {
      finish({ status: 'unavailable' })
    }
    const onAbort = () => {
      finish({ status: 'unavailable' })
    }
    request.on('data', onData)
    request.once('end', onEnd)
    request.once('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })
    const declaredLength = request.headers['content-length']
    if (declaredLength !== undefined && Number(declaredLength) > MAX_BODY_BYTES) {
      finish({ status: 'too-large' })
    }
  })
}

function parseAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'invalid_body' }
  }
  if (body.action === 'setThreshold') {
    if (
      typeof body.threshold !== 'number' ||
      !Number.isInteger(body.threshold) ||
      body.threshold < MIN_THRESHOLD ||
      body.threshold > MAX_THRESHOLD
    ) {
      return { error: 'invalid_threshold' }
    }
    return { action: 'setThreshold', threshold: body.threshold }
  }
  if (body.action === 'setEnabled') {
    if (typeof body.enabled !== 'boolean') return { error: 'invalid_enabled' }
    return { action: 'setEnabled', enabled: body.enabled }
  }
  if (body.action === 'resetThreshold') {
    return { action: 'resetThreshold' }
  }
  return { error: 'invalid_action' }
}

async function runAction(operations, action) {
  if (action.action === 'setThreshold') return operations.setThreshold(action.threshold)
  if (action.action === 'setEnabled') return operations.setEnabled(action.enabled)
  return operations.resetThreshold()
}

async function handleWebSettingsRequest(request, response, operations, logger) {
  const warn = (error) => {
    try {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('dsh-context-compressor: Web settings request failed', error)
      }
    } catch {
      // Logging must not change the HTTP response.
    }
  }

  if (request.method === 'GET') {
    try {
      const state = await operations.getState()
      send(response, 200, publicState(state))
    } catch (error) {
      warn(error)
      send(response, 500, { error: 'read_failed' })
    }
    return
  }

  if (request.method !== 'POST') {
    send(response, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
    return
  }

  const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') {
    send(response, 400, { error: 'invalid_content_type' })
    return
  }

  const disconnected = new AbortController()
  const onClose = () => disconnected.abort()
  response.on('close', onClose)
  try {
    const body = await readBody(request, disconnected.signal)
    if (response.destroyed) return
    if (body.status === 'too-large') {
      send(response, 413, { error: 'body_too_large' }, { connection: 'close' })
      request.destroy()
      return
    }
    if (body.status !== 'body') {
      send(response, 503, { error: 'body_unavailable' })
      return
    }

    let value
    try {
      value = JSON.parse(body.text)
    } catch {
      send(response, 400, { error: 'invalid_json' })
      return
    }
    const action = parseAction(value)
    if (action.error) {
      send(response, 400, { error: action.error })
      return
    }

    try {
      const state = await runAction(operations, action)
      send(response, 200, publicState(state))
    } catch (error) {
      warn(error)
      send(response, 500, { error: 'save_failed' })
    }
  } finally {
    response.off('close', onClose)
  }
}

/**
 * Register the single authenticated settings route in the plugin scope.
 * @returns the route disposer (or Cordis effect handle).
 */
export function registerWebSettings(ctx, operations) {
  const route = {
    kind: 'exact',
    path: WEB_SETTINGS_PATH,
    auth: 'required',
    handler: (request, response) => handleWebSettingsRequest(request, response, operations, ctx.logger),
  }
  if (typeof ctx.effect === 'function') {
    return ctx.effect(() => ctx.webServer.register(route), 'dsh-context-compressor: Web settings route')
  }
  return ctx.webServer.register(route)
}
