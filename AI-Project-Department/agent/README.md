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
WAL + FTS5 + 服务端分页）。三张报表（合并口径）+ 勾稽校验 + 物化 KPI 都在 SQL 侧算好，
前端只做展示。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/finreport/chains?year=` | 产业链目录、一二级环节骨架、覆盖户数、Schema |
| GET | `/api/finreport/chains/<chain>/overview?agg=&segment=&year=` | 单链 9 项指标聚合（均值/中位/合计） |
| GET | `/api/finreport/companies?chain=&page=&pageSize=&sort=&q=` | 企业名册（真分页 / 游标 / 批量 ids） |
| GET | `/api/finreport/search?q=&chain=&limit=` | FTS5 快捷检索（⌘K / 侧栏） |
| GET | `/api/finreport/companies/<code>` | 单户四表 + 现金流 + 半年报 + 勾稽摘要 + 上下户 |
| GET | `/api/finreport/companies/<code>/checks?period=&status=` | 单户勾稽明细（分页） |
| PUT | `/api/finreport/workbook?stockCode=&chain=&segment=` | 上传五页基础分析表 Excel 实时落库 |

数据从哪来：上游的《五页基础分析表》是私有工作簿，仓库里没有。本地想跑通页面时用：

```bash
python tools/import_finreport_public.py      # 东财 F10 三表 → finreport.db（三链上市企业）
python tools/import_finreport_revenue.py     # 补「营业收入构成」（按产品 / 按地区）
```

脚本把金额统一换算成**亿元**（与五页模板口径一致），报告期保留 2023 年及以后。
导入后 `python agent/service.py` 重启即可，`/api/health` 的 `finreport` 段会返回企业数。

业务方给了《基础分析表》工作簿时，用这份脚本按表格覆盖单家企业（可重复执行，幂等）：

```bash
python tools/update_finreport_workbooks.py path/to/某公司_基础分析表.xlsx
python tools/update_finreport_workbooks.py --dir "G:/.../财报分析"    # 目录下全部
python tools/update_finreport_workbooks.py --dir ... --dry-run        # 只比对不落库
```

覆盖范围：三张报表按（报告期 × 合并/本部）整行覆盖；「营业收入构成」按产品的期次整段替换
（工作簿只到年报的，2026H1 等东财补的期次保留）；季报、按地区收入不受影响。
落库后自动重算 KPI、FTS5 与勾稽校验 —— 校验里 `insufficient` 多为季报缺分产品收入，属正常。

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
