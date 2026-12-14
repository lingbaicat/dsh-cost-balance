/**
 * @lingbaicat/dsh-cost-balance — model prices, capability scores and
 * spend-decreasing account balances on top of the dsh-cost-meter ledger.
 *
 * Reads under DSH_HOME:
 *   storages/cost-meter/ledger.json      — per-day per-provider estimated cost (USD) + price table
 *   storages/cost-balance/accounts.json  — user's account definitions (optional)
 *   storages/cost-balance/scores.json    — modelId -> BenchGecko score map (synced automatically)
 *
 * Read-only routes (plus one manual-sync endpoint):
 *   GET  /plugins/cost-balance/status -> { generatedAt, rate, currency, configured, accounts }
 *   GET  /plugins/cost-balance/prices -> { generatedAt, rows, added, scores }
 *   POST /plugins/cost-balance/sync   -> refresh BenchGecko scores now
 *
 * The plugin self-schedules its score sync: a check runs shortly after mount
 * and then every `checkIntervalHours` (default 6h). A full sync happens when
 * the configured model list changed or the last snapshot is older than
 * `fullSyncDays` (default 7 days). Set `autoSync: false` to disable it.
 */

import fs from 'node:fs'
import path from 'node:path'

import {
  addedModels,
  resolvePaths,
  runScoreSync,
  shouldSync,
  usedModels,
} from './lib/score-sync.js'

export const name = 'cost-balance'
export const inject = ['webServer']

