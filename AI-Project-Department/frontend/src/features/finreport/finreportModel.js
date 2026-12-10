// Pure domain logic & formatting helpers for the FinReport (财报分析) workspace.
// Zero DOM / React dependencies so Node unit tests can import directly.

import { industryForCompany, industryGroupFor } from '../../chainPalette.js';
import { buildIndustryAtlasModel } from '../insights/industryModel.js';
import { isListedCompany } from '../map/mapTags.js';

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

export function getIndustryAvgDiffMeta(value, average, isPP = false) {
  if (!isValidNum(value) || !isValidNum(average)) {
    return { diff: null, text: '—', tone: 'empty' };
  }
  const diff = value - average;
  if (isPP) {
    const pp = diff * 100;
    if (Math.abs(pp) < 0.005) {
      return { diff, text: '0.00pp', tone: 'neutral' };
    }
    const sign = pp > 0 ? '+' : '';
    return {
      diff,
      text: `${sign}${pp.toFixed(2)}pp`,
      tone: pp > 0 ? 'pos' : 'neg',
    };
  }
  if (Math.abs(diff) < 0.005) {
    return { diff, text: fmtNum(0, 2), tone: 'neutral' };
  }
  const sign = diff > 0 ? '+' : '';
  return {
    diff,
    text: `${sign}${fmtNum(diff, 2)}`,
    tone: diff > 0 ? 'pos' : 'neg',
  };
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

export function extractStockCodes(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  const seen = new Set();
  const out = [];
  for (const part of text.split(/[;；,，/\s]+/)) {
    const cleaned = part
      .trim()
      .toUpperCase()
      .replace(/\.(SH|SZ|BJ|HK)$/i, '');
    if (!cleaned) continue;
    const match = cleaned.match(/^(\d{5,6})$/);
    if (match && !seen.has(match[1])) {
      seen.add(match[1]);
      out.push(match[1]);
    }
  }
  return out;
}

export function normalizeFinCompanyName(name) {
  return String(name || '')
    .trim()
    .replace(/\(/g, '（')
    .replace(/\)/g, '）')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function normalizeAtlasTierLabel(company, fallback = '上市企业') {
  const tier = String(company?.tier || '')
    .trim()
    .toLowerCase();
  if (tier === 'leader') return '头部企业';
  if (tier === 'core') return '中部企业';
  if (tier === 'tail') return '尾部企业';
  return fallback;
}

function cleanRegionName(company, fallback = '') {
  const raw =
    (typeof company?.region === 'object'
      ? company?.region?.province || company?.region?.city
      : company?.region) ||
    company?.province ||
    fallback ||
    '';
  return String(raw)
    .trim()
    .replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '');
}

function atlasCompanyKey(company) {
  const credit = String(company?.creditCode || '')
    .trim()
    .toUpperCase();
  if (credit) return `cc:${credit}`;
  const codes = extractStockCodes(company?.stockCode || company?.code);
  if (codes.length) return `sc:${codes[0]}`;
  if (company?.id) return `id:${String(company.id).trim()}`;
  return `nm:${normalizeFinCompanyName(company?.name)}`;
}

function pickPreviewNames(listedEntries) {
  return [...listedEntries]
    .sort((a, b) => {
      if (a.hasFinReport !== b.hasFinReport) return a.hasFinReport ? -1 : 1;
      const revA = isValidNum(a.kpi?.rev25) ? a.kpi.rev25 : -1e12;
      const revB = isValidNum(b.kpi?.rev25) ? b.kpi.rev25 : -1e12;
      if (revA !== revB) return revB - revA;
      return a.name.localeCompare(b.name, 'zh-CN');
    })
    .slice(0, 3)
    .map((entry) => entry.name);
}

/**
 * 以产业链主页导入/加载的骨架（一/二/三级环节）和企业清单（筛选上市企业）为权威基准，
 * 将财报数据库中的 KPI 与报表索引作为「附加数据」按股票代码 / 信用代码 / 企业全称挂载上去。
 */
export function buildAtlasAlignedFinReport({
  atlas,
  selectedIndustry = '集成电路',
  finreportCompanies = [],
  chainMeta = null,
}) {
  const hostChain = mapHostIndustryToChain(selectedIndustry) || selectedIndustry;
  const industryGroup = industryGroupFor(selectedIndustry);
  const atlasModel = buildIndustryAtlasModel(atlas || {}, selectedIndustry);

  // 1. 建立财报附加数据索引（跨全库匹配，不局限于财报库旧的主归属链）
  const byStock = new Map();
  const byCredit = new Map();
  const byName = new Map();
  for (const fc of finreportCompanies || []) {
    if (!fc) continue;
    for (const code of extractStockCodes(fc.id)) {
      if (!byStock.has(code)) byStock.set(code, fc);
    }
    for (const code of extractStockCodes(fc.stockCode)) {
      if (!byStock.has(code)) byStock.set(code, fc);
    }
    const credit = String(fc.creditCode || '')
      .trim()
      .toUpperCase();
    if (credit && !byCredit.has(credit)) byCredit.set(credit, fc);
    const fullNorm = normalizeFinCompanyName(fc.full);
    if (fullNorm && !byName.has(fullNorm)) byName.set(fullNorm, fc);
    const shortNorm = normalizeFinCompanyName(fc.name);
    if (shortNorm && !byName.has(shortNorm)) byName.set(shortNorm, fc);
  }

  const matchFinReport = (company) => {
    for (const code of extractStockCodes(company?.stockCode || company?.code)) {
      if (byStock.has(code)) return byStock.get(code);
    }
    const credit = String(company?.creditCode || '')
      .trim()
      .toUpperCase();
    if (credit && byCredit.has(credit)) return byCredit.get(credit);
    const nameNorm = normalizeFinCompanyName(company?.name);
    if (nameNorm && byName.has(nameNorm)) return byName.get(nameNorm);
    return null;
  };

  // 2. 从主页当前产业链企业清单筛选全部「上市企业」并去重
  const industryCompanies = (atlas?.companies || []).filter(
    (company) => industryGroupFor(industryForCompany(company)) === industryGroup,
  );
  const entryByKey = new Map();
  const listedEntries = [];

  for (const company of industryCompanies) {
    if (!isListedCompany(company)) continue;
    const key = atlasCompanyKey(company);
    if (entryByKey.has(key)) continue;

    const frMatch = matchFinReport(company);
    const stockCodes = extractStockCodes(company.stockCode || company.code || frMatch?.id);
    const displayCode = stockCodes[0] || frMatch?.id || '';
    const entry = {
      id: frMatch?.id || displayCode || String(company.creditCode || company.id || key),
      reportId: frMatch?.id || null,
      hasFinReport: Boolean(frMatch),
      stockCode: displayCode,
      stockCodes,
      creditCode: String(company.creditCode || frMatch?.creditCode || '').trim(),
      name: frMatch?.name || company.stockShort || company.name || '',
      full: company.name || frMatch?.full || '',
      chain: hostChain,
      seg: '',
      subSeg: '',
      tertiarySeg: '',
      segPath: '',
      l1List: [],
      l2List: [],
      l3List: [],
      l1Set: new Set(),
      l2Pairs: new Set(),
      l3Pairs: new Set(),
      tier: normalizeAtlasTierLabel(company, frMatch?.tier || '上市企业'),
      region: cleanRegionName(company, frMatch?.region || ''),
      board: frMatch?.board || '',
      cross: Array.isArray(frMatch?.cross) ? frMatch.cross : [],
      kpi: frMatch?.kpi || null,
    };
    entryByKey.set(key, entry);
    listedEntries.push(entry);
  }

  const collectListedForRaw = (rawList) => {
    const seen = new Set();
    const out = [];
    for (const raw of rawList || []) {
      if (!isListedCompany(raw)) continue;
      const key = atlasCompanyKey(raw);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = entryByKey.get(key);
      if (entry) out.push(entry);
    }
    return out;
  };

  // 3. 严格按主页 IndustryAtlasPage / buildIndustryAtlasModel 的一/二/三级骨架顺序构建树
  const segments = atlasModel.secondary.map((group) => {
    const l1Name = group.label;
    const l1Listed = collectListedForRaw(group.companies);
    for (const entry of l1Listed) {
      if (!entry.l1Set.has(l1Name)) {
        entry.l1Set.add(l1Name);
        entry.l1List.push(l1Name);
      }
    }

    const nodes = group.tertiary || [];
    const groupHasTertiary = nodes.some((node) => Boolean(node.tertiaryLabel));
    let l2Children;

    if (groupHasTertiary) {
      const buckets = new Map();
      const loose = [];
      for (const node of nodes) {
        if (!node.secondaryLabel) {
          loose.push(node);
          continue;
        }
        if (!buckets.has(node.secondaryLabel)) buckets.set(node.secondaryLabel, []);
        buckets.get(node.secondaryLabel).push(node);
      }

      l2Children = Array.from(buckets.entries()).map(([l2Name, groupNodes], idx) => {
        const l2PoolKeys = new Set();
        const l2ListedSeen = new Set();
        const l2Listed = [];

        const l3Children = groupNodes.map((node) => {
          const l3Name = node.tertiaryLabel || node.label;
          for (const raw of node.companies || []) {
            l2PoolKeys.add(atlasCompanyKey(raw));
          }
          const l3Listed = collectListedForRaw(node.companies);
          const l2Pair = `${l1Name}||${l2Name}`;
          const l3Pair = `${l1Name}||${l2Name}||${l3Name}`;
          for (const entry of l3Listed) {
            if (!entry.l2Pairs.has(l2Pair)) {
              entry.l2Pairs.add(l2Pair);
              if (!entry.l2List.includes(l2Name)) entry.l2List.push(l2Name);
            }
            if (!entry.l3Pairs.has(l3Pair)) {
              entry.l3Pairs.add(l3Pair);
              if (!entry.l3List.includes(l3Name)) entry.l3List.push(l3Name);
            }
            if (!l2ListedSeen.has(entry.id)) {
              l2ListedSeen.add(entry.id);
              l2Listed.push(entry);
            }
          }
          const l3Covered = l3Listed.filter((e) => e.hasFinReport).length;
          return {
            name: l3Name,
            nodeKey: node.id,
            count: node.companies?.length || 0,
            listedCount: l3Listed.length,
            coveredCount: l3Covered,
            previewNames: pickPreviewNames(l3Listed),
          };
        });

        const l2Covered = l2Listed.filter((e) => e.hasFinReport).length;
        return {
          name: l2Name,
          nodeKey: `${group.id}-l2-${idx}`,
          count: l2PoolKeys.size,
          listedCount: l2Listed.length,
          coveredCount: l2Covered,
          previewNames: pickPreviewNames(l2Listed),
          children: l3Children,
        };
      });

      for (const node of loose) {
        const l2Name = node.label;
        const l2Listed = collectListedForRaw(node.companies);
        const l2Pair = `${l1Name}||${l2Name}`;
        for (const entry of l2Listed) {
          if (!entry.l2Pairs.has(l2Pair)) {
            entry.l2Pairs.add(l2Pair);
            if (!entry.l2List.includes(l2Name)) entry.l2List.push(l2Name);
          }
        }
        l2Children.push({
          name: l2Name,
          nodeKey: node.id,
          count: node.companies?.length || 0,
          listedCount: l2Listed.length,
          coveredCount: l2Listed.filter((e) => e.hasFinReport).length,
          previewNames: pickPreviewNames(l2Listed),
          children: [],
        });
      }
    } else {
      l2Children = nodes.map((node) => {
        const l2Name = node.label;
        const l2Listed = collectListedForRaw(node.companies);
        const l2Pair = `${l1Name}||${l2Name}`;
        for (const entry of l2Listed) {
          if (!entry.l2Pairs.has(l2Pair)) {
            entry.l2Pairs.add(l2Pair);
            if (!entry.l2List.includes(l2Name)) entry.l2List.push(l2Name);
          }
        }
        return {
          name: l2Name,
          nodeKey: node.id,
          count: node.companies?.length || 0,
          listedCount: l2Listed.length,
          coveredCount: l2Listed.filter((e) => e.hasFinReport).length,
          previewNames: pickPreviewNames(l2Listed),
          children: [],
        };
      });
    }

    const l1Covered = l1Listed.filter((e) => e.hasFinReport).length;
    return {
      name: l1Name,
      code: group.code || '',
      color: group.color || '',
      note: group.note || '',
      position: '',
      count: group.count || 0,
      listedCount: l1Listed.length,
      coveredCount: l1Covered,
      previewNames: pickPreviewNames(l1Listed),
      children: l2Children,
      tertiaryCount: l2Children.reduce((sum, item) => sum + (item.children?.length || 0), 0),
    };
  });

  // 4. 补全每家上市企业的展示环节路径
  for (const entry of listedEntries) {
    entry.seg = entry.l1List[0] || '未归类环节';
    entry.subSeg = entry.l2List[0] || '';
    entry.tertiarySeg = entry.l3List[0] || '';
    entry.segPath = [entry.seg, entry.subSeg, entry.tertiarySeg].filter(Boolean).join(' / ');
  }

  const companyById = new Map();
  for (const entry of listedEntries) {
    companyById.set(entry.id, entry);
    if (entry.reportId && !companyById.has(entry.reportId)) {
      companyById.set(entry.reportId, entry);
    }
  }

  const coveredTotal = listedEntries.filter((e) => e.hasFinReport).length;
  const l3Count = segments.reduce((sum, seg) => sum + (seg.tertiaryCount || 0), 0);
  const shortName = chainMeta?.short || String(selectedIndustry || '').replace(/产业$/, '');
  const chainName =
    chainMeta?.name ||
    (String(selectedIndustry || '').endsWith('产业链') ? selectedIndustry : `${shortName}产业链`);

  const rawTagline =
    chainMeta?.tagline || '与产业链主页骨架及上市企业清单同源 · 财报数据作为附加维度自动挂载';
  const tagline = atlasModel.hasTertiary
    ? rawTagline.replace(/一级\s*\/\s*二级环节骨架/g, '一级 / 二级 / 三级环节骨架')
    : rawTagline;

  return {
    chainKey: hostChain,
    chainName,
    shortName,
    en: chainMeta?.en || 'INDUSTRY CHAIN',
    tagline,
    poolTotal: atlasModel.totalCompanies,
    listedTotal: listedEntries.length,
    coveredTotal,
    missingTotal: listedEntries.length - coveredTotal,
    hasTertiary: atlasModel.hasTertiary,
    l1Count: segments.length,
    l2Count: atlasModel.sectorCount,
    l3Count,
    segments,
    companies: listedEntries,
    companyById,
  };
}

export function filterAtlasFinCompanies(
  companies,
  {
    segmentFilter = null,
    subSegmentFilter = null,
    tertiaryFilter = null,
    reportStatus = 'all',
    query = '',
    sort = 'rev25_desc',
  } = {},
) {
  const q = String(query || '')
    .trim()
    .toLowerCase();

  const list = (companies || []).filter((c) => {
    if (segmentFilter && !c.l1Set?.has(segmentFilter)) return false;
    if (
      segmentFilter &&
      subSegmentFilter &&
      !c.l2Pairs?.has(`${segmentFilter}||${subSegmentFilter}`)
    ) {
      return false;
    }
    if (
      segmentFilter &&
      subSegmentFilter &&
      tertiaryFilter &&
      !c.l3Pairs?.has(`${segmentFilter}||${subSegmentFilter}||${tertiaryFilter}`)
    ) {
      return false;
    }
    if (reportStatus === 'covered' && !c.hasFinReport) return false;
    if (reportStatus === 'missing' && c.hasFinReport) return false;
    if (q) {
      const hay = [
        c.name,
        c.full,
        c.id,
        c.stockCode,
        ...(c.stockCodes || []),
        c.creditCode,
        c.seg,
        c.subSeg,
        c.tertiarySeg,
        ...(c.l1List || []),
        ...(c.l2List || []),
        ...(c.l3List || []),
        c.region,
        c.tier,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const numVal = (c, field) => {
    const v = c?.kpi?.[field];
    return isValidNum(v) ? v : null;
  };
  const sortFieldMap = {
    rev25_desc: 'rev25',
    np25_desc: 'np25',
    nm25_desc: 'nm25',
    gm25_desc: 'gm25',
    ta25_desc: 'ta25',
    roe25_desc: 'roe25',
    ocf25_desc: 'ocf25',
  };
  const field = sortFieldMap[sort] || 'rev25';

  list.sort((a, b) => {
    if (Boolean(a.hasFinReport) !== Boolean(b.hasFinReport)) {
      return a.hasFinReport ? -1 : 1;
    }
    const va = numVal(a, field);
    const vb = numVal(b, field);
    if (va !== null && vb !== null && va !== vb) return vb - va;
    if (va !== null && vb === null) return -1;
    if (va === null && vb !== null) return 1;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
  });

  return list;
}
