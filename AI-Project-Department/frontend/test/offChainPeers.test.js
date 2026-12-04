// 链外供销商的地图口径单测：
//   1) 同一对端的多条关系合并成一个点位（count 计数、按条数倒序）；
//   2) 没有坐标的对端按「固定像素半径」环绕选中企业排布（内圈坐满自动换外圈）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { offChainRingOffsets, summarizeOffChainPeers } from '../src/features/map/mapFeatures.js';
import { OFF_CHAIN_RING } from '../src/features/map/mapCoordinates.js';

const REL = (id, from, to, relationType = '客户') => ({
  id,
  from,
  to,
  relationType,
  peer: from === '甲公司' ? to : from,
});

test('summarizeOffChainPeers：同一对端合并、计数并按条数倒序', () => {
  const peers = summarizeOffChainPeers(
    [
      REL('r1', '甲公司', '丙公司'),
      REL('r2', '丙公司', '甲公司', '供应商'),
      REL('r3', '甲公司', '丁公司'),
      REL('r4', '甲公司', '丙公司'),
      REL('r5', '甲公司', '戊公司'),
    ],
    '甲公司',
  );
  assert.deepEqual(
    peers.map((peer) => [peer.name, peer.count]),
    [
      ['丙公司', 3],
      ['丁公司', 1],
      ['戊公司', 1],
    ],
  );
  assert.equal(peers[0].relations.length, 3, '合并后的关系明细要留着画线');
});

test('summarizeOffChainPeers：缺 peer 字段时按选中企业反推对端', () => {
  const peers = summarizeOffChainPeers(
    [
      { id: 'x1', from: '甲公司', to: '己公司', relationType: '客户' },
      { id: 'x2', from: '庚公司', to: '甲公司', relationType: '供应商' },
    ],
    '甲公司',
  );
  assert.deepEqual(
    [...new Set(peers.map((peer) => peer.name))].sort(),
    ['庚公司', '己公司'].sort(),
  );
});

test('summarizeOffChainPeers：空输入返回空数组', () => {
  assert.deepEqual(summarizeOffChainPeers(null, '甲公司'), []);
  assert.deepEqual(summarizeOffChainPeers([], '甲公司'), []);
});

test('offChainRingOffsets：数量对齐、首圈半径固定、坐满换外圈', () => {
  const offsets = offChainRingOffsets(60);
  assert.equal(offsets.length, 60);
  const radii = [...new Set(offsets.map((item) => item.radius))];
  // 内圈 = baseRadius，之后每圈 +step；60 家应在 3 圈内排完。
  assert.deepEqual(radii, [
    OFF_CHAIN_RING.baseRadius,
    OFF_CHAIN_RING.baseRadius + OFF_CHAIN_RING.step,
    OFF_CHAIN_RING.baseRadius + OFF_CHAIN_RING.step * 2,
  ]);
  for (const item of offsets) {
    const distance = Math.hypot(item.dx, item.dy);
    assert.ok(Math.abs(distance - item.radius) < 1e-6, '偏移距离应等于所在圈半径');
  }
});

test('offChainRingOffsets：同输入结果稳定，0 / 负数无点位', () => {
  assert.deepEqual(offChainRingOffsets(5), offChainRingOffsets(5));
  assert.deepEqual(offChainRingOffsets(0), []);
  assert.deepEqual(offChainRingOffsets(-3), []);
});
