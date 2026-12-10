import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BS_GROUPS,
  CF_GROUPS,
  IS_GROUPS_PARENT,
  OVERVIEW_SPEC,
  SHEET_TABS,
  buildAtlasAlignedFinReport,
  computeChainOverviewStats,
  extractStockCodes,
  filterAndSortCompanies,
  filterAtlasFinCompanies,
  fmtNum,
  fmtPct,
  formatHalfYearLabel,
  formatHalfYearShort,
  getDeltaMeta,
  getIndustryAvgDiffMeta,
  mapHostIndustryToChain,
} from '../src/features/finreport/finreportModel.js';
import { NAV_GROUPS, tabDisabledOf } from '../src/features/app/navGroups.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../public/data/finreport');

test('host navGroups unlocks finreport tab without affecting other groups', () => {
  assert.equal(tabDisabledOf('finreport'), false);
  const decision = NAV_GROUPS.find((g) => g.key === 'decision');
  assert.ok(decision, 'decision group exists');
  assert.ok(decision.tabs.some(([id]) => id === 'finreport'));
  assert.equal(tabDisabledOf('eco'), true);
});

test('mapHostIndustryToChain maps host industries cleanly', () => {
  assert.equal(mapHostIndustryToChain('集成电路'), '集成电路');
  assert.equal(mapHostIndustryToChain('储能产业'), '储能');
  assert.equal(mapHostIndustryToChain('电力装备（含储能）'), '储能');
  assert.equal(mapHostIndustryToChain('算力产业'), '算力');
  assert.equal(mapHostIndustryToChain('生物医药'), null);
  assert.equal(mapHostIndustryToChain('人工智能'), null);
});

test('getDeltaMeta strictly distinguishes % vs pp', () => {
  const pct = getDeltaMeta(0.2234, false);
  assert.equal(pct.text, '+22.3%');
  assert.equal(pct.tone, 'pos');

  const pp = getDeltaMeta(-0.0107, true);
  assert.equal(pp.text, '-1.07pp');
  assert.equal(pp.tone, 'neg');

  assert.equal(getDeltaMeta(null, true).tone, 'empty');
  assert.equal(fmtNum(null), '—');
  assert.equal(fmtPct(0.3917, 2), '39.17%');
});

test('getIndustryAvgDiffMeta computes signed amount and pp diffs cleanly', () => {
  const posAmt = getIndustryAvgDiffMeta(120.5, 80.25, false);
  assert.equal(posAmt.text, '+40.25');
  assert.equal(posAmt.tone, 'pos');

  const negAmt = getIndustryAvgDiffMeta(50, 1284.56, false);
  assert.equal(negAmt.text, '-1,234.56');
  assert.equal(negAmt.tone, 'neg');

  const zeroAmt = getIndustryAvgDiffMeta(10.001, 10.003, false);
  assert.equal(zeroAmt.text, '0.00');
  assert.equal(zeroAmt.tone, 'neutral');

  const posPp = getIndustryAvgDiffMeta(0.4512, 0.41, true);
  assert.equal(posPp.text, '+4.12pp');
  assert.equal(posPp.tone, 'pos');

  const negPp = getIndustryAvgDiffMeta(0.3, 0.4255, true);
  assert.equal(negPp.text, '-12.55pp');
  assert.equal(negPp.tone, 'neg');

  const zeroPp = getIndustryAvgDiffMeta(0.4, 0.40001, true);
  assert.equal(zeroPp.text, '0.00pp');
  assert.equal(zeroPp.tone, 'neutral');

  assert.equal(getIndustryAvgDiffMeta(null, 10, false).tone, 'empty');
  assert.equal(getIndustryAvgDiffMeta(10, null, true).tone, 'empty');
});

