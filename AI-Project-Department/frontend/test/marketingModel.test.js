// 客户营销点亮 · 营销状态模型单测（node --test）。
// 五档营销漏斗：已营销(marketing) → 已开户(account) → 已存款(deposit) → 已贷款(loan) → 中收(fee)。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKETING_STATUSES,
  MARKETING_STATUS_ORDER,
  achievedStatusesFor,
  buildMarketingState,
  flagStatusesFor,
  groupEventsByCompany,
  marketingProfileFor,
  marketingProfileFromState,
  marketingStatusFor,
  marketingSummary,
  normalizeMarketingDraft,
  statusListMapFromEvents,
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
  assert.equal(marketingStatusFor([event({ eventType: 'phone_call' })]), 'marketing');
  assert.equal(marketingStatusFor([event({ eventType: 'visit' })]), 'marketing');
  assert.equal(marketingStatusFor([event({ eventType: 'product_intro' })]), 'marketing');
  assert.equal(marketingStatusFor([event({ eventType: 'demand_comm' })]), 'marketing');
  assert.equal(marketingStatusFor([event({ eventType: 'account_open' })]), 'account');
  assert.equal(marketingStatusFor([event({ eventType: 'deposit' })]), 'deposit');
  assert.equal(marketingStatusFor([event({ eventType: 'loan' })]), 'loan');
});

test('状态只升不降：低阶段事件不覆盖高阶段', () => {
  const events = [
    event({ eventType: 'loan', eventTime: '2026-01-01' }),
    event({ eventType: 'phone_call', eventTime: '2026-06-01' }),
  ];
  assert.equal(marketingStatusFor(events), 'loan');
});

test('未知事件类型不影响状态', () => {
  assert.equal(marketingStatusFor([event({ eventType: 'unknown_type' })]), 'none');
});

test('修正类事件（暂停/流失/重新待跟进）不改变状态层级', () => {
  const events = [
    event({ eventType: 'deposit', eventTime: '2026-02-01' }),
    event({ eventType: 'lost', eventTime: '2026-03-01' }),
  ];
  assert.equal(marketingStatusFor(events), 'deposit');
});

test('营销档案：首末次时间 / 机构 / 经理（按频次排序）/ 产品', () => {
  const profile = marketingProfileFor([
    event({
      eventTime: '2026-01-10',
      managerName: '王磊',
      branchName: '北京分行',
      marketingProduct: '流动资金贷款',
    }),
    event({
      eventTime: '2026-03-01',
      managerName: '王磊',
      branchName: '上海分行',
      marketingProduct: '项目贷款',
    }),
    event({ eventTime: '2026-02-01', managerName: '李婷', branchName: '北京分行' }),
  ]);
  assert.equal(profile.firstTime, '2026-01-10');
  assert.equal(profile.lastTime, '2026-03-01');
  assert.deepEqual(profile.managers, ['王磊', '李婷']);
  assert.deepEqual(profile.branches, ['北京分行', '上海分行']);
  assert.ok(profile.products.includes('流动资金贷款'));
  assert.equal(profile.events[0].eventTime, '2026-03-01'); // 时间轴最近在前
  assert.equal(profile.status, 'marketing');
});

