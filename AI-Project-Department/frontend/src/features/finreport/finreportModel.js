// Pure domain logic & formatting helpers for the FinReport (财报分析) workspace.
// Zero DOM / React dependencies so Node unit tests can import directly.

export const OVERVIEW_SPEC = [
  {
    key: 'rev',
    num: '01',
    label: '营业收入',
    unit: 'yi',
    isPct: false,
    tier: 1,
    formula: '最近一期完整年报（2025合并营业收入）· 行业均值',
  },
  {
    key: 'np',
    num: '02',
    label: '净利润',
    unit: 'yi',
    isPct: false,
    tier: 1,
    formula: '最近一期完整年报（2025合并净利润，全口径）· 行业均值',
  },
  {
    key: 'nm',
    num: '03',
    label: '净利率',
    unit: 'pct',
    isPct: true,
    tier: 1,
    formula: '净利润 ÷ 营业收入（2025年报 · 均值按单户均值，合计按整体法）',
  },
  {
    key: 'gm',
    num: '04',
    label: '毛利率',
    unit: 'pct',
    isPct: true,
    tier: 1,
    formula: '(营业收入 − 营业成本) ÷ 营业收入（已按财务标准纠偏）',
  },
  {
    key: 'ta',
    num: '05',
    label: '总资产',
    unit: 'yi',
    isPct: false,
    tier: 2,
    formula: '最近一期完整年报（2025合并资产总计）· 行业均值',
  },
  {
    key: 'tl',
    num: '06',
    label: '总负债',
    unit: 'yi',
    isPct: false,
    tier: 2,
    formula: '最近一期完整年报（总资产 − 净资产）· 行业均值',
  },
  {
    key: 'dr',
    num: '07',
    label: '资产负债率',
    unit: 'pct',
    isPct: true,
    tier: 2,
    formula: '总负债 ÷ 总资产（2025年报 · 均值按单户均值，合计按整体法）',
  },
  {
    key: 'roe',
    num: '08',
    label: '净资产收益率',
    unit: 'pct',
    isPct: true,
    tier: 2,
    formula: '净利润 ÷ ((期初净资产 + 期末净资产) ÷ 2)，自动剔除净资产 ≤ 0 样本',
  },
  {
    key: 'ocf',
    num: '09',
    label: '经营活动现金净流量',
    unit: 'yi',
    isPct: false,
    tier: 2,
    formula: '最近一期完整年报（2025合并经营活动现金净流量）· 行业均值',
  },
];

export const CHAIN_KEYS = ['集成电路', '储能', '算力'];

export const CHAIN_PILL_CLS = {
  集成电路: 'cl-chain-pill-ic',
  储能: 'cl-chain-pill-es',
  算力: 'cl-chain-pill-ai',
};

export const BS_GROUPS = [
  { key: 'summary', title: '核心规模与杠杆', rows: [0, 1, 2], strongRows: [0, 1, 2] },
  { key: 'curr_asset', title: '流动资产主要项目', rows: [3, 4, 5, 6, 7, 8, 9], strongRows: [3] },
  {
    key: 'noncurr_asset',
    title: '非流动资产主要项目',
    rows: [10, 11, 12, 13, 14, 15],
    strongRows: [10],
  },
  { key: 'curr_liab', title: '流动负债主要项目', rows: [16, 17, 18, 19, 20], strongRows: [16] },
  { key: 'noncurr_liab', title: '非流动负债主要项目', rows: [21, 22, 23], strongRows: [21] },
  { key: 'equity', title: '所有者权益构成', rows: [24, 25, 26], strongRows: [] },
];

export const IS_BACKBONE = new Set([0, 1, 2, 3, 4, 11, 12, 19, 22, 24, 25, 26]);
export const IS_STRONG = new Set([0, 2, 4, 11, 19, 24, 25]);
export const IS_GROUPS_PARENT = {
  4: [5, 6, 7, 8, 9, 10],
  12: [13, 14, 15, 16, 17, 18],
};

export const CF_GROUPS = [
  {
    key: 'operating',
    title: '经营活动产生的现金流量',
    rows: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    heroRows: [0],
    strongRows: [0, 4, 9],
  },
  {
    key: 'investing',
    title: '投资活动产生的现金流量',
    rows: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
    heroRows: [10],
    strongRows: [10, 16, 21],
  },
  {
    key: 'financing',
    title: '筹资活动产生的现金流量',
    rows: [22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32],
    heroRows: [22],
    strongRows: [22, 27, 32],
  },
];

export const CF_BACKBONE = new Set([0, 4, 9, 10, 16, 21, 22, 27, 32]);
export const CF_SUB_INDENT = new Set([24, 30]);

export const SHEET_TABS = [
  { id: 'bs', num: '01', label: '资产负债表', short: '资产负债' },
  { id: 'is', num: '02', label: '利润表', short: '利润表' },
  { id: 'cf', num: '03', label: '现金流量表', short: '现金流' },
  { id: 'rev', num: '04', label: '营业收入构成', short: '营收构成' },
];

