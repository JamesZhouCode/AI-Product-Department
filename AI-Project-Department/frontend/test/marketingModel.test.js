// 客户营销点亮 · 营销状态模型单测（node --test）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKETING_STATUSES,
  groupEventsByCompany,
  marketingProfileFor,
  marketingStatusFor,
  marketingSummary,
  normalizeMarketingDraft,
} from '../src/features/marketing/marketingModel.js';

const event = (overrides = {}) => ({
  eventId: 'mk-1',
  enterpriseId: 'cp-TEST1',
  eventType: 'phone_call',
  eventTime: '2026-01-10',
  managerName: '王磊',
  branchName: '北京分行',
  marketingContent: '电话沟通',
  marketingResult: '已触达',
  ...overrides,
});

test('空事件列表 → 未营销', () => {
  assert.equal(marketingStatusFor([]), 'none');
  assert.equal(marketingStatusFor(undefined), 'none');
});

test('事件类型映射最低状态', () => {
  assert.equal(marketingStatusFor([event({ eventType: 'phone_call' })]), 'touched');
  assert.equal(marketingStatusFor([event({ eventType: 'visit' })]), 'touched');
  assert.equal(marketingStatusFor([event({ eventType: 'product_intro' })]), 'engaged');
  assert.equal(marketingStatusFor([event({ eventType: 'demand_comm' })]), 'engaged');
  assert.equal(marketingStatusFor([event({ eventType: 'opportunity' })]), 'opportunity');
  assert.equal(marketingStatusFor([event({ eventType: 'cooperation' })]), 'partner');
  assert.equal(marketingStatusFor([event({ eventType: 'credit' })]), 'partner');
});

test('状态只升不降：低阶段事件不覆盖高阶段', () => {
  const events = [
    event({ eventType: 'credit', eventTime: '2026-01-01' }),
    event({ eventType: 'phone_call', eventTime: '2026-06-01' }),
  ];
  assert.equal(marketingStatusFor(events), 'partner');
});

test('未知事件类型不影响状态', () => {
  assert.equal(marketingStatusFor([event({ eventType: 'unknown_type' })]), 'none');
});

test('修正类事件（暂停/流失/重新待跟进）不改变状态层级', () => {
  const events = [
    event({ eventType: 'opportunity', eventTime: '2026-02-01' }),
    event({ eventType: 'lost', eventTime: '2026-03-01' }),
  ];
  assert.equal(marketingStatusFor(events), 'opportunity');
});

test('营销档案：首末次时间 / 机构 / 经理（按频次排序）/ 产品', () => {
  const profile = marketingProfileFor([
    event({ eventTime: '2026-01-10', managerName: '王磊', branchName: '北京分行', marketingProduct: '流动资金贷款' }),
    event({ eventTime: '2026-03-01', managerName: '王磊', branchName: '上海分行', marketingProduct: '项目贷款' }),
    event({ eventTime: '2026-02-01', managerName: '李婷', branchName: '北京分行' }),
  ]);
  assert.equal(profile.firstTime, '2026-01-10');
  assert.equal(profile.lastTime, '2026-03-01');
  assert.deepEqual(profile.managers, ['王磊', '李婷']);
  assert.deepEqual(profile.branches, ['北京分行', '上海分行']);
  assert.ok(profile.products.includes('流动资金贷款'));
  assert.equal(profile.events[0].eventTime, '2026-03-01'); // 时间轴最近在前
});

test('营销档案：最近一次修正标记生效，正向事件覆盖旧标记', () => {
  const paused = marketingProfileFor([
    event({ eventType: 'opportunity', eventTime: '2026-02-01' }),
    event({ eventType: 'pause', eventTime: '2026-03-01' }),
  ]);
  assert.equal(paused.paused, true);
  assert.equal(paused.lost, false);
  const recovered = marketingProfileFor([
    event({ eventType: 'opportunity', eventTime: '2026-02-01' }),
    event({ eventType: 'pause', eventTime: '2026-03-01' }),
    event({ eventType: 'resume', eventTime: '2026-04-01' }),
  ]);
  assert.equal(recovered.paused, false);
  const reEngaged = marketingProfileFor([
    event({ eventType: 'opportunity', eventTime: '2026-02-01' }),
    event({ eventType: 'pause', eventTime: '2026-03-01' }),
    event({ eventType: 'demand_comm', eventTime: '2026-04-01' }),
  ]);
  assert.equal(reEngaged.paused, false);
});

test('事件按 enterpriseId 分组，无 ID 的事件被忽略', () => {
  const grouped = groupEventsByCompany([
    event({ enterpriseId: 'cp-A' }),
    event({ enterpriseId: 'cp-A', eventId: 'mk-2' }),
    event({ enterpriseId: 'cp-B', eventId: 'mk-3' }),
    event({ enterpriseId: '', eventId: 'mk-4' }),
  ]);
  assert.equal(grouped.get('cp-A').length, 2);
  assert.equal(grouped.get('cp-B').length, 1);
  assert.equal(grouped.size, 2);
});

test('统计概览按企业 ID 去重并计算覆盖率', () => {
  const statusById = new Map([
    ['cp-A', 'partner'],
    ['cp-B', 'touched'],
  ]);
  const companies = [
    { id: 'cp-A' },
    { id: 'cp-A' }, // 多环节重复出现，必须去重
    { id: 'cp-B' },
    { id: 'cp-C' },
  ];
  const summary = marketingSummary(companies, statusById);
  assert.equal(summary.total, 3);
  assert.equal(summary.marketed, 2);
  assert.equal(summary.unmarketed, 1);
  assert.ok(Math.abs(summary.coverage - 2 / 3) < 1e-9);
});

test('统计概览：空企业列表覆盖率为 0 而非 NaN', () => {
  const summary = marketingSummary([], new Map());
  assert.equal(summary.total, 0);
  assert.equal(summary.coverage, 0);
});

test('新增事件校验：必填字段缺失时报错，完整字段通过', () => {
  const missing = normalizeMarketingDraft({ eventType: 'visit', eventTime: '2026-06-01' });
  assert.equal(missing.ok, false);
  const pass = normalizeMarketingDraft({
    eventType: 'visit',
    eventTime: '2026-06-01',
    marketingContent: '上门拜访',
    marketingResult: '完成拜访',
  });
  assert.equal(pass.ok, true);
  assert.equal(pass.event.eventType, 'visit');
  assert.ok(pass.event.eventId.startsWith('mk-'));
});

test('营销状态档位：partner 最高、none 最低', () => {
  assert.equal(MARKETING_STATUSES.partner.rank, 4);
  assert.equal(MARKETING_STATUSES.none.rank, 0);
});
