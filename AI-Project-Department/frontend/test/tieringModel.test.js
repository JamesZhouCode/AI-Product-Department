import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TIERING_DIMENSIONS,
  TIER_META,
  TIER_THRESHOLDS,
  buildTieringModel,
  detectVeto,
  evaluateCompany,
  formatInclusiveLimit,
  matchHeadCustomer,
  parseFoundedYear,
  parseRegisteredCapital,
  profileFor,
  summarizeTieringEntries,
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

test('分层统计可按筛选后的企业条目重算，且不再输出七维均分', () => {
  const companies = [
    company({ id: 'a' }),
    company({ id: 'b', tier: 'core' }),
    company({ id: 'c', tier: 'tail', companyType: 'ordinary' }),
    company({ id: 'd', tier: 'tail', companyProfile: '已进入破产清算程序。' }),
  ];
  const model = buildTieringModel(companies, '算力产业');
  assert.equal('avgScore' in model, false, '概览不应再带七维均分');
  assert.equal('dimAverages' in model, false, '概览不应再带维度均分明细');

  const all = summarizeTieringEntries(model.entries);
  assert.equal(all.totalCompanies, 4);
  assert.deepEqual(all.tierCounts, model.tierCounts);

  const headOnly = summarizeTieringEntries(
    model.entries.filter((entry) => entry.evaluation.tier === 'head'),
  );
  assert.equal(headOnly.totalCompanies, 1);
  assert.deepEqual(headOnly.tierCounts, { head: 1, waist: 0, tail: 0 });
  assert.equal(headOnly.vetoCount, 0);
  assert.equal(headOnly.positionCounts.leader, 1);

  const vetoOnly = summarizeTieringEntries(
    model.entries.filter((entry) => entry.evaluation.vetoFlag),
  );
  assert.equal(vetoOnly.totalCompanies, 1);
  assert.equal(vetoOnly.vetoCount, 1);
  assert.deepEqual(vetoOnly.tierCounts, { head: 0, waist: 0, tail: 1 });
});

test('表内有七维分数时：总分与逐维直接取表格，不再按行业权重重算', () => {
  const sheet = company({
    name: '思源电气股份有限公司',
    chain: '应用与运营',
    sector: '电网侧应用',
    level2: ['电网侧应用'],
    companyProfile: '成立于1993年，注册资本约7.82亿元。',
    tierScores: {
      position: 13,
      share: 9,
      tech: 13,
      linkValue: 12,
      scale: 13,
      purity: 10,
      customer: 11,
      total: 81,
    },
    scoreSource: '管理员上传 Excel',
  });
  const evaluation = evaluateCompany(sheet, profileFor('储能产业'));
  assert.equal(evaluation.scoreSource, 'table');
  assert.equal(evaluation.score, 81, '总分必须等于 Excel「总分」列');
  assert.deepEqual(
    Object.fromEntries(evaluation.dims.map((dim) => [dim.key, dim.score])),
    { position: 13, tech: 13, share: 9, scale: 13, customer: 11, linkValue: 12, purity: 10 },
    '逐维分数必须与 Excel 同名列一致',
  );
  assert.ok(evaluation.dims.every((dim) => dim.reason.includes('以表格为准')));
  assert.equal(evaluation.tier, 'head', '档位仍取表内「分层」列');
});

test('表格填「—」的维度显示 null，总分列优先于七维求和', () => {
  const blank = company({
    tierScores: {},
    scoreSource: '管理员上传 Excel',
  });
  const blankEval = evaluateCompany(blank, PROFILE);
  assert.equal(blankEval.scoreSource, 'table');
  assert.equal(blankEval.score, null, '表里全为「—」时不能偷偷用模型补分');
  assert.ok(blankEval.dims.every((dim) => dim.score === null));

  const noTotal = company({
    tierScores: {
      position: 10,
      tech: 10,
      share: 10,
      scale: 10,
      customer: 10,
      linkValue: 10,
      purity: 10,
    },
    scoreSource: '管理员上传 Excel',
  });
  assert.equal(evaluateCompany(noTotal, PROFILE).score, 70, '无总分列时按七维之和兜底');

  const withTotal = company({
    tierScores: {
      position: 10,
      tech: 10,
      share: 10,
      scale: 10,
      customer: 10,
      linkValue: 10,
      purity: 10,
      total: 72,
    },
    scoreSource: '管理员上传 Excel',
  });
  assert.equal(evaluateCompany(withTotal, PROFILE).score, 72, '总分列优先');
});

test('没有分数列的历史数据仍回落到模型测算', () => {
  const legacy = company();
  const evaluation = evaluateCompany(legacy, PROFILE);
  assert.equal(evaluation.scoreSource, 'model');
  assert.ok(Number.isFinite(evaluation.score));
});

test('主动授信改为取《普惠授信额度》表：表里有值就照抄，没有则留空', () => {
  const withLimit = evaluateCompany(
    company({ inclusiveLimit: 5100, corporateLimit: 8000 }),
    PROFILE,
  );
  assert.equal(withLimit.inclusiveLimit, 5100, '普惠主动授信直接取表内值（万元）');
  assert.equal(withLimit.corporateLimit, 8000, '对公主动授信直接取表内值（万元）');
  assert.equal(formatInclusiveLimit(withLimit.corporateLimit), '8,000 万元');
  assert.equal(formatInclusiveLimit(withLimit.inclusiveLimit), '5,100 万元');
  assert.equal(formatInclusiveLimit('0-6000'), '0-6,000 万元', '区间额度按万元区间展示');
  assert.equal(formatInclusiveLimit('5000-10000'), '5,000-10,000 万元');

  // 表里没有这家企业：留空（页面显示「—」），不再按分层基准测算。
  const withoutLimit = evaluateCompany(company(), PROFILE);
  assert.equal(withoutLimit.corporateLimit, null);
  assert.equal(withoutLimit.inclusiveLimit, null);
  assert.equal(withoutLimit.suggestedLimit, undefined, '自评估额度已下线，不再产出 suggestedLimit');
  assert.equal(formatInclusiveLimit(withoutLimit.corporateLimit), '—');
  assert.equal(formatInclusiveLimit(withoutLimit.inclusiveLimit), '—');

  // 一票否决的企业同样照抄表内额度，页面不做归零处理。
  const vetoed = evaluateCompany(
    company({
      inclusiveLimit: 800,
      corporateLimit: 1200,
      companyProfile: '该企业成立于2005年，注册资本约20亿元，目前已吊销。',
    }),
    PROFILE,
  );
  assert.equal(vetoed.vetoFlag, true);
  assert.equal(vetoed.inclusiveLimit, 800);
  assert.equal(vetoed.corporateLimit, 1200);
});

test('科技型企业“1+N”综合评级 / 综合评分直接取表内值', () => {
  const rated = evaluateCompany(company({ techRating: 'A', techRatingScore: 98 }), PROFILE);
  assert.equal(rated.techRating, 'A');
  assert.equal(rated.techRatingScore, 98);

  const missing = evaluateCompany(company(), PROFILE);
  assert.equal(missing.techRating, '');
  assert.equal(missing.techRatingScore, null);
});

test('额度展示：万元整数加千分位，缺失显示「—」', () => {
  assert.equal(formatInclusiveLimit(5000), '5,000 万元');
  assert.equal(formatInclusiveLimit('600'), '600 万元');
  assert.equal(formatInclusiveLimit(0), '0 万元');
  assert.equal(formatInclusiveLimit(null), '—');
  assert.equal(formatInclusiveLimit(undefined), '—');
  assert.equal(formatInclusiveLimit('—'), '—');
});