export function formatHalfYearLabel(periodCode) {
  const code = String(periodCode || '').trim();
  const m = code.match(/^(\d{4})H1$/i);
  if (m) return `${m[1]}年半年报`;
  return code || '半年报';
}

export function formatHalfYearShort(periodCode) {
  const code = String(periodCode || '').trim();
  const m = code.match(/^20(\d{2})H1$/i);
  if (m) return `${m[1]}H1`;
  return code || 'H1';
}

export const ROSTER_SORT_OPTIONS = [
  { value: 'rev25_desc', label: '按 营业收入' },
  { value: 'np25_desc', label: '按 净利润' },
  { value: 'nm25_desc', label: '按 净利率' },
  { value: 'gm25_desc', label: '按 毛利率' },
  { value: 'ta25_desc', label: '按 总资产' },
  { value: 'roe25_desc', label: '按 净资产收益率' },
  { value: 'ocf25_desc', label: '按 经营现金净流' },
];

export function mapHostIndustryToChain(selectedIndustry) {
  const s = String(selectedIndustry || '').trim();
  if (s.includes('集成电路')) return '集成电路';
  if (s.includes('储能') || s.includes('电力装备')) return '储能';
  if (s.includes('算力')) return '算力';
  return null;
}

export function getChainColorVar(chain) {
  if (chain === '集成电路') return 'var(--cl-chart-1)';
  if (chain === '储能') return 'var(--cl-chart-2)';
  if (chain === '算力') return 'var(--cl-chart-3)';
  return 'var(--cl-primary)';
}

export function isValidNum(v) {
  return (
    v !== null && v !== undefined && typeof v === 'number' && !Number.isNaN(v) && Number.isFinite(v)
  );
}

