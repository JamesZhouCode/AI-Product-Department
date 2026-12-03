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
  computeChainOverviewStats,
  filterAndSortCompanies,
  fmtNum,
  fmtPct,
  formatHalfYearLabel,
  formatHalfYearShort,
  getDeltaMeta,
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