const STATUS_ROUTE = '/plugins/cost-balance/status'
const PRICES_ROUTE = '/plugins/cost-balance/prices'
const SYNC_ROUTE = '/plugins/cost-balance/sync'

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function localDayKey(ms) {
  const date = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function readScores(paths) {
  try {
    const value = readJson(paths.scores)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
    const out = {}
    for (const [key, score] of Object.entries(value)) {
      const n = Number(score)
      if (Number.isFinite(n)) out[key] = n
    }
    return out
  } catch {
    return {}
  }
}

function providerOf(providerModelKey) {
  const text = String(providerModelKey)
  const at = text.indexOf(':')
  return at === -1 ? text : text.slice(0, at)
}

function spendUsd(ledger, prefixes, fromDay) {
  if (!Array.isArray(prefixes) || prefixes.length === 0) return 0
  const wanted = new Set(prefixes)
  let sum = 0
  for (const [date, day] of Object.entries(ledger?.days ?? {})) {
    if (date < fromDay) continue
    for (const [key, bucket] of Object.entries(day?.byProviderModel ?? {})) {
      if (!wanted.has(providerOf(key))) continue
      const cost = Number(bucket?.cost)
      if (Number.isFinite(cost) && cost > 0) sum += cost
    }
  }
  return sum
}

function toUnit(usd, unit, rate) {
  return unit === 'CNY' ? usd * rate : usd
}

function round(value) {
  return Math.round(value * 10000) / 10000
}

function expiredAt(account, now) {
  if (typeof account.expires !== 'string' || account.expires.length === 0) return false
  const at = Date.parse(`${account.expires}T00:00:00Z`)
  return Number.isFinite(at) && now >= at
}

function makeReading(account, consumed, today, isExpired) {
  const initial = Number(account.initial) || 0
  const spend = isExpired ? initial : Math.min(initial, consumed)
  const todaySpend = isExpired ? 0 : Math.min(spend, Math.max(0, today))
  const remaining = isExpired ? 0 : Math.max(0, initial - spend)
  return {
    id: account.id,
    label: account.label ?? account.id,
    unit: account.unit ?? 'USD',
    initial: round(initial),
    remaining: round(remaining),
    spend: round(spend),
    today: round(todaySpend),
    maxBudget: account.showTotal === false ? null : round(initial),
    expires: account.expires ?? null,
  }
}

function compute(ledger, config) {
  const list = Array.isArray(config?.accounts) ? config.accounts : []
  const baseline = Number(config?.baseline) || 0
  const baselineDay = baseline > 0 ? localDayKey(baseline) : localDayKey(Date.now())
  const todayDay = localDayKey(Date.now())
  const rate = Number(ledger?.config?.exchangeRate) || 1
  const now = Date.now()
  const out = {}

  for (const account of list) {
    if (!account?.id || account.group) continue
    const total = toUnit(spendUsd(ledger, account.providers, baselineDay), account.unit, rate)
    const today = toUnit(spendUsd(ledger, account.providers, todayDay), account.unit, rate)
    out[account.id] = makeReading(account, total, today, expiredAt(account, now))
  }

  const groups = new Map()
  for (const account of list) {
    if (!account?.id || !account.group) continue
    if (!groups.has(account.group)) groups.set(account.group, [])
    groups.get(account.group).push(account)
  }
  for (const members of groups.values()) {
    const ordered = [...members].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    const prefixes = [...new Set(ordered.flatMap((account) => account.providers ?? []))]
    const unit = ordered[0]?.unit ?? 'USD'
    const factor = unit === 'CNY' ? rate : 1
    let left = spendUsd(ledger, prefixes, baselineDay) * factor
    let leftToday = spendUsd(ledger, prefixes, todayDay) * factor
    for (const account of ordered) {
      if (expiredAt(account, now)) {
        out[account.id] = makeReading(account, 0, 0, true)
        continue
      }
      const initial = Number(account.initial) || 0
      const consumed = Math.min(initial, left)
      const consumedToday = Math.min(consumed, leftToday)
      left -= consumed
      leftToday -= consumedToday
      out[account.id] = makeReading(account, consumed, consumedToday, false)
    }
  }
  return out
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function priceRow(provider, model, raw) {
  const cny = raw?.cny && typeof raw.cny === 'object'
    ? {
      input: num(raw.cny.input ?? raw.cny.cacheMiss),
      output: num(raw.cny.output),
      cachedInput: num(raw.cny.cachedInput ?? raw.cny.cacheHit),
    }
    : null
  return {
    provider,
    model,
    currency: typeof raw?.currency === 'string' ? raw.currency : 'USD',
    input: num(raw?.input ?? raw?.cacheMiss),
    output: num(raw?.output),
    cachedInput: num(raw?.cachedInput ?? raw?.cacheHit),
    cacheWrite: num(raw?.cacheWrite),
    cny,
    unpriced: raw?.unpriced === true,
    billingMode: typeof raw?.billingMode === 'string' ? raw.billingMode : 'flat',
    checkedAt: typeof raw?.checkedAt === 'string' ? raw.checkedAt : null,
  }
}

function priceRows(ledger) {
  const prices = ledger?.config?.prices ?? {}
  const rows = []
  for (const [model, raw] of Object.entries(prices.models ?? {})) rows.push(priceRow('deepseek', model, raw))
  for (const [provider, table] of Object.entries(prices.providers ?? {})) {
    for (const [model, raw] of Object.entries(table?.models ?? {})) rows.push(priceRow(provider, model, raw))
  }
  return rows
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger
  const autoSync = config?.autoSync !== false
  const fullSyncDays = Math.max(1, Number(config?.fullSyncDays) || 7)
  const checkIntervalMs = Math.max(1, Number(config?.checkIntervalHours) || 6) * 3600 * 1000

  let stopped = false
  let running = null
  let timer = null

  /** Run a score sync; concurrent callers share the in-flight run. */
  const syncNow = (force) => {
    if (running) return running
    running = (async () => {
      try {
        const paths = resolvePaths()
        if (!force) {
          const decision = shouldSync(paths, { fullDays: fullSyncDays })
          if (!decision.run) return { skipped: true, reason: decision.reason }
        }
        const result = await runScoreSync({ paths, logger })
        logger?.info?.(`[cost-balance] scores synced: ${result.found}/${result.total}`)
        return { skipped: false, total: result.total, found: result.found }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger?.warn?.(`[cost-balance] score sync failed: ${message}`)
        return { error: message }
      } finally {
        running = null
      }
    })()
    return running
  }

  if (autoSync) {
    const tick = () => {
      if (stopped) return
      syncNow(false).finally(() => {
        if (!stopped) {
          timer = setTimeout(tick, checkIntervalMs)
          timer.unref?.()
        }
      })
    }
    timer = setTimeout(tick, 15000)
    timer.unref?.()
  }

  const sendJson = (res, statusCode, value) => {
    res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }

  const statusHandler = (req, res) => {
    try {
      const paths = resolvePaths()
      const ledger = readJson(path.join(paths.home, 'storages', 'cost-meter', 'ledger.json'))
      let accountsConfig = null
      try {
        accountsConfig = readJson(path.join(paths.dir, 'accounts.json'))
      } catch {
        accountsConfig = null
      }
      sendJson(res, 200, {
        generatedAt: Date.now(),
        rate: Number(ledger?.config?.exchangeRate) || 1,
        currency: 'CNY',
        configured: accountsConfig !== null,
        accounts: compute(ledger, accountsConfig),
      })
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  const pricesHandler = (req, res) => {
    try {
      const paths = resolvePaths()
      const ledger = readJson(path.join(paths.home, 'storages', 'cost-meter', 'ledger.json'))
      let added = addedModels(paths.profileDir)
      if (added.length === 0) added = usedModels(ledger)
      sendJson(res, 200, {
        generatedAt: Date.now(),
        rows: priceRows(ledger),
        added,
        scores: readScores(paths),
      })
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  const syncHandler = async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    // Same-origin guard: a POST from another origin must not trigger outbound requests.
    const origin = req.headers.origin
    const host = req.headers.host
    if (origin && host) {
      try {
        if (new URL(origin).host !== host) {
          res.writeHead(403)
          res.end()
          return
        }
      } catch {
        res.writeHead(400)
        res.end()
        return
      }
    }
    const result = await syncNow(true)
    sendJson(res, 200, result)
  }

  const disposers = [
    ctx.webServer.register({ kind: 'exact', path: STATUS_ROUTE, handler: statusHandler }),
    ctx.webServer.register({ kind: 'exact', path: PRICES_ROUTE, handler: pricesHandler }),
    ctx.webServer.register({ kind: 'exact', path: SYNC_ROUTE, handler: syncHandler }),
  ]

  ctx.effect(() => () => {
    stopped = true
    if (timer) clearTimeout(timer)
    for (const dispose of disposers) dispose()
  }, 'cost-balance: routes and score sync timer')
}
