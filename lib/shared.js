// Shared state for the native DSH 上下文压缩 panel, the Web settings page and
// the merged compactor engine. Settings stay in dshGo's plugin storage envelope
// (global.json) so both surfaces read and write the same values; engine
// telemetry is a small atomic JSON file beside it containing numbers only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_THRESHOLD = 15
export const MIN_THRESHOLD = 10
export const MAX_THRESHOLD = 95

export function clampThreshold(value) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return DEFAULT_THRESHOLD
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, n))
}

export function normalizeSettings(raw) {
  const rawThreshold = Number(raw?.threshold)
  return {
    threshold: Number.isFinite(rawThreshold) && rawThreshold >= MIN_THRESHOLD && rawThreshold <= MAX_THRESHOLD
      ? Math.round(rawThreshold)
      : DEFAULT_THRESHOLD,
    enabled: raw?.enabled !== false,
    hintSeen: raw?.hintSeen === true,
  }
}

export function pluginStorageDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-go', 'plugin-storage', '_dsh-context-compressor')
}

export function settingsFile() {
  return path.join(pluginStorageDir(), 'global.json')
}

export function engineStatsFile() {
  return path.join(pluginStorageDir(), 'engine-stats.json')
}

export function readSettings() {
  let raw
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
    raw = parsed?.entries?.settings
  } catch {
    raw = undefined
  }
  return normalizeSettings(raw)
}

/**
 * Persist settings into dshGo's global.json envelope without discarding other
 * plugin entries. The dshGo storage service uses the same only when present;
 * ordinary DSH Web has no dshGo service and writes here directly.
 */
export function writeSettings(settings) {
  const file = settingsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let doc = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed
  } catch {
    doc = {}
  }
  const previousEntries = doc.entries
  const entries =
    previousEntries && typeof previousEntries === 'object' && !Array.isArray(previousEntries)
      ? previousEntries
      : {}
  const next = {
    ...doc,
    v: Number.isFinite(doc.v) ? doc.v : 1,
    pkg: typeof doc.pkg === 'string' && doc.pkg !== '' ? doc.pkg : 'dsh-context-compressor',
    entries: { ...entries, settings: normalizeSettings(settings) },
  }
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(temp, JSON.stringify(next))
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // Keep the original write error.
    }
    throw error
  }
  return next.entries.settings
}

export function thresholdRatioFromSettings() {
  return readSettings().threshold / 100
}

export function readEngineStats() {
  try {
    const parsed = JSON.parse(fs.readFileSync(engineStatsFile(), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Web-facing summary: the settings page only needs counters and the last
 * action, never per-session IDs or stored files.
 */
export function readPublicEngineStats() {
  const stats = readEngineStats()
  if (!stats) return null
  const rounded = (value) => {
    const n = finiteNumber(value)
    return n === undefined ? null : Math.round(n)
  }
  const decimal = (value) => {
    const n = finiteNumber(value)
    return n === undefined ? null : n
  }
  const rawLast = stats.last && typeof stats.last === 'object' ? stats.last : null
  return {
    v: 1,
    updatedAt: rounded(stats.updatedAt),
    totals: normalizeTotals(stats.totals),
    last: rawLast
      ? {
          at: rounded(rawLast.at),
          kind: rawLast.kind === 'summary' ? 'summary' : 'prune',
          beforeTokens: rounded(rawLast.beforeTokens),
          afterTokens: rounded(rawLast.afterTokens),
          savedTokens: rounded(rawLast.savedTokens),
          savedPercent: decimal(rawLast.savedPercent),
        }
      : null,
  }
}

function finiteNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

function emptyTotals() {
  return {
    pruneEvents: 0,
    summaryEvents: 0,
    prunedNodes: 0,
    summaryNodes: 0,
    savedTokens: 0,
  }
}

function normalizeTotals(raw) {
  const totals = emptyTotals()
  if (!raw || typeof raw !== 'object') return totals
  for (const key of Object.keys(totals)) {
    const value = finiteNumber(raw[key])
    if (value !== undefined && value >= 0) totals[key] = Math.round(value)
  }
  return totals
}

function addTotals(target, action) {
  const saved = finiteNumber(action.savedTokens) || 0
  target.savedTokens += Math.max(0, Math.round(saved))
  if (action.kind === 'summary') {
    target.summaryEvents += 1
    const nodes = finiteNumber(action.shadowedNodes)
    if (nodes !== undefined && nodes > 0) target.summaryNodes += Math.round(nodes)
  } else {
    target.pruneEvents += 1
    const nodes = finiteNumber(action.prunedNodes)
    if (nodes !== undefined && nodes > 0) target.prunedNodes += Math.round(nodes)
  }
}

function writeStats(stats) {
  const file = engineStatsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(temp, JSON.stringify(stats, null, 2))
  fs.renameSync(temp, file)
}

/**
 * Record one real engine action. Savings are the difference between token-meter
 * measurements before and after the action on the session surface.
 */
export function recordEngineAction(action) {
  const before = finiteNumber(action?.beforeTokens)
  const after = finiteNumber(action?.afterTokens)
  if (before === undefined || after === undefined) return null
  const at = finiteNumber(action?.at) ?? Date.now()
  const saved = Math.max(0, Math.round(before - after))
  const last = {
    at,
    kind: action?.kind === 'summary' ? 'summary' : 'prune',
    sessionId: typeof action?.sessionId === 'string' ? action.sessionId : null,
    beforeTokens: Math.round(before),
    afterTokens: Math.round(after),
    savedTokens: saved,
    savedPercent: before > 0 ? Number(((saved / before) * 100).toFixed(2)) : 0,
  }
  const prunedNodes = finiteNumber(action?.prunedNodes)
  if (prunedNodes !== undefined) last.prunedNodes = Math.max(0, Math.round(prunedNodes))
  const shadowedNodes = finiteNumber(action?.shadowedNodes)
  if (shadowedNodes !== undefined) last.shadowedNodes = Math.max(0, Math.round(shadowedNodes))
  const removedChars = finiteNumber(action?.removedChars)
  if (removedChars !== undefined) last.removedChars = Math.max(0, Math.round(removedChars))

  let stats = readEngineStats()
  if (!stats || typeof stats !== 'object') stats = { v: 1 }
  stats.v = 1
  stats.updatedAt = at
  stats.last = last
  stats.totals = normalizeTotals(stats.totals)
  addTotals(stats.totals, last)
  stats.sessions = stats.sessions && typeof stats.sessions === 'object' ? stats.sessions : {}
  const sid = last.sessionId
  if (sid) {
    const session = stats.sessions[sid] && typeof stats.sessions[sid] === 'object'
      ? stats.sessions[sid]
      : { totals: emptyTotals() }
    session.updatedAt = at
    session.last = last
    session.totals = normalizeTotals(session.totals)
    addTotals(session.totals, last)
    stats.sessions[sid] = session
    const sessionEntries = Object.entries(stats.sessions)
    if (sessionEntries.length > 64) {
      sessionEntries.sort((a, b) => (finiteNumber(a[1]?.updatedAt) || 0) - (finiteNumber(b[1]?.updatedAt) || 0))
      for (const [id] of sessionEntries.slice(0, sessionEntries.length - 64)) {
        if (id !== sid) delete stats.sessions[id]
      }
    }
  }
  try {
    writeStats(stats)
  } catch {
    return null
  }
  return last
}
