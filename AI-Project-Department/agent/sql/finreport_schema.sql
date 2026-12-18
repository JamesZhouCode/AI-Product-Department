-- 产业链财报模块 · SQLite 数据库建表脚本（v2.1 · 对齐数据库开发标准）
-- 源数据基准：doc/基础分析表20261201.xlsx（5 个 Sheet 1:1 映射）
-- 金额统一单位：亿元（REAL 高精度）；比率统一存小数（如 0.25 表示 25%）；空项严格存 NULL。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;

-- 0. Schema 版本迁移记录表（配合 PRAGMA user_version）
CREATE TABLE IF NOT EXISTS fr_schema_migrations (
  version     INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at  TEXT NOT NULL
);

-- ============================================================================
-- 一、产业链与企业主数据层（4 张表）
-- ============================================================================

-- 1. 产业链目录表
CREATE TABLE IF NOT EXISTS fr_chain (
  chain_code     TEXT PRIMARY KEY,          -- 'ic' | 'storage' | 'compute' ...
  atlas_group_id TEXT,                      -- 对齐 atlas.db：'integrated-circuit' | 'storage' | 'compute'
  name           TEXT NOT NULL,             -- '集成电路产业链'
  short_name     TEXT NOT NULL UNIQUE,      -- '集成电路' | '储能' | '算力'
  en_label       TEXT NOT NULL DEFAULT '',
  tagline        TEXT NOT NULL DEFAULT '',
  color_token    TEXT NOT NULL DEFAULT '--chart-1',
  status         TEXT NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active', 'planned', 'archived')),
  pool_total     INTEGER NOT NULL DEFAULT 0,   -- 清单在链总户数
  listed_target  INTEGER NOT NULL DEFAULT 0,   -- 规划纳入上市户数
  sort_order     INTEGER NOT NULL DEFAULT 100,
  updated_at     TEXT NOT NULL
);

-- 2. 产业链一级产业环节表（与产业链主页 *-chain.json 一级骨架同源）
CREATE TABLE IF NOT EXISTS fr_chain_segment (
  segment_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_code     TEXT NOT NULL REFERENCES fr_chain(chain_code) ON DELETE CASCADE,
  segment_name   TEXT NOT NULL,
  segment_code   TEXT NOT NULL DEFAULT '',
  position       TEXT NOT NULL DEFAULT '',     -- '上游' | '中游' | '下游'
  note           TEXT NOT NULL DEFAULT '',
  pool_count     INTEGER NOT NULL DEFAULT 0,   -- 该一级环节在链总户数
  listed_count   INTEGER NOT NULL DEFAULT 0,   -- 该一级环节上市户数
  sort_order     INTEGER NOT NULL DEFAULT 100,
  UNIQUE (chain_code, segment_name)
);

-- 2b. 产业链二级产业环节表（与产业链主页 *-chain.json 二级骨架同源）
CREATE TABLE IF NOT EXISTS fr_chain_subsegment (
  subsegment_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_code      TEXT NOT NULL REFERENCES fr_chain(chain_code) ON DELETE CASCADE,
  level1_name     TEXT NOT NULL,
  subsegment_name TEXT NOT NULL,
  node_key        TEXT NOT NULL DEFAULT '',    -- 如 '03-集成电路设计-数字电路芯片'
  code2           TEXT NOT NULL DEFAULT '',    -- 如 '0301' | 'U2' | 'C1'
  note            TEXT NOT NULL DEFAULT '',
  pool_count      INTEGER NOT NULL DEFAULT 0,  -- 该二级环节在链总户数
  listed_count    INTEGER NOT NULL DEFAULT 0,  -- 该二级环节上市户数
  sort_order      INTEGER NOT NULL DEFAULT 100,
  UNIQUE (chain_code, level1_name, subsegment_name)
);

CREATE INDEX IF NOT EXISTS ix_fr_subseg_chain_l1
  ON fr_chain_subsegment(chain_code, level1_name, sort_order);

