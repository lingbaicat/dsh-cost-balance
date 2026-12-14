# 余额与模型评分

`dsh-cost-meter` 的配套插件：在模型选择器旁显示模型价格与 BenchGecko 综合能力评分，提供可搜索、筛选、排序的价格/评分面板，并按 cost-meter 账本里的估算花费自动扣减手动记录的账户余额。

## 功能

- **模型选择器旁**：每个模型显示「名称 · 输入价/输出价 · ★综合能力评分」。
- **「模型」面板**：搜索、按厂商筛选、只看已配置的模型、按评分/输入价/输出价/缓存命中价/名称排序；列显示输入、输出、缓存命中单价（每百万 token）与综合能力分。
- **账户余额**：按 `accounts.json` 记录初始余额，输出随估算花费递减的 `remaining`；支持到期归零（`expires`）和按到期顺序扣减（`group` + `order`）。
- **评分自动同步**：插件加载后约 15 秒检查一次，之后每 6 小时检查；配置的模型列表变化或上次快照超过 7 天时，从 BenchGecko 拉取并写入 `scores.json`。面板里的「刷新评分」可立即触发。
- **今日用量**：面板顶部显示各账户今日已用与折算合计。

## 数据来源与依赖

- 价格与花费：`dsh-cost-meter` 的账本（`$DSH_HOME/storages/cost-meter/ledger.json`）。**需要先安装并启用 `dsh-cost-meter`**。
- 能力评分：BenchGecko 公开 JSON API（无 key，CC BY 4.0，需注明来源）。未收录或未打分的模型显示为缺失，不臆造。
- 账户定义：`$DSH_HOME/storages/cost-balance/accounts.json`（见 README）。

## 自动扣减怎么算

`剩余 = 初始余额 − 自 baseline 起该厂商在账本里的估算花费`。

账本按自然日聚合，只统计在 DSH 内发生的调用；厂商控制台直接产生的用量不计入，属于估算。

## 路由

- `GET /plugins/cost-balance/status`：`{ accounts, rate, configured }`
- `GET /plugins/cost-balance/prices`：`{ rows, added, scores }`
- `POST /plugins/cost-balance/sync`：立即刷新评分

## 限制

- 依赖 `dsh-cost-meter` 的账本格式与价格表；未安装时价格/余额接口返回 500。
- 只在 DSH 运行时自动同步评分；不在 DSH 运行期间不会执行。
- 每日粒度，统计起点当天早于起点时刻的花费也会计入。
