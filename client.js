window.__ModuleLoader__.load({
  id: '@lingbaicat/dsh-cost-balance',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useCallback } = React

    const SYMBOL = { CNY: '¥', USD: '$', EUR: '€' }

    function fmtMoney(unit, value) {
      if (value === null || value === undefined) return '—'
      const n = Number(value)
      if (!Number.isFinite(n)) return '—'
      const digits = Math.abs(n) < 0.01 ? 4 : 2
      return (SYMBOL[unit] ?? '') + n.toFixed(digits)
    }

    async function getJson(url) {
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return response.json()
    }

    let pricesCache = null
    let pricesPromise = null
    function loadPrices() {
      if (pricesCache) return Promise.resolve(pricesCache)
      if (!pricesPromise) {
        pricesPromise = getJson('/plugins/cost-balance/prices')
          .then((value) => { pricesCache = value; return value })
          .catch((error) => { pricesPromise = null; throw error })
      }
      return pricesPromise
    }

    /** Resolve a model's capability score from the score map (id or normalized id keys). */
    function scoreOf(scores, ids) {
      if (!scores) return null
      for (const id of ids) {
        if (!id) continue
        if (scores[id] !== undefined && scores[id] !== null) return Number(scores[id])
        const normalized = normalizeId(id)
        for (const [key, value] of Object.entries(scores)) {
          if (normalizeId(key) === normalized && value !== null && value !== undefined) return Number(value)
        }
      }
      return null
    }

    /** Inline name + price + score shown in the composer's model selector and menu. */
    function ModelLabel({ provider, model }) {
      const [prices, setPrices] = useState(pricesCache)
      useEffect(() => {
        if (pricesCache) return undefined
        let alive = true
        loadPrices().then((value) => { if (alive) setPrices(value) }).catch(() => { })
        return () => { alive = false }
      }, [])
      if (!model) return null
      const row = prices ? findPrice(prices.rows, provider && provider.id, model.id) : null
      const score = prices ? scoreOf(prices.scores, [model.id, row && row.model]) : null
      const name = model.name || model.id
      const symbol = row ? (row.currency === 'CNY' ? '¥' : '$') : '$'
      const input = row ? priceNumber(row, 'input') : null
      const output = row ? priceNumber(row, 'output') : null
      const priceLabel = row
        ? symbol + (input === null ? '—' : input) + ' / ' + symbol + (output === null ? '—' : output)
        : null
      const scoreLabel = score === null || Number.isNaN(score)
        ? null
        : '★' + (Number.isInteger(score) ? score : score.toFixed(1))
      const title = [name, row ? priceText(row) : null, scoreLabel ? '综合能力 ' + scoreLabel.replace('★', '') + '（BenchGecko）' : null]
        .filter(Boolean).join(' · ')
      if (!name && priceLabel === null && scoreLabel === null) return null
      return h('span', {
        title,
        style: { display: 'inline-flex', alignItems: 'baseline', gap: 6, whiteSpace: 'nowrap' },
      },
      name ? h('span', { key: 'name' }, name) : null,
      priceLabel !== null ? h('span', {
        key: 'price',
        style: { opacity: 0.6, fontSize: '0.85em', fontVariantNumeric: 'tabular-nums' },
      }, priceLabel) : null,
      scoreLabel !== null ? h('span', {
        key: 'score',
        style: { opacity: 0.6, fontSize: '0.85em', fontVariantNumeric: 'tabular-nums' },
      }, scoreLabel) : null)
    }

    function normalizeId(value) {
      return String(value ?? '').toLowerCase().replace(/^.*\//, '').replace(/[^a-z0-9.]/g, '')
    }

    function priceNumber(row, field) {
      if (!row) return null
      if (row.currency === 'CNY' && row.cny) return row.cny[field] ?? null
      return row[field] ?? null
    }

    function priceText(row) {
      if (!row) return ''
      const symbol = row.currency === 'CNY' ? '¥' : '$'
      const input = priceNumber(row, 'input')
      const output = priceNumber(row, 'output')
      return '入 ' + symbol + (input === null ? '—' : input) + ' · 出 ' + symbol + (output === null ? '—' : output)
    }

    /** Find the catalog row for a provider/model pair, tolerating route and alias differences. */
    function findPrice(rows, provider, model) {
      if (!Array.isArray(rows) || !model) return null
      const exact = rows.find((row) => row.model === model && row.provider === provider)
      if (exact) return exact
      const byModel = rows.find((row) => row.model === model)
      if (byModel) return byModel
      const wanted = normalizeId(model)
      const normalized = rows.filter((row) => normalizeId(row.model) === wanted)
      if (normalized.length > 0) return normalized.find((row) => normalizeId(row.provider) === normalizeId(provider)) ?? normalized[0]
      return rows.find((row) => {
        const candidate = normalizeId(row.model)
        return candidate.length > 3 && (candidate.endsWith(wanted) || wanted.endsWith(candidate))
      }) ?? null
    }

    function todayCny(accounts, rate) {
      return (accounts ?? []).reduce((sum, account) => {
        const today = Number(account.today) || 0
        if (account.unit === 'CNY') return sum + today
        if (account.unit === 'USD') return sum + today * (Number(rate) || 1)
        return sum
      }, 0)
    }

    function Panel({ onClose, prices, onRefresh }) {
      const [status, setStatus] = useState(null)
      const [query, setQuery] = useState('')
      const [provider, setProvider] = useState('')
      const [onlyAdded, setOnlyAdded] = useState(false)
      const [sort, setSort] = useState('default')
      const [syncing, setSyncing] = useState(false)
      const [syncNote, setSyncNote] = useState('')

      useEffect(() => {
        let alive = true
        getJson('/plugins/cost-balance/status').then((value) => { if (alive) setStatus(value) }).catch(() => { })
        return () => { alive = false }
      }, [])

      useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      const syncScores = async () => {
        if (syncing) return
        setSyncing(true)
        setSyncNote('同步中…')
        try {
          const response = await fetch('/plugins/cost-balance/sync', { method: 'POST' })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const result = await response.json()
          if (result && result.error) throw new Error(result.error)
          await onRefresh?.()
          setSyncNote('已完成' + (result && result.total !== undefined ? '（' + result.found + '/' + result.total + '）' : ''))
        } catch (error) {
          setSyncNote('失败：' + (error && error.message ? error.message : String(error)))
        } finally {
          setSyncing(false)
        }
      }

      const rows = prices?.rows ?? []
      const added = prices?.added ?? []
      const scores = prices?.scores ?? {}
      const hasScores = Object.keys(scores).length > 0
      const addedIds = useMemo(() => new Set(added.map((entry) => normalizeId(entry.model))), [prices])
      const providers = useMemo(() => [...new Set(rows.map((row) => row.provider))].sort(), [rows])
      const filtered = useMemo(() => {
        const q = query.trim().toLowerCase()
        return rows.filter((row) => {
          if (provider && row.provider !== provider) return false
          if (onlyAdded && !addedIds.has(normalizeId(row.model))) return false
          if (!q) return true
          return (row.provider + ' ' + row.model).toLowerCase().includes(q)
        })
      }, [rows, query, provider, onlyAdded, addedIds])

      const sorted = useMemo(() => {
        const list = [...filtered]
        const scoreOfRow = (row) => {
          const value = scoreOf(scores, [row.model])
          return Number.isFinite(Number(value)) ? Number(value) : null
        }
        const priceOf = (row, field) => {
          const value = priceNumber(row, field)
          return Number.isFinite(Number(value)) ? Number(value) : null
        }
        const cmp = (aValue, bValue, direction) => {
          const an = aValue === null ? null : Number(aValue)
          const bn = bValue === null ? null : Number(bValue)
          if (an === null && bn === null) return 0
          if (an === null) return 1
          if (bn === null) return -1
          return direction * (an - bn)
        }
        if (sort === 'name') list.sort((a, b) => a.model.localeCompare(b.model))
        else if (sort === 'score') list.sort((a, b) => cmp(scoreOfRow(a), scoreOfRow(b), -1))
        else if (sort === 'input') list.sort((a, b) => cmp(priceOf(a, 'input'), priceOf(b, 'input'), 1))
        else if (sort === 'output') list.sort((a, b) => cmp(priceOf(a, 'output'), priceOf(b, 'output'), 1))
        else if (sort === 'cached') list.sort((a, b) => cmp(priceOf(a, 'cachedInput'), priceOf(b, 'cachedInput'), 1))
        return list
      }, [filtered, sort, scores])

      const shown = sorted.slice(0, 200)
      const accounts = status ? Object.values(status.accounts ?? {}) : []

      const cell = { padding: '5px 8px', fontSize: 12, verticalAlign: 'top' }
      const head = { padding: '5px 8px', fontSize: 11, opacity: 0.65, fontWeight: 600 }
      const numCell = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
      const unitSymbol = (row) => (row.currency === 'CNY' ? '¥' : '$')
      const money = (row, field) => {
        const value = priceNumber(row, field)
        return value === null ? '—' : unitSymbol(row) + value
      }

      const headerCells = [
        h('th', { key: 'model', style: Object.assign({}, head, { textAlign: 'left' }) }, '模型'),
        h('th', { key: 'provider', style: Object.assign({}, head, { textAlign: 'left' }) }, '厂商'),
        h('th', { key: 'input', style: Object.assign({}, head, numCell) }, '输入'),
        h('th', { key: 'output', style: Object.assign({}, head, numCell) }, '输出'),
        h('th', { key: 'cached', style: Object.assign({}, head, numCell) }, '缓存命中'),
      ]
      if (hasScores) headerCells.push(h('th', { key: 'score', style: Object.assign({}, head, numCell) }, '综合能力'))

      const bodyRows = shown.map((row, index) => {
        const cells = [
          h('td', { key: 'model', style: cell }, row.model),
          h('td', { key: 'provider', style: Object.assign({}, cell, { opacity: 0.6 }) }, row.provider),
          h('td', { key: 'input', style: Object.assign({}, cell, numCell) }, money(row, 'input')),
          h('td', { key: 'output', style: Object.assign({}, cell, numCell) }, money(row, 'output')),
          h('td', { key: 'cached', style: Object.assign({}, cell, numCell, { opacity: 0.7 }) }, money(row, 'cachedInput')),
        ]
        if (hasScores) cells.push(h('td', { key: 'score', style: Object.assign({}, cell, numCell) },
          scoreOf(scores, [row.model]) ?? '—'))
        return h('tr', { key: row.provider + '/' + row.model + '/' + index }, cells)
      })

      return h('div', {
        onClick: onClose,
        style: { position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,.38)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 },
      },
      h('div', {
        onClick: (event) => event.stopPropagation(),
        style: {
          width: 'min(920px, 96vw)', maxHeight: '86vh', overflow: 'auto', borderRadius: 14, padding: 18,
          background: 'var(--dsw-alias-bg-elevated, #ffffff)', color: 'inherit',
          boxShadow: '0 18px 60px rgba(0,0,0,.35)', border: '1px solid rgba(127,127,127,.28)', fontSize: 13,
        },
      },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
        h('strong', { style: { fontSize: 15 } }, '模型价格'),
        h('button', { onClick: onClose, style: { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: 'inherit', opacity: 0.7 } }, '✕')),

      h('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap', opacity: 0.8, fontSize: 12, marginBottom: 10 } },
        h('span', null, '今日已用 ¥' + todayCny(accounts, status?.rate).toFixed(4)),
        accounts.map((account) => h('span', { key: account.id, style: { opacity: 0.85 } },
          account.label.split('（')[0] + ' ' + fmtMoney(account.unit, account.today)))),
        accounts.length === 0 && status && status.configured === false
          ? h('span', { style: { opacity: 0.65 }, children: '未配置账户：编辑 ~/.dsh/storages/cost-balance/accounts.json（见 README）' })
          : null,

      h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0' } },
        h('input', {
          value: query, onChange: (event) => setQuery(event.target.value), placeholder: '搜索模型 / 厂商',
          style: { padding: '5px 9px', borderRadius: 8, border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', minWidth: 190 },
        }),
        h('select', {
          value: provider, onChange: (event) => setProvider(event.target.value),
          style: { padding: '5px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit' },
        },
        h('option', { value: '' }, '全部厂商'),
        providers.map((name) => h('option', { key: name, value: name }, name))),
        h('select', {
          value: sort, onChange: (event) => setSort(event.target.value),
          style: { padding: '5px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit' },
        },
        h('option', { value: 'default' }, '排序：默认'),
        h('option', { value: 'score' }, '综合能力 ↓'),
        h('option', { value: 'input' }, '输入价 ↑'),
        h('option', { value: 'output' }, '输出价 ↑'),
        h('option', { value: 'cached' }, '缓存命中价 ↑'),
        h('option', { value: 'name' }, '名称 A-Z')),
        h('label', { style: { display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer', fontSize: 12 } },
          h('input', { type: 'checkbox', checked: onlyAdded, onChange: (event) => setOnlyAdded(event.target.checked) }),
          '只看已添加的模型'),
        h('button', {
          onClick: syncScores,
          disabled: syncing,
          style: { border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', borderRadius: 8, padding: '2px 9px', cursor: syncing ? 'default' : 'pointer', fontSize: 12, opacity: syncing ? 0.6 : 1 },
        }, syncing ? '同步中…' : '刷新评分'),
        syncNote ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, syncNote) : null),

      h('div', { style: { opacity: 0.6, fontSize: 11, marginBottom: 4 } },
        '显示 ' + shown.length + ' / ' + filtered.length + ' 条 · 每百万 token · 价格来自 cost-meter 已同步目录'
        + (hasScores ? ' · 评分来源: BenchGecko' : '')),
      h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
        h('thead', null, h('tr', null, headerCells)),
        h('tbody', null, bodyRows))))
    }

    function Dock() {
      const [prices, setPrices] = useState(pricesCache)
      const [open, setOpen] = useState(false)
      const close = useCallback(() => setOpen(false), [])
      const refresh = useCallback(async () => {
        pricesCache = null
        pricesPromise = null
        const value = await loadPrices()
        setPrices(value)
        return value
      }, [])

      useEffect(() => {
        if (pricesCache) return undefined
        let alive = true
        loadPrices().then((value) => { if (alive) setPrices(value) }).catch(() => { })
        return () => { alive = false }
      }, [])

      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 } },
        h('button', {
          onClick: () => setOpen(true),
          style: { border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', borderRadius: 8, padding: '2px 9px', cursor: 'pointer', fontSize: 12 },
        }, '模型'),
        open ? h(Panel, { onClose: close, prices, onRefresh: refresh }) : null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label',
        }, ModelLabel))
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'cost-balance',
          order: 10,
        }, Dock))
      },
    }
  },
})