export function fmtNum(v, d = 2) {
  if (!isValidNum(v)) return '—';
  return Number(v).toLocaleString('zh-CN', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

export function fmtPct(v, d = 2) {
  if (!isValidNum(v)) return '—';
  return `${(v * 100).toFixed(d)}%`;
}

export function fmtValUnit(v, unit) {
  if (!isValidNum(v)) return '—';
  if (unit === 'pct') return fmtPct(v, 2);
  if (unit === 'x') return `${fmtNum(v, 2)}x`;
  return fmtNum(v, 2);
}

export function getDeltaMeta(v, isPP = false) {
  if (!isValidNum(v)) {
    return { text: '—', tone: 'empty' };
  }
  const val = v * 100;
  const sign = val > 0 ? '+' : '';
  const text = isPP ? `${sign}${val.toFixed(2)}pp` : `${sign}${val.toFixed(1)}%`;
  const tone = val > 0.005 ? 'pos' : val < -0.005 ? 'neg' : 'neutral';
  return { text, tone };
}

export function calcMean(arr) {
  const clean = arr.filter(isValidNum);
  return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : null;
}

export function calcMedian(arr) {
  const clean = arr.filter(isValidNum).sort((a, b) => a - b);
  if (!clean.length) return null;
  const m = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[m] : (clean[m - 1] + clean[m]) / 2;
}

export function calcSum(arr) {
  const clean = arr.filter(isValidNum);
  return clean.length ? clean.reduce((a, b) => a + b, 0) : null;
}

// Guard extreme single-entity ratio anomalies (e.g., near-zero revenue or tiny equity base)
// only when computing arithmetic mean across large pools (> 5 companies), while never distorting
// small pools (<= 5) or single-company views.
function cleanRatioList(arr, poolSize) {
  const clean = arr.filter(isValidNum);
  if (poolSize <= 5) return clean;
  // Filter absurd division-by-near-zero outliers (> ±500%) from arithmetic mean
  const bounded = clean.filter((v) => v >= -5 && v <= 5);
  return bounded.length ? bounded : clean;
}

export function computeChainOverviewStats(list, mode = 'avg') {
  const kpis = (list || []).map((c) => c.kpi || {});
  const out = {};

  if (mode === 'sum') {
    // 金额指标取合计，比率指标严格使用整体法（合计数相除）
    const rev25 = calcSum(kpis.map((k) => k.rev25));
    const rev24 = calcSum(kpis.map((k) => k.rev24));
    const np25 = calcSum(kpis.map((k) => k.np25));
    const np24 = calcSum(kpis.map((k) => k.np24));
    const gp25 = calcSum(kpis.map((k) => k.gp25));
    const gp24 = calcSum(kpis.map((k) => k.gp24));
    const ta25 = calcSum(kpis.map((k) => k.ta25));
    const ta24 = calcSum(kpis.map((k) => k.ta24));
    const tl25 = calcSum(kpis.map((k) => k.tl25));
    const tl24 = calcSum(kpis.map((k) => k.tl24));
    const eq25 = calcSum(kpis.map((k) => k.eq25));
    const eq24 = calcSum(kpis.map((k) => k.eq24));
    const eq23 = calcSum(kpis.map((k) => k.eq23));
    const ocf25 = calcSum(kpis.map((k) => k.ocf25));
    const ocf24 = calcSum(kpis.map((k) => k.ocf24));

    const nm25 = rev25 ? np25 / rev25 : null;
    const nm24 = rev24 ? np24 / rev24 : null;
    const gm25 = rev25 ? gp25 / rev25 : null;
    const gm24 = rev24 ? gp24 / rev24 : null;
    const dr25 = ta25 ? tl25 / ta25 : null;
    const dr24 = ta24 ? tl24 / ta24 : null;
    const avgEq25 = isValidNum(eq24) && isValidNum(eq25) ? (eq24 + eq25) / 2 : null;
    const avgEq24 = isValidNum(eq23) && isValidNum(eq24) ? (eq23 + eq24) / 2 : null;
    const roe25 = avgEq25 && avgEq25 > 0 ? np25 / avgEq25 : null;
    const roe24 = avgEq24 && avgEq24 > 0 ? np24 / avgEq24 : null;

    const pairs = {
      rev: [rev25, rev24],
      np: [np25, np24],
      nm: [nm25, nm24],
      gm: [gm25, gm24],
      ta: [ta25, ta24],
      tl: [tl25, tl24],
      dr: [dr25, dr24],
      roe: [roe25, roe24],
      ocf: [ocf25, ocf24],
    };

    OVERVIEW_SPEC.forEach((s) => {
      const [v25, v24] = pairs[s.key];
      const delta =
        isValidNum(v25) && isValidNum(v24) && Math.abs(v24) > 1e-12
          ? s.isPct
            ? v25 - v24
            : (v25 - v24) / Math.abs(v24)
          : null;
      out[s.key] = { v25, v24, delta };
    });
    return out;
  }

  const aggFn = mode === 'med' ? calcMedian : calcMean;
  const fields = [
    ['rev', (k) => k.rev25, (k) => k.rev24, false],
    ['np', (k) => k.np25, (k) => k.np24, false],
    ['nm', (k) => k.nm25, (k) => k.nm24, true],
    ['gm', (k) => k.gm25, (k) => k.gm24, true],
    ['ta', (k) => k.ta25, (k) => k.ta24, false],
    ['tl', (k) => k.tl25, (k) => k.tl24, false],
    ['dr', (k) => k.dr25, (k) => k.dr24, true],
    ['roe', (k) => k.roe25, (k) => k.roe24, true],
    ['ocf', (k) => k.ocf25, (k) => k.ocf24, false],
  ];

  fields.forEach(([key, g25, g24, isPct]) => {
    const raw25 = kpis.map(g25);
    const raw24 = kpis.map(g24);
    const vals25 = isPct && mode === 'avg' ? cleanRatioList(raw25, kpis.length) : raw25;
    const vals24 = isPct && mode === 'avg' ? cleanRatioList(raw24, kpis.length) : raw24;
    const v25 = aggFn(vals25);
    const v24 = aggFn(vals24);
    const delta =
      isValidNum(v25) && isValidNum(v24) && Math.abs(v24) > 1e-12
        ? isPct
          ? v25 - v24
          : (v25 - v24) / Math.abs(v24)
        : null;
    out[key] = { v25, v24, delta };
  });

  return out;
}

export function companySearchText(c) {
  const crossStr = Array.isArray(c.cross) ? c.cross.join(' ') : String(c.cross || '');
  return `${String(c.name || '')} ${String(c.full || '')} ${String(c.id || '')} ${String(c.chain || '')} ${String(c.seg || '')} ${String(c.subSeg || '')} ${String(c.region || '')} ${crossStr}`.toLowerCase();
}

export function filterAndSortCompanies(
  companies,
  { chain, includeCrossChain = false, segmentFilter = null, query = '', sort = 'rev25_desc' },
) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const list = (companies || []).filter((c) => {
    const isPrimary = String(c.chain || '') === chain;
    const crossList = Array.isArray(c.cross) ? c.cross : [];
    const isCross = includeCrossChain && crossList.some((x) => String(x || '').startsWith(chain));
    if (!isPrimary && !isCross) return false;
    if (segmentFilter && String(c.seg || '') !== segmentFilter) return false;
    if (q && !companySearchText(c).includes(q)) return false;
    return true;
  });

  const numVal = (c, field, fallback) => {
    const v = c?.kpi?.[field];
    return isValidNum(v) ? v : fallback;
  };

  const sortFns = {
    rev25_desc: (a, b) => numVal(b, 'rev25', -1e12) - numVal(a, 'rev25', -1e12),
    np25_desc: (a, b) => numVal(b, 'np25', -1e12) - numVal(a, 'np25', -1e12),
    nm25_desc: (a, b) => numVal(b, 'nm25', -1e9) - numVal(a, 'nm25', -1e9),
    gm25_desc: (a, b) => numVal(b, 'gm25', -1e9) - numVal(a, 'gm25', -1e9),
    ta25_desc: (a, b) => numVal(b, 'ta25', -1e12) - numVal(a, 'ta25', -1e12),
    roe25_desc: (a, b) => numVal(b, 'roe25', -1e9) - numVal(a, 'roe25', -1e9),
    ocf25_desc: (a, b) => numVal(b, 'ocf25', -1e12) - numVal(a, 'ocf25', -1e12),
  };

  list.sort(sortFns[sort] || sortFns.rev25_desc);
  return list;
}
