/**
 * BenchGecko capability-score sync for dsh-cost-balance.
 *
 * Scores are fetched from the free, keyless BenchGecko JSON API
 * (https://benchgecko.ai/api/v1, data CC BY 4.0, attribution required) and
 * written to $DSH_HOME/storages/cost-balance/scores.json, which the plugin's
 * host half reads. Only models configured in the profile are synced; a model
 * BenchGecko has not scored is recorded as missing rather than guessed.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const BENCHGECKO_BASE = 'https://benchgecko.ai/api/v1'

/** Resolve the plugin's storage paths and the profile directory. */
export function resolvePaths(env = process.env) {
  const home = env.DSH_HOME || join(homedir(), '.dsh')
  const dir = join(home, 'storages', 'cost-balance')
  const profileDir = env.DSH_PROFILE_DIR || join(home, 'profiles', env.DSH_PROFILE || 'desktop')
  return {
    home,
    dir,
    profileDir,
    scores: join(dir, 'scores.json'),
    meta: join(dir, 'scores-meta.json'),
    snapshot: join(dir, 'models-snapshot.json'),
  }
}

function indentOf(line) {
  return line.length - line.trimStart().length
}

/** Parse llm-pi-ai providers/models and the default model out of the profile patch text. */
export function parseAddedModels(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const out = []
  const seen = new Set()
  const push = (provider, model) => {
    const key = `${provider}/${model}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ provider, model })
  }

  const entryAt = lines.findIndex((line) => /^\s*-\s+id:\s*llm-pi-ai\s*$/.test(line))
  if (entryAt >= 0) {
    const base = indentOf(lines[entryAt])
    let providersIndent = null
    let providerIndent = null
    let modelsIndent = null
    let provider = null
    for (let index = entryAt + 1; index < lines.length; index += 1) {
      const line = lines[index]
      const trimmed = line.trim()
      if (trimmed === '') continue
      const indent = indentOf(line)
      if (indent <= base) break
      if (/^providers:\s*$/.test(trimmed)) {
        providersIndent = indent
        provider = null
        continue
      }
      if (providersIndent === null) continue
      if (indent > providersIndent && providerIndent === null) providerIndent = indent
      if (providerIndent !== null && indent === providerIndent && /^[A-Za-z0-9_.@-]+:\s*$/.test(trimmed)) {
        const candidate = trimmed.slice(0, -1).trim()
        if (candidate !== 'models') {
          provider = candidate
          modelsIndent = null
          continue
        }
      }
      if (provider !== null && /^models:\s*$/.test(trimmed)) {
        modelsIndent = indent
        continue
      }
      if (provider !== null && modelsIndent !== null && indent > modelsIndent) {
        const match = /^-\s+id:\s*(\S+)/.exec(trimmed)
        if (match) push(provider, match[1])
      }
    }
  }

  const defaultAt = lines.findIndex((line) => /^\s*-\s+id:\s+agent-default-model\s*$/.test(line))
  if (defaultAt >= 0) {
    const base = indentOf(lines[defaultAt])
    let provider = null
    let model = null
    for (let index = defaultAt + 1; index < lines.length; index += 1) {
      const line = lines[index]
      const trimmed = line.trim()
      if (trimmed === '') continue
      if (indentOf(line) <= base) break
      const providerMatch = /^provider:\s*['"]?([^'"\s]+)['"]?$/.exec(trimmed)
      if (providerMatch) provider = providerMatch[1]
      const modelMatch = /^model:\s*['"]?([^'"\s]+)['"]?$/.exec(trimmed)
      if (modelMatch) model = modelMatch[1]
    }
    if (provider && model) push(provider, model)
  }
  return out
}

/** Read the configured models from the profile patch. */
export function addedModels(profileDir) {
  try {
    return parseAddedModels(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8'))
  } catch {
    return []
  }
}

function normalizeId(value) {
  return String(value ?? '').toLowerCase().replace(/^.*\//, '').replace(/[^a-z0-9]/g, '')
}

function matchEntry(candidates, modelId) {
  const wanted = normalizeId(modelId)
  if (!wanted) return null
  const exact = candidates.find((entry) => normalizeId(entry.slug) === wanted)
  if (exact) return exact
  return candidates.find((entry) => {
    const slug = normalizeId(entry.slug)
    return slug.length > 4 && (slug.includes(wanted) || wanted.includes(slug))
  }) ?? null
}

async function searchModel(query, fetchImpl) {
  const url = `${BENCHGECKO_BASE}/models?q=${encodeURIComponent(query)}&limit=20`
  const response = await fetchImpl(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`BenchGecko HTTP ${response.status}`)
  const json = await response.json()
  return Array.isArray(json?.data) ? json.data : []
}

async function scoreFor(modelId, fetchImpl) {
  const queries = [modelId, modelId.replace(/[-_.:]/g, ' ')]
  for (const query of queries) {
    const candidates = await searchModel(query, fetchImpl)
    const hit = matchEntry(candidates, modelId)
    const rawScore = hit && (hit.benchgecko_score ?? hit.avg_score)
    if (hit && Number.isFinite(Number(rawScore))) {
      return {
        score: Number(rawScore),
        slug: hit.slug,
        name: hit.name,
        url: `https://benchgecko.ai/model/${hit.slug}`,
      }
    }
  }
  return null
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Fetch scores for every configured model and write scores.json,
 * scores-meta.json and models-snapshot.json.
 * @returns {{ total: number, found: number, scores: Record<string, number>, ids: string[] }}
 */
