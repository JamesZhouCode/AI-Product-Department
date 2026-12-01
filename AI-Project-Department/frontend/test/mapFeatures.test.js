// 地图要素工具单测：同坐标企业错开偏移（node --test）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { pointKey, staggeredCoordinates } from '../src/features/map/mapCoordinates.js';

const SH = [121.48, 31.23]; // 上海人民广场附近

test('pointKey：坐标归一化到 6 位小数', () => {
  assert.equal(pointKey({ lng: 121.48, lat: 31.23 }), '121.480000,31.230000');
  assert.equal(pointKey(null), '');
});

test('同坐标错开：index=0 保持原坐标（第一个企业留在原地）', () => {
  assert.deepEqual(staggeredCoordinates(SH, 0), [121.48, 31.23]);
});

test('同坐标错开：偏移确定性且不超出小半径', () => {
  const a = staggeredCoordinates(SH, 1, 0);
  const b = staggeredCoordinates(SH, 1, 0);
  assert.deepEqual(a, b); // 同参数结果一致，渲染不抖动
  const dx = Math.abs(a[0] - SH[0]);
  const dy = Math.abs(a[1] - SH[1]);
  // 偏移约 300m 量级（≈0.003°），绝不超过 0.005° 上限
  assert.ok(dx <= 0.005, `dx=${dx}`);
  assert.ok(dy <= 0.006, `dy=${dy}`);
  assert.ok(dx > 0.001 || dy > 0.001, '错开距离不可忽略');
});

test('同坐标错开：同组相邻企业的偏移方向不同（不会仍然重合）', () => {
  const [a, b, c] = [1, 2, 3].map((i) => staggeredCoordinates(SH, i, 0));
  assert.notDeepEqual(a, b);
  assert.notDeepEqual(b, c);
  assert.notDeepEqual(a, c);
});

test('同坐标错开：同坐标企业很多时半径有上限，不偏离原坐标太远', () => {
  const far = staggeredCoordinates(SH, 20, 0);
  const dist = Math.hypot(far[0] - SH[0], far[1] - SH[1]);
  assert.ok(dist <= 0.0051, `dist=${dist}`);
});