test('computeChainOverviewStats computes avg, med, and sum (overall ratio method)', () => {
  const sample = [
    {
      id: 'A',
      kpi: {
        rev24: 100,
        rev25: 120,
        gp24: 40,
        gp25: 48,
        np24: 10,
        np25: 18,
        nm24: 0.1,
        nm25: 0.15,
        gm24: 0.4,
        gm25: 0.4,
        ta24: 200,
        ta25: 250,
        eq23: 100,
        eq24: 120,
        eq25: 140,
        tl24: 80,
        tl25: 110,
        dr24: 0.4,
        dr25: 0.44,
        roe24: 10 / 110,
        roe25: 18 / 130,
        ocf24: 12,
        ocf25: 20,
      },
    },
    {
      id: 'B',
      kpi: {
        rev24: 300,
        rev25: 380,
        gp24: 60,
        gp25: 76,
        np24: 15,
        np25: 22,
        nm24: 0.05,
        nm25: 22 / 380,
        gm24: 0.2,
        gm25: 0.2,
        ta24: 400,
        ta25: 550,
        eq23: 200,
        eq24: 200,
        eq25: 220,
        tl24: 200,
        tl25: 330,
        dr24: 0.5,
        dr25: 0.6,
        roe24: 15 / 200,
        roe25: null, // excluded invalid denominator
        ocf24: 28,
        ocf25: 40,
      },
    },
  ];

  assert.equal(OVERVIEW_SPEC.length, 9);

  const avg = computeChainOverviewStats(sample, 'avg');
  assert.equal(avg.rev.v25, 250);
  assert.ok(Math.abs(avg.gm.v25 - 0.3) < 1e-9);
  assert.ok(Math.abs(avg.roe.v25 - 18 / 130) < 1e-9);

  const sum = computeChainOverviewStats(sample, 'sum');
  assert.equal(sum.rev.v25, 500);
  assert.equal(sum.np.v25, 40);
  // Overall gross margin = (48 + 76) / (120 + 380) = 124 / 500 = 0.248 (NOT 0.30 mean!)
  assert.ok(Math.abs(sum.gm.v25 - 124 / 500) < 1e-9);
  // Overall net margin = 40 / 500 = 0.08
  assert.ok(Math.abs(sum.nm.v25 - 0.08) < 1e-9);
  // Overall debt ratio = (110 + 330) / (250 + 550) = 440 / 800 = 0.55
  assert.ok(Math.abs(sum.dr.v25 - 0.55) < 1e-9);
});

test('filterAndSortCompanies respects cross-chain toggle and array-safe search', () => {
  const companies = [
    {
      id: '1',
      name: '甲公司',
      chain: '集成电路',
      seg: '集成电路装备',
      cross: [],
      kpi: { rev25: 100 },
    },
    {
      id: '2',
      name: '乙公司',
      chain: '集成电路',
      seg: '集成电路封测',
      cross: [],
      kpi: { rev25: 250 },
    },
    {
      id: '3',
      name: '海光信息',
      chain: '算力',
      seg: '计算芯片与加速卡',
      cross: ['集成电路 · 集成电路设计'],
      kpi: { rev25: 143 },
    },
  ];

  const primaryOnly = filterAndSortCompanies(companies, {
    chain: '集成电路',
    includeCrossChain: false,
  });
  assert.deepEqual(
    primaryOnly.map((c) => c.id),
    ['2', '1'],
  );

  const withCross = filterAndSortCompanies(companies, {
    chain: '集成电路',
    includeCrossChain: true,
  });
  assert.deepEqual(
    withCross.map((c) => c.id),
    ['2', '3', '1'],
  );
});

test('finreport data layer is strictly SQLite-backed with no legacy static JSON fallback', () => {
  assert.equal(fs.existsSync(DATA_DIR), false, 'legacy public/data/finreport should be removed');
  const hookSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/features/finreport/useFinReportData.js'),
    'utf-8',
  );
  assert.equal(hookSrc.includes('data/finreport/'), false, 'no static JSON fallback paths');
  assert.ok(hookSrc.includes('/api/finreport/chains'), 'queries chains endpoint');
  assert.ok(hookSrc.includes('/api/finreport/companies'), 'queries companies endpoint');
  assert.ok(hookSrc.includes('/api/finreport/search'), 'queries search endpoint');
  assert.ok(
    hookSrc.includes('/api/finreport/index?chain='),
    'supports chain-scoped finreport catalog loading',
  );
});

