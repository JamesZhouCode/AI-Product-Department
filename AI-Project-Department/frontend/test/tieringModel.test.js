import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TIERING_DIMENSIONS,
  TIER_META,
  TIER_THRESHOLDS,
  buildTieringModel,
  detectVeto,
  evaluateCompany,
  matchHeadCustomer,
  parseFoundedYear,
  parseRegisteredCapital,
  profileFor,
  weightComparisonTable,
} from '../src/features/credit/tieringModel.js';

const PROFILE = profileFor('算力产业');

function company(overrides = {}) {
  return {
    id: overrides.id || 'c1',
    name: '测试科技股份有限公司',
    chain: '算力芯片与核心硬件',
    sector: 'AI芯片与加速卡',
    level2: ['AI芯片与加速卡'],
    region: { province: '广东省' },
    tier: 'leader',
    companyType: 'listed',
    companyProfile: '该企业成立于2005年，注册资本约20亿元。',
    ...overrides,
  };
}

test('七维基准权重合计 100，兜底阈值保留通用口径', () => {
  const total = TIERING_DIMENSIONS.reduce((sum, dim) => sum + dim.weight, 0);
  assert.equal(total, 100);
  assert.equal(TIER_THRESHOLDS.head, 75);
  assert.equal(TIER_THRESHOLDS.waist, 55);
});

test('三个产业的权重各不相同且各自合计 100', () => {
  const rows = weightComparisonTable();
  assert.equal(rows.length, 3);
  const fingerprints = new Set();
  rows.forEach((row) => {
    const total = Object.values(row.weights).reduce((sum, value) => sum + value, 0);
    assert.equal(total, 100, `${row.label} 权重合计应为 100`);
    fingerprints.add(JSON.stringify(row.weights));
  });
  assert.equal(fingerprints.size, 3, '三个产业不能共用一套权重');
  // 行业侧重：储能看规模与份额、算力看客户、集成电路看技术。
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row.weights]));
  assert.ok(byKey.storage.scale > byKey['integrated-circuit'].scale);
  assert.ok(byKey['integrated-circuit'].tech > byKey.storage.tech);
  assert.ok(byKey.compute.customer > byKey.storage.customer);
});

test('注册资本与成立年份从企业画像解析', () => {
  assert.equal(parseRegisteredCapital('注册资本约 47.84 亿元，'), 4784000000);
  assert.equal(parseRegisteredCapital('注册资本 5000 万元'), 50000000);
  assert.equal(parseRegisteredCapital('没有相关描述'), null);
  assert.equal(parseFoundedYear('该企业成立于1997年'), 1997);
  assert.equal(parseFoundedYear('无'), null);
});

test('龙头核心环节上市公司达到头部阈值', () => {
  const evaluation = evaluateCompany(company(), PROFILE);
  assert.equal(evaluation.tier, 'head');
  assert.ok(evaluation.score >= TIER_THRESHOLDS.head);
  assert.equal(evaluation.dims.length, 7);
});

test('骨干落腰部、长尾落尾部', () => {
  const core = evaluateCompany(
    company({ tier: 'core', companyProfile: '成立于2015年，注册资本约2亿元。' }),
    PROFILE,
  );
  assert.equal(core.tier, 'waist');
  const tail = evaluateCompany(
    company({
      tier: 'tail',
      companyType: 'ordinary',
      sector: '光纤光缆',
      level2: ['光纤光缆'],
      chain: '算力设备与网络',
      companyProfile: '成立于2018年，注册资本约500万元。',
    }),
    PROFILE,
  );
  assert.equal(tail.tier, 'tail');
});

test('命中头部客户名单时客户结构取满档并按本行业权重折算', () => {
  const hit = company({ name: '中兴通讯股份有限公司' });
  assert.equal(matchHeadCustomer(hit, PROFILE), '中兴');
  const evaluation = evaluateCompany(hit, PROFILE);
  const customer = evaluation.dims.find((dim) => dim.key === 'customer');
  assert.equal(customer.raw, 13);
  assert.equal(customer.score, PROFILE.weights.customer);
});

test('注销 / 吊销命中一票否决：不参与打分，档位仍归尾部并打禁入标记', () => {
  const vetoed = company({
    tier: 'tail',
    companyType: 'ordinary',
    companyProfile: '目前处于吊销未注销状态，注册资本约1亿元。',
  });
  assert.equal(detectVeto(vetoed).keyword, '吊销');
  const evaluation = evaluateCompany(vetoed, PROFILE);
  assert.equal(evaluation.tier, 'tail');
  assert.equal(evaluation.badgeTier, 'veto');
  assert.equal(evaluation.vetoFlag, true);
  assert.equal(evaluation.score, null);
  assert.equal(TIER_META[evaluation.badgeTier].label, '尾部（禁入）');
  // 「未注销」这种否定表述不应误判。
  assert.equal(detectVeto({ name: '正常企业', companyProfile: '经营正常，未注销。' }), null);
});

test('全量概览：档位与表内分层 1:1，否决单列不占档位', () => {
  const companies = [
    company({ id: 'a' }),
    company({ id: 'b', tier: 'core' }),
    company({ id: 'c', tier: 'tail', companyType: 'ordinary' }),
    company({ id: 'd', tier: 'tail', companyProfile: '已进入破产清算程序。' }),
  ];
  const model = buildTieringModel(companies, '算力产业');
  const { head, waist, tail } = model.tierCounts;
  assert.equal(head + waist + tail, companies.length);
  assert.equal(head, model.positionCounts.leader);
  assert.equal(waist, model.positionCounts.core);
  assert.equal(tail, model.positionCounts.tail);
  assert.equal(tail, 2, '命中否决的企业仍计入尾部，不单独占一档');
  assert.equal(model.vetoCount, 1);
  assert.equal(model.evaluatedCount, 3);
  assert.equal(model.positionCounts.leader, 1);
  assert.equal(model.positionCounts.core, 1);
  assert.equal(model.positionCounts.tail, 2);
});