-- 3. 企业主档表（统一社会信用代码 + 股票代码双唯一键，兼容上市与非上市企业）
CREATE TABLE IF NOT EXISTS fr_company (
  company_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  credit_code         TEXT UNIQUE,             -- 18 位统一社会信用代码
  stock_code          TEXT UNIQUE,             -- 6 位股票代码，如 '688012'
  stock_symbol        TEXT,                    -- 如 '688012.SH'
  exchange            TEXT NOT NULL DEFAULT '',-- '上交所' | '深交所' | '北交所'
  board               TEXT NOT NULL DEFAULT '',-- '科创板' | '创业板' | '沪市主板' | '深市主板' | '北交所'
  short_name          TEXT NOT NULL,           -- 简称，如 '复旦微电'
  full_name           TEXT NOT NULL,           -- 工商全称（对应模板 R01 标题）
  aliases_json        TEXT NOT NULL DEFAULT '[]',
  is_listed           INTEGER NOT NULL DEFAULT 1 CHECK (is_listed IN (0, 1)),
  region              TEXT NOT NULL DEFAULT '',
  branch_name         TEXT NOT NULL DEFAULT '',
  gb_industry_l1      TEXT NOT NULL DEFAULT '',
  gb_industry_l2      TEXT NOT NULL DEFAULT '',
  gb_industry_l3      TEXT NOT NULL DEFAULT '',
  gb_industry_l4      TEXT NOT NULL DEFAULT '',
  qualifications_json TEXT NOT NULL DEFAULT '{}',
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK (credit_code IS NOT NULL OR stock_code IS NOT NULL OR full_name <> '')
);

CREATE INDEX IF NOT EXISTS ix_fr_company_short ON fr_company(short_name);
CREATE INDEX IF NOT EXISTS ix_fr_company_full  ON fr_company(full_name);