test('latest four-sheet structure matches 20261201 template tabs and row indices', () => {
  assert.deepEqual(
    SHEET_TABS.map((t) => [t.num, t.id, t.label]),
    [
      ['01', 'bs', '资产负债表'],
      ['02', 'is', '利润表'],
      ['03', 'cf', '现金流量表'],
      ['04', 'rev', '营业收入构成'],
    ],
  );

  // BS: 27 rows (0..26), including 非流动资产合计(10) and 非流动负债合计(21)
  const bsFlat = BS_GROUPS.flatMap((g) => g.rows);
  assert.equal(bsFlat.length, 27);
  assert.deepEqual(
    bsFlat,
    Array.from({ length: 27 }, (_, i) => i),
  );
  assert.ok(BS_GROUPS.some((g) => g.key === 'noncurr_asset' && g.strongRows.includes(10)));
  assert.ok(BS_GROUPS.some((g) => g.key === 'noncurr_liab' && g.strongRows.includes(21)));

  // IS: 税金及附加(3) precedes 期间费用(4); 期间费用 owns children 5..10
  assert.deepEqual(IS_GROUPS_PARENT[4], [5, 6, 7, 8, 9, 10]);
  assert.equal(IS_GROUPS_PARENT[3], undefined);

  // CF: 33 rows (0..32) across 经营/投资/筹资
  const cfFlat = CF_GROUPS.flatMap((g) => g.rows);
  assert.equal(cfFlat.length, 33);
  assert.deepEqual(
    cfFlat,
    Array.from({ length: 33 }, (_, i) => i),
  );

  assert.equal(formatHalfYearLabel('2026H1'), '2026年半年报');
  assert.equal(formatHalfYearShort('2026H1'), '26H1');
});

test('extractStockCodes handles dual A+H codes and exchange suffixes', () => {
  assert.deepEqual(extractStockCodes('688012.SH'), ['688012']);
  assert.deepEqual(extractStockCodes('300757;03757'), ['300757', '03757']);
  assert.deepEqual(extractStockCodes('688981 / 00981.HK'), ['688981', '00981']);
  assert.deepEqual(extractStockCodes(''), []);
});

