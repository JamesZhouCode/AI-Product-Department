# 产业链图谱 · 管理员上传数据服务

管理员在页面上传的 Excel 文件落后端 SQLite 库（此前仅存浏览器本地，
localStorage / IndexedDB 各自为政、换浏览器即丢）。后端由纯 Python
标准库实现，零第三方依赖。

## 一次跑通

```bash
# 1. 启动数据服务（默认 127.0.0.1:8787，与前端 vite 代理一致）
python agent/service.py

# 2. 前端 pnpm dev，管理员入口上传 Excel —— 文件与解析结果同时落库
```

后端单测：

```bash
python -m unittest discover -s agent/tests -t agent
```

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 库状态 + 各产业组文件/企业数（兼容「链知智答」连接探测） |
| PUT | `/api/atlas/file?industry=&name=&kind=` | 上传 Excel 原件（raw body），同名文件覆盖旧档 |
| POST | `/api/atlas/file/<id>/data` | 写入该文件解析结果 `{data, details}`，整包覆盖 |
| GET | `/api/atlas/data?industry=&trim=1` | 该产业组全部文件按上传时间合并的数据源；`trim=1` 按展示口径裁剪（关系只留链内两端、详情不随包返回），首屏用它 |
| GET | `/api/atlas/files?industry=` | 已落库文件清单（含企业/关系计数） |
| DELETE | `/api/atlas/file/<id>` | 删除单个文件及其全部数据（企业/关系/详情随之消失） |
| DELETE | `/api/atlas/group?industry=` | 清空该产业组全部上传数据（「恢复默认数据」，回到内置分片） |

JSON 响应在客户端支持时自动 gzip（≥4 KB），合并数据源未压缩可达上百 MB，压缩后约 1/8。

## 环节口径

企业信息表若同时含新旧列，**一级环节取「一级环节」、二级环节取「二级环节」**；
只有老模板（无这两列）时才回退到「主要环节 / 全部环节 / 主营技术定位」。

## 资本市场波动表 / 项目信息表

第三、第四类上传文件（前者表头含 `资本波动类型 + 工商全称`，后者含
`项目名称 + 工商全称`）分别解析为 `data.capitalEvents` / `data.projectEvents`：

- 合并时按 `name|type|acceptedAt|amount`（资本）与 `name|projectName|startedAt|type`
  （项目）去重，与企业和关系互不影响；
- 挂在企业上按 **统一社会信用代码优先、工商全称兜底**，写入 `company.capitalEvents`
  （按受理日期倒序）/ `company.projectEvents`（按项目开始时间倒序），
  供地图「资本市场波动」「参与重大项目」标签筛选与详情卡展示；
- 表里出现但企业表没有的主体只保留在 `data.capitalEvents` / `data.projectEvents`，不上图；
- 文件清单与 `counts` 同步给出 `capitalCount / capitalEventCount` 与
  `projectCount / projectEventCount`。

## 企业营销信息表

第五类上传文件（表头含 `已营销 / 已开户 / 已存款 / 已贷款 / 存在中收` 中至少两项 +
企业全称）解析为 `data.marketingRecords`：

- 一行一家企业，按 **统一社会信用代码优先、工商全称兜底** 去重（同企业重复行后者覆盖）；
- 挂在企业上写入 `company.marketing`：`status`（最高档）、`statuses`（达成档位，从高到低）、
  各阶段布尔值，以及 `depositLevel / loanLevel / feeLevel` 级别；
- 档位顺序为 `marketing → account → deposit → loan → fee`（已营销 → 已开户 → 已存款 →
  已贷款 → 中收），前端地图「营销状态」标签条与详情卡只认这份表 ——
  表里没有的企业即「未营销」，不再使用任何演示事件；
- `counts` 同步给出 `marketingRecordCount / marketingCompanyCount`，文件清单给出 `marketingCount`。

## 覆盖口径（按文件）

- `(industry_group, file_name)` 唯一：**同名文件再次上传时整包替换**
  （原件 + 解析数据级联删除重建），不同名文件互不影响。
- 合并读取按 `uploaded_at` 升序逐文件叠加：企业按 `id`、关系按
  `from|to|type|来源表|日期`、详情按 `company_id`，**后上传者覆盖先上传者**。
- Excel 原件以 BLOB 存库（`atlas_files.content`），可随时取回重新解析。
- 产业组键统一为六个组 id（`storage` / `compute` …）：中文标签「储能产业链」
  会自动归一，前端传标签或 id 都落在同一分组。

## 删除口径

- **删单个文件**：该文件带来的企业、关系、详情立即从合并结果中消失，前端
  下一次读取即刷新；同名本地原件（IndexedDB）一并清理，避免回退读回旧数据。
  - 删「企业信息表」→ 该链企业清空，关系因缺少端点不再上图；
  - 删「关系表」→ 供销/股东等关系消失，企业保留。
