import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOOT_STAGE_WEIGHTS,
  bootStageLabel,
  bootTargetOf,
} from '../src/features/app/bootProgress.js';

// 首屏进度的阶段合成：进入产业链时进度条必须「到 100% 才算数据加载完毕」，
// 这里锁住三件事：权重合计 100、只能单调前进（换产业重新走除外）、文案与百分比同向。

test('阶段权重合计 100：任何一项缺都不能报完成', () => {
  const total = Object.values(BOOT_STAGE_WEIGHTS).reduce((sum, value) => sum + value, 0);
  assert.equal(total, 100, '权重合计必须正好 100，否则进度条永远到不了 100%');
});

test('全未就绪为 0，全部就绪才是 100', () => {
  assert.equal(bootTargetOf({}), 0);
  assert.equal(
    bootTargetOf({ catalog: true, data: true, details: true, geo: true, painted: true }),
    100,
  );
  // 少任何一项都不能报 100：这正是「进度条 100% = 数据真的加载完」的保证。
  assert.equal(bootTargetOf({ catalog: true, data: true, details: true, geo: true }), 80);
  assert.equal(bootTargetOf({ catalog: true, data: true, details: true, painted: true }), 92);
});

test('详情权重只在数据包就绪后计入，避免进度先涨后跌', () => {
  const withoutData = bootTargetOf({ catalog: true, details: true, geo: true });
  assert.equal(withoutData, BOOT_STAGE_WEIGHTS.catalog + BOOT_STAGE_WEIGHTS.geo);
  // 数据包一到位，详情权重才能计入
  assert.equal(
    bootTargetOf({ catalog: true, data: true, details: true, geo: true }),
    BOOT_STAGE_WEIGHTS.catalog +
      BOOT_STAGE_WEIGHTS.data +
      BOOT_STAGE_WEIGHTS.details +
      BOOT_STAGE_WEIGHTS.geo,
  );
});

test('按目录 → 数据 → 详情 → 区划 → 绘制的顺序推进时，目标值单调不减', () => {
  const sequence = [
    {},
    { catalog: true },
    { catalog: true, data: true },
    { catalog: true, data: true, details: true },
    { catalog: true, data: true, details: true, geo: true },
    { catalog: true, data: true, details: true, geo: true, painted: true },
  ];
  const targets = sequence.map(bootTargetOf);
  for (let i = 1; i < targets.length; i += 1) {
    assert.ok(
      targets[i] >= targets[i - 1],
      `第 ${i} 阶段 ${targets[i]} 不应小于上一阶段 ${targets[i - 1]}`,
    );
  }
  assert.equal(targets[targets.length - 1], 100);
});

test('阶段文案跟着目标值走，不会在低百分比说「渲染首屏」', () => {
  assert.equal(bootStageLabel(0), '');
  assert.equal(bootStageLabel(1), '正在读取产业链目录');
  assert.equal(bootStageLabel(BOOT_STAGE_WEIGHTS.catalog), '正在加载企业数据');
  assert.equal(
    bootStageLabel(BOOT_STAGE_WEIGHTS.catalog + BOOT_STAGE_WEIGHTS.data),
    '正在载入企业详情',
  );
  assert.equal(bootStageLabel(80), '正在渲染首屏');
  assert.equal(bootStageLabel(100), '正在完成加载');

  // 同一目标值只能对应一个文案；随着目标值上升，文案不得倒退
  const order = [
    '正在读取产业链目录',
    '正在加载企业数据',
    '正在载入企业详情',
    '正在加载行政区划',
    '正在渲染首屏',
    '正在完成加载',
  ];
  let lastIndex = 0;
  for (let value = 1; value <= 100; value += 1) {
    const label = bootStageLabel(value);
    const index = order.indexOf(label);
    assert.ok(index >= lastIndex, `${value}% 的文案「${label}」倒退了`);
    lastIndex = index;
  }
});
