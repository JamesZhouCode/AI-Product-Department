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

## 财报分析（/api/finreport/*）

「智能决策 · 财报分析」页由独立的 `agent/data/finreport.db` 驱动（同样零第三方依赖，
WAL + FTS5 + 服务端分页）。后端提供合并报表、勾稽校验和企业指标，前端按当前链名册汇总概览。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/finreport/chains?year=` | 产业链目录、一二级环节骨架、覆盖户数、Schema |
| GET | `/api/finreport/chains/<chain>/overview?agg=&segment=&year=` | 单链 9 项指标聚合（均值/中位/合计） |
| POST | `/api/finreport/statement-averages` | 按链、年份和企业名单返回合并年报各科目的均值及有效户数 |
| GET | `/api/finreport/companies?chain=&page=&pageSize=&sort=&q=` | 企业名册（真分页 / 游标 / 批量 ids） |
| GET | `/api/finreport/search?q=&chain=&limit=` | FTS5 快捷检索（⌘K / 侧栏） |
| GET | `/api/finreport/companies/<code>` | 单户四表 + 现金流 + 半年报 + 勾稽摘要 + 上下户 |
| GET | `/api/finreport/companies/<code>/checks?period=&status=` | 单户勾稽明细（分页） |
| PUT | `/api/finreport/workbook?stockCode=&chain=&segment=` | 上传单户工作簿，遇到差异返回 HTTP 409 和复核清单 |
| POST | `/api/finreport/import/zip?chain=&name=` | 上传整链 ZIP，返回异步任务 |
| GET | `/api/finreport/import/jobs/<jobId>` | 查询任务，状态为 `review` 时尚未写入 |
| POST | `/api/finreport/import/review` | 确认或取消整包更新 |
| GET | `/api/finreport/admin/summary?chain=` | 读取名册、待处理任务和可追溯的财报版本 |
| POST | `/api/finreport/admin/restore` | 恢复指定批次更新前的已有财报 |

企业详情使用接口返回的 `id`。港股代码按五位文本保存，`00666` 和 `0666.HK` 都能命中同一户。缺少证券代码的企业返回 `id:<company_id>`，证券代码查不到时返回 404。

三表均值请求示例为 `{"chain":"storage","year":2025,"companyIds":[12,35]}`。`companyIds` 取自企业索引的整数 `companyId`。旧客户端可单独传证券代码字符串数组 `codes`。指定链时只统计链内企业，跨链企业在每条所属链内计一次。省略名单取整链，传入空数组取空集。`bsCounts`、`isCounts`、`cfCounts` 依次对应三表每行的有效户数，空值跳过，零值计入。资产负债率超过 5 个有效值且有区间内样本时，只保留 ±500% 以内的数据。

历史港股缺码可在项目根目录运行 `python tools/repair_finreport_hk.py` 预览。指定 `--output path/to/new.db` 只生成新副本，按企业全称、信用代码、上市名录和链归属核对，冲突或不唯一的记录保留原状。工具不会切换服务使用的数据库。

数据从哪来：上游的《五页基础分析表》是私有工作簿，仓库里没有。本地想跑通页面时用：

```bash
python tools/import_finreport_public.py      # 东财 F10 三表 → finreport.db（三链上市企业）
python tools/import_finreport_revenue.py     # 补「营业收入构成」（按产品 / 按地区）
```

脚本把金额统一换算成**亿元**（与五页模板口径一致），报告期保留 2023 年及以后。
导入后 `python agent/service.py` 重启即可，`/api/health` 的 `finreport` 段会返回企业数。

已有工作簿可用本地脚本更新。解析 Excel 需要安装 `openpyxl`。

```bash
python tools/update_finreport_workbooks.py path/to/某公司_基础分析表.xlsx
python tools/update_finreport_workbooks.py --dir "G:/.../财报分析"    # 目录下全部
python tools/update_finreport_workbooks.py --dir ... --dry-run        # 只输出解析概览
python tools/update_finreport_workbooks.py path/to/某公司_基础分析表.xlsx --review-token 本次复核凭据
```

### 共享财报的更新和恢复

名册按链维护，同一法人、期间和口径共用一份财报。更新通过后，所有归属链同时读到新值。管理页「财报分析数据」可以核对受影响的企业、产业链、报表科目和旧值、新值，导出 CSV 后再确认整个批次。确认与取消均作用于整个批次，搜索条件只影响屏幕展示。

- 在不移除企业的前提下，首次入库和数值一致的工作簿直接处理。已有报表发生变值、补值、空值保护、分项移除或说明变化时，先返回差异清单。审核期间不写入本批数据。单户和整包均在写事务中重新比较导入内容、现有财报及归属，过期的复核不能覆盖较新的值。
- 三张主表及同期间、同维度、同名同序号的收入构成字段保留旧值，只有上传的非空值才能更新，0 是有效数字。两边非零同号时，金额绝对差小于 0.000000001 亿元、比率小于 0.0000000001 时保留旧值。此类尾差单独列示，不单独触发确认。
- 收入构成整期未提供时保留原期，分类更换造成旧分项退出时需额外确认。无人值守的产品及地区补数只新增尚不存在的维度和期间，避免删除原数据。
- ZIP 应包含当前链的完整名册。任一企业工作簿损坏、缺少必要主表页签、三张主表均无有效数据或企业重复时，整包不写入。错误明细会列出文件名及原因。总览、清单等非财报附件可跳过。
- 只要原有企业未列入新名册，即使企业总数不变、所有金额一致，也要单独复核移除名单。确认后，仍有其他归属的企业只从本链解绑，无其他归属的企业及其历史财报会被删除。若发现漏传，请取消并上传完整包。
- 复核通过时保存有实际变动的企业的原报表和编制说明。管理页「共享财报版本记录」按批次回退，所有涉及的企业必须仍与更新后的版本相符，任何一家有后续变更或归属变动即拒绝整个回退。回退会重算企业指标、勾稽，保留现有名册和新增企业，不能恢复被移除的企业。版本记录随批次清理，最多保留 100 个有变更的批次。v4 之前的历史覆盖没有回退快照。

### 收入构成与历史漏行恢复

首次启动时财报库升级到 v5，保留原有明细和版本。工作簿主表中同名分项按出现次序从 1 编号，上下两块独立编号后配对，跳过补充披露和独立核对区。企业详情的年报、半年报明细用原名和 `productSeq` 区分同名行。合并口径产品分项的勾稽差异由 `reconciliation.productDiffs` 返回，表四按期间提示并标注「待核」。

升级不会自动补出旧版已覆盖的明细。恢复单户时，用上面的 `tools/update_finreport_workbooks.py` 命令重导同一份原工作簿，按需用 `--db` 指定目标库。核实差异清单中的新增行、期间、金额及其他变更后，再用同一文件和本次 `--review-token` 确认。重新查询该户，核对各期分项与合并利润表。单户修复避免上传只含该户的整链 ZIP。

### 调用约定

配置了 `ATLAS_TOKEN` 时，管理、任务查询和写入接口需要 `X-Atlas-Token`。上传 ZIP 后轮询 `jobId`。待复核时返回 `review.token` 和 `review.companies`。每链最多保留一份待审解析结果，15 分钟内重新打开管理页可继续复核。同链重新上传、服务重启或到期后旧预览失效。确认时不需要重传 ZIP。

```json
{"jobId":"任务编号","chain":"storage","action":"confirm","token":"本次复核凭据","allowProductRemovals":false,"allowCompanyRemovals":false}
```

仅有名册变动时，`review.companies` 可以为空。请检查 `review.companyRemovals` 中每家企业的剩余产业链 `remainingChains` 和历史报表删除标记 `willDelete`。管理员明确批准移除企业后才传布尔值 `allowCompanyRemovals: true`。产品分项移除仍使用独立的 `allowProductRemovals`。缺少必要确认会返回 HTTP 400，任务保留在待复核状态。提交时如待移除企业的财报或归属已变化，旧确认失效，整包不写入。

取消时将 `action` 改为 `cancel`。确认后继续轮询至 `done` 或 `error`。成功结果的 `unlinked` 为本链移除总数，其中 `removedOrphans` 为删除历史财报的企业数。回退请求体示例为 `{"batchId":42,"confirm":true}`，请替换为实际的整数批次号。

单户 PUT 在 HTTP 409 带有 `review` 时，将 `review.token` 放入 `X-Finreport-Review` 请求头，用相同参数和原始工作簿重新提交。若已核准产品分类移除，再传 `X-Finreport-Allow-Product-Removals: 1`。命令行工具对应参数为 `--review-token` 和 `--allow-product-removals`。HTTP 409 不含 `review` 时重新发起检查。

## 环境变量

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `AGENT_PORT` | 监听端口 | 8787 |
| `AGENT_HOST` | 监听地址 | 127.0.0.1 |
| `ATLAS_DB` | 数据库文件路径 | `agent/data/atlas.db` |
| `FINREPORT_DB` | 财报库文件路径 | `agent/data/finreport.db` |
| `ATLAS_TOKEN` | 设置后上传/删除需带 `X-Atlas-Token` 头 | 不校验 |

## 目录

```
agent/
├── atlas_store.py        # SQLite 存储层：按文件覆盖、合并读取、原件 BLOB
├── finreport_store.py    # 财报库：三表宽表 + KPI 物化 + FTS5 + 勾稽校验
├── finreport_parser.py   # 五页基础分析表 Excel 解析
├── finreport_atlas_sync.py # 与产业链主页一二级环节骨架同源同步
├── service.py            # 标准库 HTTP 服务（ThreadingHTTPServer + WAL）
├── sql/                  # finreport_schema.sql
├── data/                 # atlas.db / finreport.db（不入 Git）
└── tests/                # 存储层与 HTTP 端到端单测
```

前端接线见 `frontend/src/features/admin/atlasBackend.js`（客户端）、
`AdminPanel.jsx`（上传落库）与 `useAppData.js`（启动读库，失败回退本地缓存）。