- **删到一份不剩**：写入 `atlas_group_state` 的「已清空」标记，合并读取返回
  **空数据**（`cleared: true`），前端显示无数据，而不是回落到内置静态分片。
  重新上传任一文件即撤销该标记。
- **`DELETE /api/atlas/group`**：清空文件与标记，前端回到内置静态分片。

## 环境变量

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `AGENT_PORT` | 监听端口 | 8787 |
| `AGENT_HOST` | 监听地址 | 127.0.0.1 |
| `ATLAS_DB` | 产业链图谱数据库文件路径 | `agent/data/atlas.db` |
| `FINREPORT_DB` | 财报数据库文件路径（按五页基础分析表模板建模） | `agent/data/finreport.db` |
| `ATLAS_TOKEN` | 设置后上传/删除需带 `X-Atlas-Token` 头 | 不校验 |

## 财报 SQLite 数据库与接口（`finreport.db`）

财报模块严格按 `doc/基础分析表20261201.xlsx` 的 5 个 Sheet 建模（DDL 见 `agent/sql/finreport_schema.sql`）：
- `fr_balance_sheet`（资产负债表 27 列 + 3 扩展列）、`fr_income_statement`（利润表 27 列）、`fr_cash_flow`（现金流量表 33 列 + 2 扩展列）
- `fr_revenue_composition`（营业收入构成动态产品线/地区明细）、`fr_reconciliation_check`（Sheet 5 全部 13 条勾稽规则核验结果）
- `fr_chain` / `fr_chain_segment` / `fr_company` / `fr_company_chain`（三链主归属与跨链协入隔离）、`fr_statement_note` / `fr_import_batch`、`v_company_period_kpi` 视图

批量导入与单户导入：

```bash
# 从 v2 批量结果目录（如 output/v2/全量385家）按产业链主页同源口径重建库（推荐）
python tools/import_finreport_db.py --v2-batch-dir /Users/matthew/projects/财报/output/v2/全量385家 --homepage-only --reset --preferred-chain ic

# 增量同步 output/v2_*半年报 下全部最新 v2 半年报结果
python tools/import_finreport_db.py --v2-sync

# 仅以 output/v2_*半年报 目录重建纯净 v2 财报库
python tools/import_finreport_db.py --v2-only

# 导入单份五页/v2基础分析表 Excel（不传 --segment 时自动按主页清单匹配一二级环节与跨链）
python tools/import_finreport_db.py --file path/to/公司_财报分析.xlsx --stock-code 688385
```

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/finreport/chains?year=2025` | 轻量产业链目录、环节统计与 Schema（约 3 KB，不含全量企业列表） |
| GET | `/api/finreport/chains/<chain>/overview?agg=avg\|med\|sum&segment=&includeCross=0\|1&year=2025` | SQL 下推单条产业链 9 项指标聚合与全链均值基准 |
| GET | `/api/finreport/companies?chain=&segment=&includeCross=0\|1&q=&sort=&page=1&pageSize=30&cursor=&ids=` | 服务端真分页企业列表（延迟关联 Offset / Keyset 游标 / FTS5 / 批量对比 IDs，`pageSize <= 100`） |
| GET | `/api/finreport/search?q=&chain=&limit=20&year=2025` | FTS5 倒排索引快捷检索（⌘K 与侧边栏专用，`limit <= 50`） |
| GET | `/api/finreport/companies/<code>?year=2025` | 单户四表 + 完整现金流 + 半年报 + 勾稽摘要 + 同链上下户 |
| GET | `/api/finreport/companies/<code>/checks?period=&status=&scope=&page=1&pageSize=50` | 单户 Sheet 5 勾稽校验明细（服务端分页） |
| GET | `/api/finreport/index?year=2025` | 兼容接口：全量目录与 KPI 清单 |
| PUT | `/api/finreport/workbook?stockCode=&chain=&segment=&name=` | 上传五页基础分析表 Excel 实时解析落库并刷新物化 KPI 与 FTS5 |

## 目录

```
agent/
├── atlas_store.py        # 产业链图谱 SQLite 存储层：按文件覆盖、合并读取、原件 BLOB
├── finreport_store.py    # 财报 SQLite 存储层（纯标准库）：五页宽表 + 13 条勾稽 + 总览聚合
├── finreport_parser.py   # 五页基础分析表（基础分析表20261201模板）Excel 解析器
├── sql/
│   └── finreport_schema.sql # 财报 SQLite DDL（11 张表 + v_company_period_kpi 视图）
├── service.py            # 标准库 HTTP 服务（ThreadingHTTPServer + WAL）
├── data/                 # atlas.db & finreport.db（不入 Git）
└── tests/                # 存储层与 HTTP 端到端单测
```

前端接线见 `frontend/src/features/admin/atlasBackend.js`（客户端）、
`AdminPanel.jsx`（上传落库）与 `useAppData.js`（启动读库，失败回退本地缓存）。