-- 4. 企业-产业链归属表（严格区分主归属链与跨链协入）
CREATE TABLE IF NOT EXISTS fr_company_chain (
  company_id     INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  chain_code     TEXT NOT NULL REFERENCES fr_chain(chain_code) ON DELETE CASCADE,
  is_primary     INTEGER NOT NULL DEFAULT 1 CHECK (is_primary IN (0, 1)),
  level1_segment TEXT NOT NULL DEFAULT '',     -- 一级产业环节
  level2_segment TEXT NOT NULL DEFAULT '',     -- 二级产业环节
  level3_segment TEXT NOT NULL DEFAULT '',     -- 三级产业环节
  tier           TEXT NOT NULL DEFAULT '',     -- 行业龙头 / 重点骨干 / L1 核心 / 上市企业
  cross_label    TEXT NOT NULL DEFAULT '',     -- 跨链标注，如 '算力 · 算电协同'
  source_list    TEXT NOT NULL DEFAULT '',
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (company_id, chain_code)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_fr_company_primary_chain
  ON fr_company_chain(company_id) WHERE is_primary = 1;
CREATE INDEX IF NOT EXISTS ix_fr_cc_chain_seg
  ON fr_company_chain(chain_code, is_primary, level1_segment);
CREATE INDEX IF NOT EXISTS ix_fr_cc_chain_l1_l2
  ON fr_company_chain(chain_code, is_primary, level1_segment, level2_segment);

-- ============================================================================
-- 二、导入批次与口径说明层（2 张表）
-- ============================================================================

-- 5. Excel 导入 / 上传批次表（可追溯每次导入或页面上传）
CREATE TABLE IF NOT EXISTS fr_import_batch (
  batch_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id    INTEGER REFERENCES fr_company(company_id) ON DELETE SET NULL,
  template_ver  TEXT NOT NULL DEFAULT 'basic_20261201', -- 模板版本号
  file_name     TEXT NOT NULL,
  file_size     INTEGER NOT NULL DEFAULT 0,
  file_sha256   TEXT NOT NULL DEFAULT '',
  raw_blob      BLOB,                          -- 可选：保存上传的 Excel 原件
  status        TEXT NOT NULL DEFAULT 'success'
                CHECK (status IN ('pending', 'success', 'partial', 'failed')),
  summary_json  TEXT NOT NULL DEFAULT '{}',
  operator      TEXT NOT NULL DEFAULT 'system',
  imported_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_fr_batch_company ON fr_import_batch(company_id, imported_at DESC);

-- 同一法人共享财报。只留存有实际变更的旧报表，不含原 Excel、名册或派生指标。
CREATE TABLE IF NOT EXISTS fr_report_version (
  batch_id      INTEGER PRIMARY KEY REFERENCES fr_import_batch(batch_id) ON DELETE CASCADE,
  subjects_json TEXT NOT NULL,
  previous_data BLOB NOT NULL,
  applied_hash  TEXT NOT NULL,
  restored_at   TEXT
);

-- 6. 各 Sheet 顶部口径与编制说明表（承接模板各 Sheet 第 2 行）
CREATE TABLE IF NOT EXISTS fr_statement_note (
  company_id  INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  sheet_type  TEXT NOT NULL CHECK (sheet_type IN ('bs', 'is', 'cf', 'rev', 'check', 'pa')),
  note_text   TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (company_id, sheet_type)
);

-- ============================================================================
-- 三、基础分析表五页核心数据层（5 张表，与 doc/基础分析表20261201.xlsx 1:1 对应）
-- ============================================================================

-- 7. Sheet 1：基础报表-资产负债表（27 个模板标准列 + 3 个可空扩展列）
CREATE TABLE IF NOT EXISTS fr_balance_sheet (
  company_id    INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  period_code   TEXT NOT NULL,                 -- '2022' | '2023' | '2024' | '2025' | '2026H1'
  fiscal_year   INTEGER NOT NULL,              -- 2022 | 2023 | 2024 | 2025 | 2026
  period_type   TEXT NOT NULL CHECK (period_type IN ('FY', 'H1', 'Q1', 'Q3')),
  scope         TEXT NOT NULL CHECK (scope IN ('consolidated', 'parent')), -- 合并报表 / 本部

  -- 模板 R05–R07：核心规模与杠杆
  total_assets                         REAL,   -- R05 总资产
  net_assets                           REAL,   -- R06 净资产
  debt_ratio                           REAL,   -- R07 资产负债率（小数）

  -- 模板 R08–R14：流动资产
  current_assets_total                 REAL,   -- R08 流动资产合计
  cash                                 REAL,   -- R09 货币资金
  trading_financial_assets             REAL,   -- R10 交易性金融资产
  accounts_receivable                  REAL,   -- R11 应收账款
  prepayments                          REAL,   -- R12 预付账款
  other_receivables                    REAL,   -- R13 其他应收款
  inventory                            REAL,   -- R14 存货

  -- 模板 R15–R20：非流动资产
  noncurrent_assets_total              REAL,   -- R15 非流动资产合计
  long_term_equity_investment          REAL,   -- R16 长期股权投资
  available_for_sale_financial_assets  REAL,   -- R17 可供出售金融资产
  fixed_assets                         REAL,   -- R18 固定资产
  construction_in_progress             REAL,   -- R19 在建工程
  intangible_assets                    REAL,   -- R20 无形资产

  -- 模板 R21(R22重复)–R26：流动负债
  current_liabilities_total            REAL,   -- R21 流动负债合计
  short_term_borrowings                REAL,   -- R23 短期借款
  accounts_payable                     REAL,   -- R24 应付账款
  advances_from_customers              REAL,   -- R25 预收账款
  other_payables                       REAL,   -- R26 其他应付款

  -- 模板 R27–R29：非流动负债
  noncurrent_liabilities_total         REAL,   -- R27 非流动负债合计
  long_term_borrowings                 REAL,   -- R28 长期借款
  long_term_payables                   REAL,   -- R29 长期应付款

  -- 模板 R30–R32：所有者权益主要项目
  paid_in_capital                      REAL,   -- R30 实收资本
  capital_reserve                      REAL,   -- R31 资本公积
  retained_earnings                    REAL,   -- R32 未分配利润

  -- 模板外可选扩展列（支撑归母 ROE 与有息负债比，纯按五页模板导入时置 NULL）
  parent_equity                        REAL,   -- 归属于母公司所有者权益合计
  current_portion_noncurrent_liab      REAL,   -- 一年内到期的非流动负债
  bonds_payable                        REAL,   -- 应付债券

  batch_id      INTEGER REFERENCES fr_import_batch(batch_id) ON DELETE SET NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (company_id, period_code, scope)
);

CREATE INDEX IF NOT EXISTS ix_fr_bs_period_scope ON fr_balance_sheet(period_code, scope, company_id);

-- 8. Sheet 2：基础报表-利润表（27 个模板标准列）
CREATE TABLE IF NOT EXISTS fr_income_statement (
  company_id    INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  period_code   TEXT NOT NULL,
  fiscal_year   INTEGER NOT NULL,
  period_type   TEXT NOT NULL CHECK (period_type IN ('FY', 'H1', 'Q1', 'Q3')),
  scope         TEXT NOT NULL CHECK (scope IN ('consolidated', 'parent')),

  -- 模板 R05–R08：收入、成本与毛利
  revenue                  REAL,               -- R05 营业收入
  cost_of_revenue          REAL,               -- R06 营业成本
  gross_profit             REAL,               -- R07 毛利润
  taxes_and_surcharges     REAL,               -- R08 税金及附加

  -- 模板 R09–R15：期间费用及明细
  period_expenses          REAL,               -- R09 期间费用
  selling_expenses         REAL,               -- R10 销售费用
  admin_expenses           REAL,               -- R11 管理费用
  rd_expenses              REAL,               -- R12 研发费用
  finance_expenses         REAL,               -- R13 财务费用
  interest_expense         REAL,               -- R14 其中：利息费用
  interest_income          REAL,               -- R15 利息收入

  -- 模板 R16–R23：核心经营利润与非核心经营损益
  core_operating_profit    REAL,               -- R16 核心经营利润
  noncore_operating_items  REAL,               -- R17 非核心经营损益合计
  other_income             REAL,               -- R18 其他收益
  investment_income        REAL,               -- R19 投资收益
  fair_value_change_income REAL,               -- R20 公允价值变动收益
  credit_impairment_loss   REAL,               -- R21 信用减值损失
  asset_impairment_loss    REAL,               -- R22 资产减值损失
  asset_disposal_income    REAL,               -- R23 资产处置收益

  -- 模板 R24–R31：营业利润至净利润
  operating_profit         REAL,               -- R24 营业利润
  nonoperating_income      REAL,               -- R25 营业外收入
  nonoperating_expense     REAL,               -- R26 营业外支出
  total_profit             REAL,               -- R27 利润总额
  income_tax_expense       REAL,               -- R28 所得税费用
  net_profit               REAL,               -- R29 净利润（全口径）
  parent_net_profit        REAL,               -- R30 归属于母公司股东的净利润
  minority_profit          REAL,               -- R31 少数股东损益

  batch_id      INTEGER REFERENCES fr_import_batch(batch_id) ON DELETE SET NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (company_id, period_code, scope)
);

CREATE INDEX IF NOT EXISTS ix_fr_is_period_scope ON fr_income_statement(period_code, scope, company_id);

-- 9. Sheet 3：基础报表-现金流量表（33 个模板标准列 + 2 个可空扩展列）
CREATE TABLE IF NOT EXISTS fr_cash_flow (
  company_id    INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  period_code   TEXT NOT NULL,
  fiscal_year   INTEGER NOT NULL,
  period_type   TEXT NOT NULL CHECK (period_type IN ('FY', 'H1', 'Q1', 'Q3')),
  scope         TEXT NOT NULL CHECK (scope IN ('consolidated', 'parent')),

  -- 模板 R05–R14：经营活动现金流（10 列）
  operating_net_cashflow      REAL,            -- R05 经营活动现金净流量
  cash_from_sales             REAL,            -- R06 销售商品、提供劳务收到的现金
  tax_refunds                 REAL,            -- R07 收到的税费返还
  other_operating_cash_in     REAL,            -- R08 收到其他与经营活动有关的现金
  operating_cash_in_total     REAL,            -- R09 经营活动现金流入小计
  cash_for_goods_services     REAL,            -- R10 购买商品、接受劳务支付的现金
  cash_to_employees           REAL,            -- R11 支付给职工以及为职工支付的现金
  cash_for_taxes              REAL,            -- R12 支付的各项税费
  other_operating_cash_out    REAL,            -- R13 支付其他与经营活动有关的现金
  operating_cash_out_total    REAL,            -- R14 经营活动现金流出小计

  -- 模板 R15–R26：投资活动现金流（12 列）
  investing_net_cashflow      REAL,            -- R15 投资活动产生的现金流量净额
  cash_recover_investments    REAL,            -- R16 收回投资收到的现金
  cash_investment_returns     REAL,            -- R17 取得投资收益收到的现金
  cash_dispose_long_assets    REAL,            -- R18 处置固定/无形和其他长期资产收回的现金净额
  cash_dispose_subsidiaries   REAL,            -- R19 处置子公司及其他营业单位收到的现金净额
  other_investing_cash_in     REAL,            -- R20 收到其他与投资活动有关的现金
  investing_cash_in_total     REAL,            -- R21 投资活动现金流入小计
  cash_construct_long_assets  REAL,            -- R22 购建固定/无形和其他长期资产支付的现金
  cash_investments_paid       REAL,            -- R23 投资支付的现金
  cash_acquire_subsidiaries   REAL,            -- R24 取得子公司及其他营业单位支付的现金净额
  other_investing_cash_out    REAL,            -- R25 支付其他与投资活动有关的现金
  investing_cash_out_total    REAL,            -- R26 投资活动现金流出小计

  -- 模板 R27–R37：筹资活动现金流（11 列）
  financing_net_cashflow      REAL,            -- R27 筹资活动产生的现金流量净额
  cash_investments_received   REAL,            -- R28 吸收投资收到的现金
  cash_minority_investments   REAL,            -- R29 其中：子公司吸收少数股东投资收到的现金
  cash_borrowings_received    REAL,            -- R30 取得借款收到的现金
  other_financing_cash_in     REAL,            -- R31 收到其他与筹资活动有关的现金
  financing_cash_in_total     REAL,            -- R32 筹资活动现金流入小计
  cash_debt_repaid            REAL,            -- R33 偿还债务支付的现金
  cash_dividends_interest     REAL,            -- R34 分配股利、利润或偿付利息支付的现金
  cash_minority_dividends     REAL,            -- R35 其中：子公司支付给少数股东的股利、利润
  other_financing_cash_out    REAL,            -- R36 支付其他与筹资活动有关的现金
  financing_cash_out_total    REAL,            -- R37 筹资活动现金流出小计

  -- 模板外可选扩展列（支撑获现率指标，纯按五页模板导入时置 NULL）
  depreciation                REAL,            -- 折旧
  amortization                REAL,            -- 摊销

  batch_id      INTEGER REFERENCES fr_import_batch(batch_id) ON DELETE SET NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (company_id, period_code, scope)
);

CREATE INDEX IF NOT EXISTS ix_fr_cf_period_scope ON fr_cash_flow(period_code, scope, company_id);

-- 10. Sheet 4：营业收入构成（合并口径，动态产品线行）
CREATE TABLE IF NOT EXISTS fr_revenue_composition (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id         INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  period_code        TEXT NOT NULL,            -- '2023' | '2024' | '2025' | '2026H1'
  fiscal_year        INTEGER NOT NULL,
  period_type        TEXT NOT NULL CHECK (period_type IN ('FY', 'H1', 'Q1', 'Q3')),
  dim_type           TEXT NOT NULL DEFAULT 'product'
                     CHECK (dim_type IN ('product', 'region', 'industry')),
  product_name       TEXT NOT NULL,            -- 原表 A 列产品线名（如 '安全与识别芯片'、'租赁收入'）
  product_seq        INTEGER NOT NULL DEFAULT 1 CHECK (product_seq >= 0), -- 同名行从 1 起，0 仅标识旧库未分行记录
  revenue            REAL,                     -- 营业收入（亿元）
  revenue_share      REAL,                     -- 收入占比（小数）
  cost               REAL,                     -- 营业成本（亿元）
  gross_profit       REAL,                     -- 毛利（亿元）
  gross_margin       REAL,                     -- 毛利率（小数）
  gross_profit_share REAL,                     -- 毛利贡献占比（小数）
  display_order      INTEGER NOT NULL DEFAULT 0, -- 保留原表行顺序
  is_unfilled        INTEGER NOT NULL DEFAULT 0 CHECK (is_unfilled IN (0, 1)), -- 模板占位但无数值
  caliber_flag       TEXT NOT NULL DEFAULT ''
                     CHECK (caliber_flag IN ('', 'new_period', 'legacy_only')),
  batch_id           INTEGER REFERENCES fr_import_batch(batch_id) ON DELETE SET NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (company_id, period_code, dim_type, product_name, product_seq)
);

CREATE INDEX IF NOT EXISTS ix_fr_revcomp_company
  ON fr_revenue_composition(company_id, dim_type, display_order, fiscal_year);

-- 11. Sheet 5：基础分析表勾稽关系校验结果表（对应模板 13 条校验规则）
CREATE TABLE IF NOT EXISTS fr_reconciliation_check (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id   INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  period_code  TEXT NOT NULL,
  scope        TEXT NOT NULL CHECK (scope IN ('consolidated', 'parent')),
  check_code   TEXT NOT NULL,                  -- 如 'bs_assets_sum' | 'is_rev_sum' | 'cf_operating_net'
  check_group  TEXT NOT NULL DEFAULT '',       -- 'bs' | 'is' | 'is_vs_rev' | 'cf' | 'rev'
  rule_desc    TEXT NOT NULL DEFAULT '',       -- 模板勾稽等式原文
  lhs_val      REAL,                           -- 等式左边值
  rhs_val      REAL,                           -- 等式右边值
  diff_val     REAL,                           -- 差额 = lhs_val - rhs_val
  status       TEXT NOT NULL
               CHECK (status IN ('pass', 'precision_match', 'diff', 'insufficient')),
  batch_id     INTEGER REFERENCES fr_import_batch(batch_id) ON DELETE SET NULL,
  checked_at   TEXT NOT NULL,
  UNIQUE (company_id, period_code, scope, check_code)
);

CREATE INDEX IF NOT EXISTS ix_fr_recon_company_period_status
  ON fr_reconciliation_check(company_id, period_code, status, id);

-- /api/health 每次按状态汇总勾稽结果；大量行时只走上面的复合索引会全扫，补覆盖索引。
CREATE INDEX IF NOT EXISTS ix_fr_recon_status
  ON fr_reconciliation_check(status);

-- ============================================================================
-- 四、总览 9 项核心财务指标视图 + 受控物化汇总表 + FTS5 全文检索表
-- 口径对齐 doc/整体产业链的展示财务指标.xlsx（已纠偏毛利率公式，剔除净资产<=0的ROE）
-- 真相源铁律：三张基础表为唯一源头，fr_company_period_kpi 与 fr_company_fts 由代码写入时自动刷新。
-- ============================================================================

CREATE VIEW IF NOT EXISTS v_company_period_kpi AS
SELECT
  i.company_id,
  i.period_code,
  i.fiscal_year,
  i.period_type,

  -- 金额底数（亿元，均取合并报表）
  i.revenue                                                                      AS revenue,
  i.cost_of_revenue                                                              AS cost_of_revenue,
  COALESCE(i.gross_profit, i.revenue - i.cost_of_revenue)                        AS gross_profit,
  i.net_profit                                                                   AS net_profit,
  i.parent_net_profit                                                            AS parent_net_profit,
  i.core_operating_profit                                                        AS core_operating_profit,
  b.total_assets                                                                 AS total_assets,
  b.net_assets                                                                   AS net_assets,
  CASE
    WHEN b_prev.net_assets IS NOT NULL AND b.net_assets IS NOT NULL
    THEN (b_prev.net_assets + b.net_assets) / 2.0
    ELSE NULL
  END                                                                            AS avg_net_assets,
  CASE
    WHEN b.total_assets IS NOT NULL AND b.net_assets IS NOT NULL
    THEN b.total_assets - b.net_assets
    ELSE NULL
  END                                                                            AS total_liabilities,
  c.operating_net_cashflow                                                       AS ocf,

  -- 单户核心比率（小数）
  CASE WHEN i.revenue IS NOT NULL AND ABS(i.revenue) > 1e-12
       THEN i.net_profit / i.revenue END                                         AS net_margin,
  CASE WHEN i.revenue IS NOT NULL AND ABS(i.revenue) > 1e-12
       THEN (i.revenue - i.cost_of_revenue) / i.revenue END                      AS gross_margin,
  CASE WHEN b.total_assets IS NOT NULL AND ABS(b.total_assets) > 1e-12
       THEN COALESCE(b.debt_ratio, (b.total_assets - b.net_assets) / b.total_assets)
  END                                                                            AS debt_ratio,
  CASE WHEN b_prev.net_assets IS NOT NULL AND b.net_assets IS NOT NULL
            AND (b_prev.net_assets + b.net_assets) / 2.0 > 0
       THEN i.net_profit / ((b_prev.net_assets + b.net_assets) / 2.0) END        AS roe_total,
  CASE WHEN b_prev.net_assets IS NOT NULL AND b.net_assets IS NOT NULL
            AND (b_prev.net_assets + b.net_assets) / 2.0 > 0
       THEN 1 ELSE 0 END                                                         AS roe_valid,

  -- 归母 ROE（优先取 parent_equity，未填时回落全口径净资产）
  CASE WHEN COALESCE(b_prev.parent_equity, b_prev.net_assets) IS NOT NULL
            AND COALESCE(b.parent_equity, b.net_assets) IS NOT NULL
            AND (COALESCE(b_prev.parent_equity, b_prev.net_assets)
                 + COALESCE(b.parent_equity, b.net_assets)) / 2.0 > 0
       THEN i.parent_net_profit
            / ((COALESCE(b_prev.parent_equity, b_prev.net_assets)
                + COALESCE(b.parent_equity, b.net_assets)) / 2.0) END            AS roe_parent,

  -- 同业对比扩展指标
  CASE WHEN i.revenue IS NOT NULL AND ABS(i.revenue) > 1e-12
       THEN i.rd_expenses / i.revenue END                                        AS rd_rate,
  CASE WHEN b_prev.total_assets IS NOT NULL AND b.total_assets IS NOT NULL
            AND (b_prev.total_assets + b.total_assets) / 2.0 > 0
       THEN i.revenue / ((b_prev.total_assets + b.total_assets) / 2.0) END       AS asset_turnover,
  CASE WHEN i.net_profit IS NOT NULL AND ABS(i.net_profit) > 1e-12
       THEN c.operating_net_cashflow / i.net_profit END                          AS cash_coverage
FROM fr_income_statement i
LEFT JOIN fr_balance_sheet b
  ON b.company_id = i.company_id AND b.period_code = i.period_code AND b.scope = 'consolidated'
LEFT JOIN fr_balance_sheet b_prev
  ON b_prev.company_id = i.company_id
 AND b_prev.period_type = 'FY'
 AND b_prev.fiscal_year = i.fiscal_year - 1
 AND b_prev.scope = 'consolidated'
LEFT JOIN fr_cash_flow c
  ON c.company_id = i.company_id AND c.period_code = i.period_code AND c.scope = 'consolidated'
WHERE i.scope = 'consolidated';

-- 12. 受控物化 KPI 汇总表（支撑服务端真分页、排序索引与毫秒级总览聚合）
CREATE TABLE IF NOT EXISTS fr_company_period_kpi (
  company_id            INTEGER NOT NULL REFERENCES fr_company(company_id) ON DELETE CASCADE,
  period_code           TEXT NOT NULL,
  fiscal_year           INTEGER NOT NULL,
  period_type           TEXT NOT NULL CHECK (period_type IN ('FY', 'H1', 'Q1', 'Q3')),
  revenue               REAL,
  cost_of_revenue       REAL,
  gross_profit          REAL,
  net_profit            REAL,
  parent_net_profit     REAL,
  core_operating_profit REAL,
  total_assets          REAL,
  net_assets            REAL,
  avg_net_assets        REAL,
  total_liabilities     REAL,
  ocf                   REAL,
  net_margin            REAL,
  gross_margin          REAL,
  debt_ratio            REAL,
  roe_total             REAL,
  roe_valid             INTEGER NOT NULL DEFAULT 0 CHECK (roe_valid IN (0, 1)),
  roe_parent            REAL,
  rd_rate               REAL,
  asset_turnover        REAL,
  cash_coverage         REAL,
  recomputed_at         TEXT NOT NULL,
  PRIMARY KEY (company_id, period_code)
);

-- 排序复合索引（单表严格 <= 5 个非主键索引，含 company_id 保证分页全序稳定性）
CREATE INDEX IF NOT EXISTS ix_fr_kpi_period_rev
  ON fr_company_period_kpi(period_code, period_type, revenue DESC, company_id ASC);
CREATE INDEX IF NOT EXISTS ix_fr_kpi_period_np
  ON fr_company_period_kpi(period_code, period_type, net_profit DESC, company_id ASC);
CREATE INDEX IF NOT EXISTS ix_fr_kpi_period_gm
  ON fr_company_period_kpi(period_code, period_type, gross_margin DESC, company_id ASC);
CREATE INDEX IF NOT EXISTS ix_fr_kpi_period_roe
  ON fr_company_period_kpi(period_code, period_type, roe_total DESC, company_id ASC);

-- 13. FTS5 全文检索虚拟表（替代 LIKE '%keyword%' 全表扫描，支持单字/多字中文与代码前缀检索）
CREATE VIRTUAL TABLE IF NOT EXISTS fr_company_fts USING fts5(
  company_id UNINDEXED,
  search_text,
  tokenize = 'unicode61'
);