test('营销档案：最近一次修正标记生效，正向事件覆盖旧标记', () => {
  const paused = marketingProfileFor([
    event({ eventType: 'account_open', eventTime: '2026-02-01' }),
    event({ eventType: 'pause', eventTime: '2026-03-01' }),
  ]);
  assert.equal(paused.paused, true);
  assert.equal(paused.lost, false);
  const recovered = marketingProfileFor([
    event({ eventType: 'account_open', eventTime: '2026-02-01' }),
    event({ eventType: 'pause', eventTime: '2026-03-01' }),
    event({ eventType: 'resume', eventTime: '2026-04-01' }),
  ]);
  assert.equal(recovered.paused, false);
  const reEngaged = marketingProfileFor([
    event({ eventType: 'account_open', eventTime: '2026-02-01' }),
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
    ['cp-A', 'loan'],
    ['cp-B', 'marketing'],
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

test('营销状态档位：loan 最高、none 最低，四档漏斗齐全', () => {
  assert.equal(MARKETING_STATUSES.loan.rank, 4);
  assert.equal(MARKETING_STATUSES.deposit.rank, 3);
  assert.equal(MARKETING_STATUSES.account.rank, 2);
  assert.equal(MARKETING_STATUSES.marketing.rank, 1);
  assert.equal(MARKETING_STATUSES.none.rank, 0);
});

test('多旗状态：一个企业达成多个阶段时返回全部已达成状态（按层级从高到低）', () => {
  assert.deepEqual(achievedStatusesFor([]), []);
  assert.deepEqual(achievedStatusesFor(undefined), []);
  assert.deepEqual(achievedStatusesFor([event({ eventType: 'account_open' })]), ['account']);
  // 已开户 + 已存款 → 两面旗
  assert.deepEqual(
    achievedStatusesFor([
      event({ eventType: 'account_open', eventTime: '2026-01-01' }),
      event({ eventType: 'deposit', eventTime: '2026-02-01' }),
    ]),
    ['deposit', 'account'],
  );
  // 全漏斗：营销中 + 开户 + 存款 + 贷款 → 四面旗
  assert.deepEqual(
    achievedStatusesFor([
      event({ eventType: 'visit', eventTime: '2026-01-01' }),
      event({ eventType: 'account_open', eventTime: '2026-01-15' }),
      event({ eventType: 'deposit', eventTime: '2026-02-01' }),
      event({ eventType: 'loan', eventTime: '2026-03-01' }),
    ]),
    ['loan', 'deposit', 'account', 'marketing'],
  );
  // 同状态多事件去重
  assert.deepEqual(
    achievedStatusesFor([
      event({ eventType: 'phone_call', eventTime: '2026-01-01' }),
      event({ eventType: 'visit', eventTime: '2026-01-20' }),
    ]),
    ['marketing'],
  );
});

test('多旗状态表：statusListMapFromEvents 按企业 ID 分组且跳过未营销企业', () => {
  const grouped = groupEventsByCompany([
    event({ enterpriseId: 'cp-A', eventType: 'account_open' }),
    event({ enterpriseId: 'cp-A', eventId: 'mk-2', eventType: 'deposit' }),
    event({ enterpriseId: 'cp-B', eventId: 'mk-3', eventType: 'lost' }),
    event({ enterpriseId: 'cp-C', eventId: 'mk-4', eventType: 'loan' }),
  ]);
  const lists = statusListMapFromEvents(grouped);
  assert.deepEqual(lists.get('cp-A'), ['deposit', 'account']);
  assert.equal(lists.has('cp-B'), false); // 只有修正类事件 → 不插旗
  assert.deepEqual(lists.get('cp-C'), ['loan']);
});

test('营销状态档位含「中收」与「重点产品结算」，顺序为 已营销 → 已开户 → 已存款 → 已贷款 → 中收 → 重点产品结算', () => {
  assert.deepEqual(MARKETING_STATUS_ORDER, [
    'none',
    'marketing',
    'account',
    'deposit',
    'loan',
    'fee',
    'settlement',
  ]);
  assert.equal(MARKETING_STATUSES.fee.label, '中收');
  assert.equal(MARKETING_STATUSES.marketing.label, '已营销');
  assert.equal(MARKETING_STATUSES.settlement.label, '重点产品结算');
  assert.equal(MARKETING_STATUSES.settlement.rank, 6);
});

test('重点产品结算：营销表有此列时单独成一档，且为最高档', () => {
  const withSettlement = buildMarketingState({
    marketed: true,
    account: true,
    fee: true,
    settlement: true,
    settlementLevel: 'B',
  });
  assert.equal(withSettlement.status, 'settlement');
  assert.deepEqual(withSettlement.statuses, ['settlement', 'fee', 'account', 'marketing']);
  assert.equal(withSettlement.settlementLevel, 'B');
  // 缺列（undefined / false）时不影响原有最高档
  const withoutColumn = buildMarketingState({ marketed: true, fee: true });
  assert.equal(withoutColumn.status, 'fee');
  assert.deepEqual(withoutColumn.statuses, ['fee', 'marketing']);
  assert.equal(withoutColumn.settlement, false);
  assert.equal(marketingProfileFromState(withSettlement).levels.settlement, 'B');
});

test('企业营销信息表记录 → buildMarketingState：多阶段并存，中收最高档', () => {
  const state = buildMarketingState({
    marketed: true,
    account: true,
    deposit: true,
    depositLevel: 'C',
    loan: false,
    fee: true,
    feeLevel: 'D',
  });
  assert.equal(state.status, 'fee');
  assert.deepEqual(state.statuses, ['fee', 'deposit', 'account', 'marketing']);
  assert.equal(state.depositLevel, 'C');
  assert.equal(state.feeLevel, 'D');
  assert.equal(state.loan, false);
  assert.equal(state.source, '企业营销信息表');
});

test('营销日志：随 buildMarketingState / marketingProfileFromState 透传，缺列时为空串', () => {
  const state = buildMarketingState({
    marketed: true,
    account: true,
    log: '  2022年7月首次拜访，10月开户  ',
  });
  assert.equal(state.log, '2022年7月首次拜访，10月开户');
  assert.equal(marketingProfileFromState(state).log, '2022年7月首次拜访，10月开户');
  // 旧存档 / 没有该列：空串而不是 undefined，详情卡按「暂无日志」展示
  const withoutLog = buildMarketingState({ marketed: true });
  assert.equal(withoutLog.log, '');
  assert.equal(marketingProfileFromState(withoutLog).log, '');
  assert.equal(marketingProfileFor([]).log, '');
});

test('营销表里全部为否 → 未营销；marketingProfileFromState 带 levels 供详情卡展示', () => {
  const none = buildMarketingState({ marketed: false, account: false, deposit: false });
  assert.equal(none.status, 'none');
  assert.deepEqual(none.statuses, []);

  const profile = marketingProfileFromState(
    buildMarketingState({ marketed: true, account: true, loan: true, loanLevel: 'B' }),
  );
  assert.equal(profile.status, 'loan');
  assert.equal(profile.fromTable, true);
  assert.equal(profile.levels.loan, 'B');
  assert.deepEqual(profile.events, []);
});

test('地图插旗跳过「营销中」：从「已开户」起才出旗，且保持层级顺序', () => {
  assert.deepEqual(flagStatusesFor(['deposit', 'account', 'marketing']), ['deposit', 'account']);
  assert.deepEqual(flagStatusesFor(['marketing']), []);
  assert.deepEqual(flagStatusesFor([]), []);
  assert.deepEqual(flagStatusesFor(undefined), []);
});
