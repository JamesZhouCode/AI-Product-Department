import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

import {
  BS_GROUPS,
  CF_GROUPS,
  IS_GROUPS_PARENT,
  OVERVIEW_SPEC,
  SHEET_TABS,
  buildAtlasAlignedFinReport,
  buildPaginationItems,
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
  parseTargetPage,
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

test('港股代码保留前导零，只有明确的 HK 后缀才补足短码', () => {
  assert.deepEqual(extractStockCodes('0666.hk / 00666 / 300757.SZ'), ['00666', '300757']);
  assert.deepEqual(extractStockCodes('666 00666.SH 000001.HK id:666'), []);
});

test('完整港股代码只匹配证券代码，避免命中信用代码或六位代码中的相同数字', () => {
  const rows = [
    { id: '00666', stockCode: '00666' },
    { id: '300409', stockCode: '300409', creditCode: '914400000666000001' },
    { id: '006661', stockCode: '006661' },
  ];
  for (const query of ['00666', '0666.HK']) {
    assert.deepEqual(
      filterAtlasFinCompanies(rows, { query }).map((r) => r.id),
      ['00666'],
    );
  }
});

test('一户财报只统计一次，营收为零保留，空值剔除', () => {
  const rows = [
    { companyId: 5, reportId: '00666', kpi: { rev25: 30 } },
    { companyId: 5, reportId: 'id:5', kpi: { rev25: 30 } },
    { companyId: 6, reportId: '000001', kpi: { rev25: 0 } },
    { companyId: 7, reportId: '600000', kpi: { rev25: null } },
  ];
  const avg = computeChainOverviewStats(rows, 'avg');
  assert.equal(avg.rev.v25, 15);
  assert.equal(avg.rev.validSampleCount, 2);
  assert.equal(computeChainOverviewStats(rows, 'med').rev.v25, 15);
  assert.equal(computeChainOverviewStats(rows, 'sum').rev.v25, 30);
});

test('比率均值与三表一致，按有值户数决定是否剔除极端值', () => {
  const rows = [6, 0.5, null, null, null, null].map((dr25) => ({ kpi: { dr25 } }));
  const small = computeChainOverviewStats(rows).dr;
  assert.equal(small.v25, 3.25);
  assert.equal(small.validSampleCount, 2);
  const large = computeChainOverviewStats([...rows, ...Array(4).fill(rows[1])]).dr;
  assert.equal(large.v25, 0.5);
  assert.equal(large.excludedCount, 1);
});

test('核实的北交所换码保留财报主键，按名录新码也可查询同一户', () => {
  const company = {
    name: '北京凯德石英股份有限公司',
    creditCode: 'A',
    stockCode: '920179',
    tags: ['上市企业'],
    industry: '算力产业',
    chain: '算力设备与网络',
  };
  const aligned = buildAtlasAlignedFinReport({
    atlas: { companies: [company] },
    selectedIndustry: '算力产业',
    finreportCompanies: [
      { id: '835179', stockCodeAliases: ['920179'], full: company.name, creditCode: 'A' },
    ],
  });
  assert.equal(aligned.companies[0].identityConflict, false);
  for (const query of ['920179', '835179']) {
    const rows = filterAtlasFinCompanies(aligned.companies, { query });
    assert.equal(rows[0].reportId, '835179');
  }
});

test('名单错码时按信用代码和全称核对，重复代码不能占用其他企业财报', () => {
  const company = (name, creditCode, stockCode) => ({
    name,
    creditCode,
    stockCode,
    tags: ['上市企业'],
    industry: '算力产业',
    chain: '算力设备与网络',
  });
  const atlas = {
    companies: [
      company('威腾电气集团股份有限公司', 'A', '688226'),
      company('深圳市英威腾电气股份有限公司', 'B', '688226'),
      company('其他企业', 'C', '688226'),
      company('港股企业', 'D', '0666.HK'),
    ],
  };
  const aligned = buildAtlasAlignedFinReport({
    atlas,
    selectedIndustry: '算力产业',
    finreportCompanies: [
      { id: '688226', companyId: 1, full: atlas.companies[0].name, creditCode: 'A' },
      { id: '002334', companyId: 2, full: atlas.companies[1].name, creditCode: 'B' },
      { id: '00666', companyId: 3, full: atlas.companies[3].name, creditCode: 'D' },
    ],
  });
  const [first, second, other, hk] = aligned.companies;
  assert.equal(first.reportId, '688226');
  assert.equal(second.reportId, '002334');
  assert.equal(second.stockCode, '002334');
  assert.equal(second.identityConflict, true);
  assert.equal(other.hasFinReport, false);
  assert.equal(hk.companyId, 3);
  assert.equal(aligned.coveredTotal, 3);
  assert.equal(aligned.companyById.get('688226'), first);
  assert.equal(new Set(aligned.companies.map((c) => c.id)).size, 4);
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

test('buildPaginationItems builds compact fixed-width page list with ellipses', () => {
  assert.deepEqual(buildPaginationItems(1, 1), [1]);
  assert.deepEqual(buildPaginationItems(3, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(buildPaginationItems(1, 13), [1, 2, 3, 4, 5, 'ellipsis-right', 13]);
  assert.deepEqual(buildPaginationItems(4, 13), [1, 2, 3, 4, 5, 'ellipsis-right', 13]);
  assert.deepEqual(buildPaginationItems(7, 13), [
    1,
    'ellipsis-left',
    6,
    7,
    8,
    'ellipsis-right',
    13,
  ]);
  assert.deepEqual(buildPaginationItems(10, 13), [1, 'ellipsis-left', 9, 10, 11, 12, 13]);
  assert.deepEqual(buildPaginationItems(13, 13), [1, 'ellipsis-left', 9, 10, 11, 12, 13]);
});

test('parseTargetPage validates and clamps jump page numbers safely', () => {
  assert.equal(parseTargetPage('8', 13), 8);
  assert.equal(parseTargetPage(' 1 ', 13), 1);
  assert.equal(parseTargetPage('0', 13), 1);
  assert.equal(parseTargetPage('99', 13), 13);
  assert.equal(parseTargetPage('', 13), null);
  assert.equal(parseTargetPage('abc', 13), null);
  assert.equal(parseTargetPage('-2', 13), null);
});

test('营业收入构成按真实明细展示，勾稽异常可见', async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    esbuild: { jsx: 'automatic' },
  });
  t.after(() => vite.close());
  const { SheetRev } = await vite.ssrLoadModule('/src/features/finreport/FinReportTables.jsx');
  const row = (productSeq, revenue, share) => ({
    l: '其他',
    productSeq,
    r: [null, null, null, revenue, null],
    rs: [null, null, null, share, null],
  });
  const render = (company) =>
    renderToStaticMarkup(createElement(SheetRev, { company }))
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ');
  await t.test('低于千分之一的项目也计入图表总额', () => {
    const text = render({
      revProd: [row(1, 481.07, 0.9993), { ...row(1, 0.33, 0.0007), l: '甲' }],
    });
    assert.match(text, /481\.4 亿元/);
    assert.doesNotMatch(text, /勾稽异常/);
  });
  await t.test('两行同名产品可区分，半年报只匹配对应的一行', () => {
    const text = render({
      revProd: [row(1, 76.61, 0.9957), row(2, 0.33, 0.0043)],
      halfYear: {
        periodCode: '2026H1',
        revProd: [{ productName: '其他', productSeq: 2, revenue: 3, revenueShare: 1 }],
      },
    });
    assert.match(text, /3\.0 亿元/);
    assert.match(text, /其他（1）/);
    assert.match(text, /其他（2）/);
  });
  await t.test('少计金额及所属期明确标记，不能作为正常合计', () => {
    const text = render({
      revProd: [row(1, 404.79, 0.8409)],
      reconciliation: { productDiffs: [{ period: '2025', code: 'is_rev_sum', diff: 76.610121 }] },
    });
    assert.match(text, /勾稽异常/);
    assert.match(text, /2025年.*营业收入.*76\.61 亿元/);
    assert.match(text, /合计.*待核/);
  });
});
