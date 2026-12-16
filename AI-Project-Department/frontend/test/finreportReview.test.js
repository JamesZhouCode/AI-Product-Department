import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canConfirmReview,
  importStatus,
  chainNames,
  reviewRows,
  reviewCsv,
  formatValue,
  filterReview,
} from '../src/features/admin/finreportReview.js';

test('旧任务即使返回 done，仍须警示解析失败，待审和全量成功各自显示真实状态', () => {
  assert.deepEqual(importStatus({ status: 'done', failed: 1 }, 100), {
    state: 'error',
    label: '部分写入，请核查',
  });
  assert.equal(importStatus({ status: 'review' }, 100).label, '待复核，未写入');
  assert.equal(importStatus({ status: 'done', failed: 0 }, 100).label, '替换完成');
});

const review = {
  companies: [
    {
      name: '甲股份',
      code: '000063',
      chains: ['compute', 'storage'],
      changes: [
        {
          sheet: '利润表',
          period: '2025',
          scope: '合并',
          field: '营业收入',
          unit: '亿元',
          old: 119.55,
          new: 82.17,
          action: 'changed',
        },
        {
          sheet: '利润表',
          period: '2024',
          scope: '本部',
          field: '营业成本',
          unit: '亿元',
          old: 4,
          new: null,
          action: 'protected',
        },
        {
          sheet: '资产负债表',
          period: '2025',
          scope: '合并',
          field: '资产负债率',
          unit: '比率',
          old: 0.4,
          new: 0.400000000001,
          action: 'precision',
        },
      ],
    },
  ],
};
test('共享报表复核按企业、产业链、科目或期间搜索并单列尾差', () => {
  const rows = reviewRows(review);
  assert.equal(chainNames(rows[0].chains), '算力、储能');
  for (const text of ['甲股份', '000063', '算力', '储能'])
    assert.equal(filterReview(rows, text, 'main').length, 2);
  assert.equal(filterReview(rows, '营业收入', 'changed').length, 1);
  assert.equal(filterReview(rows, '2024', 'protected').length, 1);
  assert.equal(filterReview(rows, '资产负债率', 'precision').length, 1);
  assert.equal(filterReview(rows, '营业收入', 'removed').length, 0);
});
test('金额与比率区分零和空值，导出保留全部差异和确认后真实取值', () => {
  assert.equal(formatValue(0, '亿元'), '0');
  assert.equal(formatValue(null, '亿元'), '空');
  assert.equal(formatValue(0.25, '比率'), '25%');
  const rows = reviewRows(review);
  const csv = reviewCsv(rows);
  assert.ok(csv.startsWith('\ufeff'));
  assert.equal(csv.split('\r\n').length, 4);
  assert.match(csv, /"4","","空值保护","4"/);
  assert.match(csv, /"0.4","0.400000000001","尾差保留","0.4"/);
  assert.match(
    reviewCsv([{ ...rows[0], field: '=sum(1,2)', new: -2 }]),
    /"'=sum\(1,2\)","亿元","119.55","-2","变值","-2"/,
  );
});

test('没有金额变化时仍导出被移除企业，区分共享报表保留与历史报表删除', () => {
  const removals = [
    { name: '甲股份', code: '000063', remainingChains: ['compute'], willDelete: false },
    { name: '乙股份', code: '688008', remainingChains: [], willDelete: true },
  ];
  const csv = reviewCsv([], removals, 'ic');
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /甲股份.*000063.*集成电路.*保留.*算力/);
  assert.match(lines[2], /乙股份.*688008.*集成电路.*删除.*历史财报/);
  assert.equal(reviewCsv(reviewRows(review), removals, 'ic').split('\r\n').length, 6);
});

test('移除企业必须独立确认，财报变更或移除产品的同意不能代替它', () => {
  const removal = { companies: [], counts: { removed: 0 }, companyRemovals: [{ id: 1 }] };
  const consent = { fields: true, products: true, companies: false };
  assert.equal(canConfirmReview(removal, consent), false);
  assert.equal(canConfirmReview(removal, { companies: true }), true);
  const mixed = { ...removal, ...review, counts: { removed: 1 } };
  assert.equal(canConfirmReview(mixed, consent), false);
  assert.equal(canConfirmReview(mixed, { fields: true, products: false, companies: true }), false);
  assert.equal(canConfirmReview(mixed, { fields: false, products: true, companies: true }), false);
  assert.equal(canConfirmReview(mixed, { ...consent, companies: true }), true);
  assert.equal(canConfirmReview({ ...review, counts: { removed: 0 } }, consent), true);
  assert.equal(
    canConfirmReview({ ...mixed, companyRemovals: [], unlinked: ['甲'] }, consent),
    false,
  );
});
