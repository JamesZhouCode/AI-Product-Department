// 地图拓客「统计概览」口径：企业总数 / 分层分布 / 重大营销线索（重大项目 + 招投标）/
// 资本市场（IPO + 并购重组 + 再融资）/ 营销阶段。
// 这里锁住几个容易走形的地方：按 id 去重、分层只认 leader|core|tail、阶段多旗独立计数、
// 线索两来源按企业取并集（同一家企业命中多项只算一条），营销契机不计入线索总数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapStatsSummary } from '../src/features/map/mapStats.js';

test('统计概览：总数按 id 去重，头部/腰部/尾部按分层列计数', () => {
  const companies = [
    { id: 'a', tier: 'leader' },
    { id: 'b', tier: 'core' },
    { id: 'c', tier: 'tail' },
    { id: 'c', tier: 'tail' }, // 同一企业因多份上传表重复出现
    { id: 'd', tier: '' },
  ];
  const stats = mapStatsSummary(companies, new Map());
  assert.equal(stats.total, 4, '重复 id 只算一次');
  assert.equal(stats.head, 1);
  assert.equal(stats.waist, 1);
  assert.equal(stats.tail, 1);
  assert.equal(stats.bid, 0, '没有招投标数据时为 0');
});

test('统计概览：营销阶段按 statusList 独立计数，一家企业可同时命中多档', () => {
  const companies = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const statuses = new Map([
    ['a', ['marketing', 'account', 'deposit']],
    ['b', ['account', 'loan']],
    ['c', ['none']],
  ]);
  const stats = mapStatsSummary(companies, statuses);
  assert.equal(stats.account, 2, 'a 与 b 都已开户');
  assert.equal(stats.deposit, 1);
  assert.equal(stats.loan, 1);
  assert.equal(stats.total, 3);
});

test('统计概览：招投标按企业是否带 biddingEvents 计数', () => {
  const companies = [
    { id: 'a', biddingEvents: [{ id: 'x' }] },
    { id: 'b', biddingEvents: [] },
    { id: 'c' },
  ];
  const stats = mapStatsSummary(companies, new Map());
  assert.equal(stats.bid, 1);
});

test('统计概览：空数据返回全 0，不抛错', () => {
  const stats = mapStatsSummary(undefined, new Map());
  assert.deepEqual(stats, {
    total: 0,
    head: 0,
    waist: 0,
    tail: 0,
    leads: 0,
    project: 0,
    opportunity: 0,
    bid: 0,
    bond: 0,
    ipo: 0,
    merger: 0,
    refinance: 0,
    capital: 0,
    account: 0,
    deposit: 0,
    loan: 0,
  });
});

test('统计概览：重大营销线索 = 重大项目 ∪ 招投标 ∪ 发行债券 ∪ 三类资本事件，按企业去重', () => {
  const companies = [
    { id: 'a', projectEvents: [{ type: '国家级' }] },
    { id: 'b', capitalEvents: [{ type: '首发' }] }, // IPO
    { id: 'c', capitalEvents: [{ type: '定向增发' }], projectEvents: [{ type: '省级' }] }, // 再融资 + 项目
    { id: 'd', biddingEvents: [{ id: 'x' }] },
    { id: 'e' },
    { id: 'e', projectEvents: [{ type: '省级' }] }, // 重复 id 只算一次
    { id: 'f', bondEvents: [{ id: 'b1' }] }, // 发行债券
    { id: 'g', bondEvents: [{ id: 'b2' }, { id: 'b3' }], biddingEvents: [{ id: 'y' }] }, // 债券 + 招投标
  ];
  const stats = mapStatsSummary(companies, new Map());
  assert.equal(stats.project, 2, 'a、c 有重大项目');
  assert.equal(stats.opportunity, 2, 'b、c 有资本事件');
  assert.equal(stats.bid, 2, 'd、g 有招投标');
  assert.equal(stats.bond, 2, 'f、g 有债券发行记录（按企业计，不按债券只数）');
  assert.equal(
    stats.leads,
    6,
    'a/b/c/d/f/g 各算一条线索；e 无事件；c、g 命中多项仍只算一条',
  );
  assert.equal(stats.total, 7);
});

test('统计概览：资本市场 = IPO + 并购重组 + 再融资 三项家数之和', () => {
  const companies = [
    { id: 'a', capitalEvents: [{ type: '首发' }] }, // IPO
    { id: 'b', capitalEvents: [{ type: '重大资产重组' }] }, // 并购重组
    { id: 'c', capitalEvents: [{ type: '定向增发' }] }, // 再融资
    { id: 'd', capitalEvents: [{ type: 'IPO' }, { type: '再融资' }] }, // 同时两类
    { id: 'e' },
  ];
  const stats = mapStatsSummary(companies, new Map());
  assert.equal(stats.ipo, 2, 'a、d 命中 IPO');
  assert.equal(stats.merger, 1);
  assert.equal(stats.refinance, 2, 'c、d 命中再融资');
  assert.equal(stats.capital, 5, '三项直接相加；d 两类都各计一次');
  assert.equal(stats.opportunity, 4, '命中任一资本事件的企业数（按企业去重）');
  assert.equal(stats.leads, 4, '三类资本事件都计入重大营销线索，按企业去重（a/b/c/d）');
});
