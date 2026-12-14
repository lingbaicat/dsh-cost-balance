# dsh-cost-balance

Companion plugin for [dsh-cost-meter](https://github.com/Han-1413141/dsh-cost-meter): show model prices and [BenchGecko](https://benchgecko.ai) capability scores next to the model selector, open a sortable price/score panel, and turn recorded account balances into balances that decrease with the ledger's estimated spend.

> 中文说明见下方。

## Features

- **Inline prices and scores** — every model in the composer's model selector shows `name · input/output price · ★score`.
- **Model panel** — opened from the **模型** button in the composer: search, filter by provider, "只看已添加的模型", sort by score / input price / output price / cached-input price / name; shows input, output, cached-input and capability score per million tokens, plus today's usage per account.
- **Spend-decreasing balances** — `accounts.json` records an initial balance, a baseline timestamp and provider prefixes; the plugin computes `remaining = initial − estimated spend since the baseline`, with expiry (`expires`) and earliest-expiry-first waterfall groups (`group` + `order`).
- **Automatic score sync** — shortly after load and every 6 hours the plugin checks whether the configured model list changed or the last snapshot is older than 7 days, then fetches BenchGecko scores and writes `scores.json`. The panel's **刷新评分** button triggers it immediately.

## Requirements

- DeepSeek Harness (tested with `0.2.2-rc.5`).
- **[dsh-cost-meter](https://github.com/Han-1413141/dsh-cost-meter)** installed and enabled — this plugin reads its ledger for prices and estimated spend.

## Install

```sh
# first install the ledger plugin if you do not have it yet
dsh plugin --profile web add dsh-cost-meter

# then this plugin
dsh plugin --profile web add github:lingbaicat/dsh-cost-balance
```

Desktop users: use the profile name `desktop` instead of `web` and restart the app after installing. Replace the profile name with yours if different. After installing, refresh the page.

## Usage

### Model prices and scores

The model selector in the composer shows the price and BenchGecko score for each model. Click the **模型** button to open the searchable panel. Scores that BenchGecko has not published for a model are simply omitted (no guessed values).

### Account balances

Create `$DSH_HOME/storages/cost-balance/accounts.json` (`DSH_HOME` defaults to `~/.dsh` on Windows, macOS and Linux):

```json
{
  "baseline": 1780000000000,
  "accounts": [
    {
      "id": "example",
      "label": "Example balance",
      "providers": ["xiaomi"],
      "initial": 10,
      "unit": "USD"
    }
  ]
}
```

See `examples/accounts.example.json`. Field reference:

| field | required | meaning |
|---|---|---|
| `baseline` | no | Sync anchor in milliseconds. Usage from that local day onward is subtracted; defaults to today. |
| `accounts[].id` | yes | Stable key used by the status route. |
| `accounts[].label` | no | Display name; defaults to `id`. |
| `accounts[].providers` | yes | Prefixes of cost-meter ledger keys (`byProviderModel` keys like `xiaomi:mimo-v2.6-pro` → `xiaomi`). |
| `accounts[].initial` | yes | Starting balance. |
| `accounts[].unit` | no | `USD` (default), `CNY` or `EUR`; `CNY` converts using the ledger's exchange rate. |
| `accounts[].expires` | no | Date `YYYY-MM-DD`. From 00:00 UTC on that day the balance is reported as 0. |
| `accounts[].group` + `order` | no | Accounts in one group consume a waterfall: lower `order` (earliest expiry) is spent first. |
| `accounts[].showTotal` | no | `false` omits `maxBudget` (no progress bar). |

The route `GET /plugins/cost-balance/status` returns the readings; the panel shows today's usage and each account's balance.

To see the balances in **dsh-cost-meter's sidebar cards**, add one custom balance per account in **设置 → 费用 → 额度 → 自定义 Provider 余额**:

- Request URL: `/plugins/cost-balance/status`
- Extract:

```json
{
  "remaining": "accounts.<id>.remaining",
  "spend": "accounts.<id>.spend",
  "maxBudget": "accounts.<id>.maxBudget"
}
```

- Unit: the account's `unit`; refresh interval: 5 minutes (or your preference).

After adding, the cost-meter cards follow the computed remaining value.

### Score sync

- **Automatic:** enabled by default. The plugin runs the check ~15 seconds after mounting and then every `checkIntervalHours` (default 6). It performs a full sync when `models-snapshot.json` no longer matches the configured model list or the last snapshot is older than `fullSyncDays` (default 7).
- **Manual from the panel:** **刷新评分**.
- **Manual from the CLI:**

```sh
node scripts/sync-scores.mjs          # full sync
node scripts/sync-scores.mjs --check  # only when the configured model list changed
```

### Plugin configuration

Add overrides under the row in your profile's `cordis.patch.yml`:

```yaml
- id: cost-balance
  name: '@lingbaicat/dsh-cost-balance'
  config:
    autoSync: true          # set false to disable automatic score sync
    checkIntervalHours: 6
    fullSyncDays: 7
```

## Data sources and attribution

- **Prices and spend:** read from dsh-cost-meter's ledger (`$DSH_HOME/storages/cost-meter/ledger.json`), which aggregates official and OpenRouter catalogs. Their accuracy belongs to dsh-cost-meter.
- **Capability scores:** [BenchGecko](https://benchgecko.ai) public JSON API, free and keyless, CC BY 4.0. Attribution is shown in the panel: `评分来源: BenchGecko`. Scores are the `benchgecko_score` field.
- **Network:** the host contacts `benchgecko.ai` only while syncing scores. No telemetry, no API keys, no credentials are read or stored by this plugin.

## Limitations

- Estimated spend counts only calls routed through DSH; usage made directly in a provider's console is not included.
- The ledger is day-granular: usage earlier on the baseline day is included.
- Adding/removing models in DSH does not change the price catalog; prices come from dsh-cost-meter's synced catalog.
- Balances are manual snapshots with automatic spend subtraction; a provider's rounding, credits and taxes are not modelled.
- Automatic sync runs only while the DSH host is running.

## 中文说明

`dsh-cost-balance` 是 `dsh-cost-meter` 的配套插件：在模型选择器旁显示每个模型的**输入/输出价格**与 **BenchGecko 综合能力评分**，提供可搜索、筛选、排序的价格/评分面板；同时把你在 `accounts.json` 里手动记录的账户余额变成**随估算花费递减的余额**。

### 安装

```sh
dsh plugin --profile web add dsh-cost-meter
dsh plugin --profile web add github:lingbaicat/dsh-cost-balance
```

Desktop 用 `--profile desktop`，安装后重启应用；装完刷新页面。

### 账户配置

文件：`$DSH_HOME/storages/cost-balance/accounts.json`（Windows 默认 `C:\Users\<你>\.dsh\storages\cost-balance\accounts.json`）。格式见上方字段表与 `examples/accounts.example.json`。

要让余额显示在 dsh-cost-meter 侧栏卡片里：在「设置 → 费用 → 额度 → 自定义 Provider 余额」新增配置，请求 URL 填 `/plugins/cost-balance/status`，解析规则填 `{"remaining":"accounts.<id>.remaining","spend":"accounts.<id>.spend","maxBudget":"accounts.<id>.maxBudget"}`，单位与 `unit` 一致即可。

### 评分同步

默认自动：插件加载约 15 秒后检查一次，之后每 6 小时检查；模型列表变化或距上次快照超过 7 天时，从 BenchGecko 拉取评分。面板「刷新评分」可立即触发；也可手动运行 `node scripts/sync-scores.mjs`。评分来源为 BenchGecko（CC BY 4.0，面板已标注）。

### 限制

估算只统计 DSH 内调用、按自然日聚合；评分缺失的模型不显示分数；自动同步只在 DSH 运行期间执行。

## License

MIT. See [LICENSE](LICENSE).
