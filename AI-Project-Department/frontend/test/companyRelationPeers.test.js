// 客户信息卡「供销关系」的对端口径单测：
//   1) 同一对端的多条关系合并成一行；
//   2) 客户 / 供应商分成两组，各自内部链上企业在前、链外企业接在后；
//   3) 同名对端同时出现在两份清单里时以「链上」为准；
//   4) 非供销类关系（股东 / 投资）不进列表。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRelationPeers,
  buildSupplyRelationGroups,
  RELATION_PEER_LIMIT,
  relationRoleLabel,
} from '../src/features/company/companyRelationPeers.js';

const CHAIN = (id, from, to, relationType = '客户', extra = {}) => ({
  id,
  from,
  to,
  relationType,
  source: '客户表',
  ...extra,
});

const OFF = (id, from, to, relationType = '客户') => ({
  id,
  from,
  to,
  relationType,
  peer: from === '本企业' ? to : from,
  source: '供应商表',
});

test('buildRelationPeers：链上在前、链外在后，同一对端合并成一行', () => {
  const { peers, onChainCount, offChainCount, totalRelations } = buildRelationPeers({
    entityName: '本企业',
    relations: [
      CHAIN('c1', '本企业', '链上客户A'),
      CHAIN('c2', '本企业', '链上客户A'),
      CHAIN('c3', '链上供应商B', '本企业', '供应商'),
    ],
    offChainRelations: [
      OFF('o1', '本企业', '链外客户C'),
      OFF('o2', '本企业', '链外客户C'),
      OFF('o3', '链外供应商D', '本企业', '供应商'),
    ],
  });

  assert.deepEqual(
    peers.map((peer) => [peer.peer, peer.onChain, peer.relations.length]),
    [
      ['链上客户A', true, 2],
      ['链上供应商B', true, 1],
      ['链外客户C', false, 2],
      ['链外供应商D', false, 1],
    ],
  );
  assert.equal(onChainCount, 2);
  assert.equal(offChainCount, 2);
  assert.equal(totalRelations, 6);
});

test('buildSupplyRelationGroups：客户 / 供应商分两组，各自链上在前链外在后', () => {
  const { groups, summary } = buildSupplyRelationGroups({
    entityName: '本企业',
    relations: [CHAIN('c1', '本企业', '链上客户A')],
    offChainRelations: [
      OFF('o1', '本企业', '链外客户C'),
      OFF('o2', '链外供应商X', '本企业', '供应商'),
      OFF('o3', '链外供应商Y', '本企业', '供应商'),
    ],
  });

  const [customer, supplier] = groups;
  assert.equal(customer.key, 'customer');
  assert.equal(customer.title, '客户');
  assert.deepEqual(
    customer.peers.map((peer) => [peer.peer, peer.onChain]),
    [
      ['链上客户A', true],
      ['链外客户C', false],
    ],
  );
  assert.equal(customer.totalRelations, 2);

  assert.equal(supplier.key, 'supplier');
  assert.deepEqual(
    supplier.peers.map((peer) => [peer.peer, peer.onChain]),
    [
      ['链外供应商X', false],
      ['链外供应商Y', false],
    ],
  );
  assert.equal(supplier.totalRelations, 2);

  // 区块标题按去重后的对端统计：1 客户 + 1 链上 + 2 供应商 = 4 家、4 条
  assert.deepEqual(summary, {
    peerCount: 4,
    onChainCount: 1,
    offChainCount: 3,
    totalRelations: 4,
  });
});

test('buildSupplyRelationGroups：既买又卖的企业两组各出现一次，各带各方向的关系', () => {
  const { groups, summary } = buildSupplyRelationGroups({
    entityName: '本企业',
    relations: [CHAIN('c1', '本企业', '双向企业'), CHAIN('c2', '双向企业', '本企业', '供应商')],
    offChainRelations: [],
  });
  assert.deepEqual(
    groups.map((group) => [group.key, group.peers.length, group.totalRelations]),
    [
      ['customer', 1, 1],
      ['supplier', 1, 1],
    ],
  );
  // 去重后只有 1 家对端，标题不能报成 2 家
  assert.equal(summary.peerCount, 1);
  assert.equal(summary.totalRelations, 2);
});

test('buildRelationPeers：同名对端两份清单都有时按链上处理、不重复出行', () => {
  const { peers } = buildRelationPeers({
    entityName: '本企业',
    relations: [CHAIN('c1', '本企业', '同名企业')],
    offChainRelations: [OFF('o1', '本企业', '同名企业')],
  });
  assert.equal(peers.length, 1);
  assert.equal(peers[0].onChain, true);
  assert.equal(peers[0].relations.length, 2);
});

test('buildRelationPeers：股东 / 投资类关系不进供销列表', () => {
  const { peers } = buildRelationPeers({
    entityName: '本企业',
    relations: [CHAIN('c1', '本企业', '投资对象', '投资'), CHAIN('c2', '股东甲', '本企业', '股东')],
    offChainRelations: [],
  });
  assert.equal(peers.length, 0);
  assert.equal(RELATION_PEER_LIMIT, 10);
});

test('buildRelationPeers：来源去重、缺字段的关系直接忽略', () => {
  const { peers } = buildRelationPeers({
    entityName: '本企业',
    relations: [],
    offChainRelations: [
      OFF('o1', '本企业', '链外客户C'),
      OFF('o2', '本企业', '链外客户C'),
      { id: 'bad', from: '', to: '', relationType: '客户' },
    ],
  });
  assert.equal(peers.length, 1);
  assert.deepEqual(peers[0].sources, ['供应商表']);
  assert.equal(relationRoleLabel('customer'), '客户');
  assert.equal(relationRoleLabel('supplier'), '供应商');
  assert.equal(relationRoleLabel('unknown'), '');
});