test('buildAtlasAlignedFinReport aligns 3-tier skeleton, filters listed companies, and attaches finreports as supplementary data', () => {
  const atlas = {
    atlasPalette: [
      {
        id: 'ic-material',
        code: '01',
        label: '集成电路材料',
        aliases: ['集成电路材料'],
        color: '#2563eb',
        sectors: ['封装材料', '制造材料'],
        tertiarySectors: ['封装基板', '衬底/外延材料'],
        sectorParents: {
          封装基板: '封装材料',
          '衬底/外延材料': '制造材料',
        },
      },
      {
        id: 'ic-design',
        code: '02',
        label: '集成电路设计',
        aliases: ['集成电路设计'],
        color: '#0891b2',
        sectors: ['数字电路芯片'],
        tertiarySectors: ['片上系统（SoC）'],
        sectorParents: {
          '片上系统（SoC）': '数字电路芯片',
        },
      },
    ],
    companies: [
      {
        id: 'c-1',
        name: '甲材料股份有限公司',
        creditCode: '91110000000000001A',
        stockCode: '300757;03757',
        industry: '集成电路',
        chain: '集成电路材料',
        sector: '封装基板',
        tags: ['上市企业'],
        tier: 'leader',
        classifications: [{ chain: '集成电路材料', sector: '封装基板' }],
      },
      {
        id: 'c-2',
        name: '乙未入库上市股份有限公司',
        creditCode: '91110000000000002B',
        stockCode: '688999',
        industry: '集成电路',
        chain: '集成电路材料',
        sector: '衬底/外延材料',
        tags: ['上市企业'],
        tier: 'core',
        classifications: [{ chain: '集成电路材料', sector: '衬底/外延材料' }],
      },
      {
        id: 'c-3',
        name: '丙非上市有限责任公司',
        creditCode: '91110000000000003C',
        industry: '集成电路',
        chain: '集成电路材料',
        sector: '封装基板',
        tags: [],
        tier: 'tail',
        classifications: [{ chain: '集成电路材料', sector: '封装基板' }],
      },
      {
        id: 'c-4',
        name: '丁芯片科技股份有限公司',
        creditCode: '91110000000000004D',
        stockCode: '688041',
        industry: '集成电路',
        chain: '集成电路设计',
        sector: '片上系统（SoC）',
        tags: ['上市企业'],
        tier: 'leader',
        classifications: [{ chain: '集成电路设计', sector: '片上系统（SoC）' }],
      },
    ],
  };

  // Note: 688041 has primary chain='算力' in finreport DB, but still attaches to IC listed roster!
  const finreportCompanies = [
    {
      id: '300757',
      creditCode: '91110000000000001A',
      name: '甲材料',
      full: '甲材料股份有限公司',
      chain: '集成电路',
      kpi: { rev25: 120, np25: 15, gm25: 0.35 },
    },
    {
      id: '688041',
      creditCode: '91110000000000004D',
      name: '丁芯片',
      full: '丁芯片科技股份有限公司',
      chain: '算力',
      kpi: { rev25: 260, np25: 40, gm25: 0.6 },
    },
  ];

  const aligned = buildAtlasAlignedFinReport({
    atlas,
    selectedIndustry: '集成电路',
    finreportCompanies,
  });

  // Pool has 4 companies (incl. non-listed), listed roster has 3, matched finreports = 2, missing = 1
  assert.equal(aligned.poolTotal, 4);
  assert.equal(aligned.listedTotal, 3);
  assert.equal(aligned.coveredTotal, 2);
  assert.equal(aligned.missingTotal, 1);
  assert.equal(aligned.hasTertiary, true);
  assert.equal(aligned.l1Count, 2);
  assert.equal(aligned.l2Count, 3);
  assert.equal(aligned.l3Count, 3);

  const l1Mat = aligned.segments[0];
  assert.equal(l1Mat.name, '集成电路材料');
  assert.equal(l1Mat.count, 3); // incl. non-listed
  assert.equal(l1Mat.listedCount, 2);
  assert.equal(l1Mat.coveredCount, 1);
  assert.equal(l1Mat.children.length, 2);
  assert.equal(l1Mat.children[0].name, '封装材料');
  assert.equal(l1Mat.children[0].children[0].name, '封装基板');
  assert.equal(l1Mat.children[0].children[0].listedCount, 1);
  assert.equal(l1Mat.children[0].children[0].coveredCount, 1);

  // Sorting places finreport-covered companies ahead of missing ones
  const allSorted = filterAtlasFinCompanies(aligned.companies, { sort: 'rev25_desc' });
  assert.deepEqual(
    allSorted.map((c) => [c.id, c.hasFinReport]),
    [
      ['688041', true],
      ['300757', true],
      ['688999', false],
    ],
  );

  // Filter down to exact L1 -> L2 -> L3
  const l3Only = filterAtlasFinCompanies(aligned.companies, {
    segmentFilter: '集成电路材料',
    subSegmentFilter: '制造材料',
    tertiaryFilter: '衬底/外延材料',
  });
  assert.deepEqual(
    l3Only.map((c) => c.id),
    ['688999'],
  );
  assert.equal(l3Only[0].hasFinReport, false);

  // Filter by reportStatus='missing'
  const missingOnly = filterAtlasFinCompanies(aligned.companies, { reportStatus: 'missing' });
  assert.deepEqual(
    missingOnly.map((c) => c.id),
    ['688999'],
  );
});