export async function runScoreSync({ paths = resolvePaths(), fetchImpl = fetch, logger = console, delayMs = 150 } = {}) {
  const models = addedModels(paths.profileDir)
  const ids = models.map((entry) => entry.model).sort()
  mkdirSync(paths.dir, { recursive: true })
  const log = typeof logger?.info === 'function' ? logger.info.bind(logger) : (message) => console.log(message)
  // Keep scores of models that were configured earlier but are not in the current
  // list, so the price panel can still show them; current models are refreshed.
  let scores = {}
  let meta = {}
  try {
    const previousScores = JSON.parse(readFileSync(paths.scores, 'utf8'))
    if (previousScores && typeof previousScores === 'object' && !Array.isArray(previousScores)) scores = previousScores
  } catch {
    scores = {}
  }
  try {
    const previousMeta = JSON.parse(readFileSync(paths.meta, 'utf8'))
    if (previousMeta && typeof previousMeta === 'object' && !Array.isArray(previousMeta)) meta = previousMeta
  } catch {
    meta = {}
  }
  for (const entry of models) {
    const at = new Date().toISOString()
    try {
      const hit = await scoreFor(entry.model, fetchImpl)
      if (hit) {
        scores[entry.model] = hit.score
        meta[entry.model] = { ...hit, provider: entry.provider, asOf: at }
        log(`[cost-balance] ${entry.model} -> ${hit.score} (${hit.slug})`)
      } else {
        delete scores[entry.model]
        meta[entry.model] = { provider: entry.provider, missing: true, asOf: at }
        log(`[cost-balance] ${entry.model} not scored yet`)
      }
    } catch (error) {
      meta[entry.model] = { provider: entry.provider, error: String(error?.message ?? error), asOf: at }
      log(`[cost-balance] ${entry.model} sync error: ${error?.message ?? error}`)
    }
    if (delayMs > 0) await sleep(delayMs)
  }
  writeFileSync(paths.scores, `${JSON.stringify(scores, null, 2)}\n`, 'utf8')
  writeFileSync(paths.meta, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  writeFileSync(paths.snapshot, `${JSON.stringify({ ids, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
  return { total: models.length, found: Object.keys(scores).length, scores, ids }
}

/** Compare the configured model list against the last snapshot. */
export function checkNewModels(paths = resolvePaths()) {
  const current = addedModels(paths.profileDir).map((entry) => entry.model).sort()
  let previous = []
  try {
    const snapshot = JSON.parse(readFileSync(paths.snapshot, 'utf8'))
    if (Array.isArray(snapshot?.ids)) previous = snapshot.ids
  } catch {
    // No snapshot yet -> treat as changed so the first run fills the scores.
  }
  return { changed: JSON.stringify(current) !== JSON.stringify(previous), current, previous }
}

/**
 * Decide whether the automatic task should run a full sync now: when the
 * configured model list changed, or the last snapshot is older than `fullDays`.
 */
export function shouldSync(paths = resolvePaths(), { fullDays = 7, now = Date.now() } = {}) {
  const changed = checkNewModels(paths)
  if (changed.changed) return { run: true, reason: 'models' }
  let updatedAt = 0
  try {
    updatedAt = Date.parse(JSON.parse(readFileSync(paths.snapshot, 'utf8')).updatedAt ?? '') || 0
  } catch {
    updatedAt = 0
  }
  if (!updatedAt || now - updatedAt >= fullDays * 24 * 3600 * 1000) return { run: true, reason: 'stale' }
  return { run: false, reason: 'fresh' }
}

/** Model prefixes actually seen in the cost-meter ledger, as a fallback for the "added models" list. */
export function usedModels(ledger) {
  const seen = new Map()
  for (const day of Object.values(ledger?.days ?? {})) {
    for (const key of Object.keys(day?.byProviderModel ?? {})) {
      const text = String(key)
      const at = text.indexOf(':')
      const provider = at === -1 ? text : text.slice(0, at)
      const model = at === -1 ? text : text.slice(at + 1)
      if (!seen.has(key)) seen.set(key, { provider, model })
    }
  }
  return [...seen.values()]
}
