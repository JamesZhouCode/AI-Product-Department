// 地图要素工具单测：同坐标企业错开偏移（node --test）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { pointKey, staggeredCoordinates } from '../src/features/map/mapCoordinates.js';
import {
  companyToFeature,
  relationFeature,
  relationRoleFor,
} from '../src/features/map/mapFeatures.js';
import { RELATION_LINE_FALLBACK, relationLineColor } from '../src/shared/relationTypes.js';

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

test('企业要素：hasOpportunity 供地图小灯泡图层的 filter 使用', () => {
  const point = { lng: 121.48, lat: 31.23 };
  const withIpo = companyToFeature(
    { id: 'c1', name: '有契机公司', capitalEvents: [{ type: 'IPO' }] },
    point,
  );
  const plain = companyToFeature({ id: 'c2', name: '普通公司' }, point);
  assert.equal(withIpo.properties.hasOpportunity, true);
  assert.equal(plain.properties.hasOpportunity, false);
});

test('关系线配色：供应 / 供应商=蓝，经销 / 客户=橙，与图例同一份色值', () => {
  assert.equal(relationLineColor('供应'), '#1769e0');
  assert.equal(relationLineColor('供应商'), '#1769e0');
  assert.equal(relationLineColor('经销'), '#ed861d');
  assert.equal(relationLineColor('客户'), '#ed861d');
  // 股东 / 其他关系不上图：走中性灰，不会继承供销两色。
  assert.equal(relationLineColor('股东'), RELATION_LINE_FALLBACK);
  assert.equal(relationLineColor('对外投资'), RELATION_LINE_FALLBACK);
});

test('关系要素自带 lineColor：上传表的「供应商 / 客户」也能正确上色', () => {
  const from = { name: 'A', location: { lng: 121.4, lat: 31.2 } };
  const to = { name: 'B', location: { lng: 121.6, lat: 31.4 } };
  const supply = relationFeature(from, to, {
    id: 'r1',
    from: 'A',
    to: 'B',
    relationType: '供应商',
  });
  const sale = relationFeature(from, to, { id: 'r2', from: 'A', to: 'B', relationType: '客户' });
  assert.equal(supply.properties.lineColor, '#1769e0');
  assert.equal(sale.properties.lineColor, '#ed861d');
  // 两端缺坐标时不产要素，地图上不画断头线。
  assert.equal(relationFeature(from, { name: 'C' }, { id: 'r3' }), null);
});

test('选中企业视角：供应商指向企业（蓝）、企业指向经销商（橙），箭头按坐标顺序绘制', () => {
  const company = { name: '河南许继集团', location: { lng: 113.72, lat: 34.83 } };
  const upstream = { name: '江苏协鑫集成', location: { lng: 118.82, lat: 32.27 } };
  const downstream = { name: '安徽某经销商', location: { lng: 117.28, lat: 31.86 } };

  // 供应商表：上游 → 企业，箭头终点必须落在选中企业上（蓝色）。
  const supply = relationFeature(
    upstream,
    company,
    { id: 'r1', from: '江苏协鑫集成', to: '河南许继集团', relationType: '供应商' },
    '河南许继集团',
  );
  assert.equal(supply.properties.lineColor, '#1769e0');
  assert.equal(supply.properties.direction, 'in');
  assert.deepEqual(supply.geometry.coordinates[0], [118.82, 32.27]);
  assert.deepEqual(supply.geometry.coordinates[1], [113.72, 34.83]);

  // 同一条边在上游企业的「客户表」里也有一条（类型=客户）：按选中企业的角色仍是供应，不重复变色。
  const duplicated = relationFeature(
    upstream,
    company,
    { id: 'r2', from: '江苏协鑫集成', to: '河南许继集团', relationType: '客户' },
    '河南许继集团',
  );
  assert.equal(duplicated.properties.lineColor, '#1769e0');
  assert.equal(duplicated.properties.direction, 'in');

  // 企业 → 下游客户：起点是选中企业，箭头指向经销商（橙色）。
  const sale = relationFeature(
    company,
    downstream,
    { id: 'r3', from: '河南许继集团', to: '安徽某经销商', relationType: '客户' },
    '河南许继集团',
  );
  assert.equal(sale.properties.lineColor, '#ed861d');
  assert.equal(sale.properties.direction, 'out');
  assert.deepEqual(sale.geometry.coordinates[0], [113.72, 34.83]);
  assert.deepEqual(sale.geometry.coordinates[1], [117.28, 31.86]);

  // 旧口径「供应」把企业放在 from、供应商放在 to，箭头同样要指回选中企业。
  const legacy = relationFeature(
    company,
    upstream,
    { id: 'r4', from: '河南许继集团', to: '江苏协鑫集成', relationType: '供应' },
    '河南许继集团',
  );
  assert.equal(legacy.properties.lineColor, '#1769e0');
  assert.equal(legacy.properties.direction, 'in');
  assert.deepEqual(legacy.geometry.coordinates[1], [113.72, 34.83]);
});

test('relationRoleFor：按供应方判定对端是客户还是供应商（同一条边可两边各计一次）', () => {
  const me = '宁波杉杉股份有限公司';
  const peer = '宁德时代新能源科技股份有限公司';

  // 本企业是供应方 → 对端是客户（下游）。
  assert.equal(relationRoleFor({ from: me, to: peer, relationType: '客户' }, me), 'customer');
  // 本企业是采购方 → 对端是供应商（上游）。
  assert.equal(relationRoleFor({ from: peer, to: me, relationType: '客户' }, me), 'supplier');
  // 供应商表：对端 → 本企业。
  assert.equal(relationRoleFor({ from: peer, to: me, relationType: '供应商' }, me), 'supplier');
  // 旧口径「供应」把本企业放在 from、供应商放在 to：本企业仍是采购方，对端是供应商。
  assert.equal(relationRoleFor({ from: me, to: peer, relationType: '供应' }, me), 'supplier');
  // 与本企业无关的记录、缺名字时返回 null（由调用方按记录类型兜底）。
  assert.equal(relationRoleFor({ from: peer, to: '第三家', relationType: '客户' }, me), null);
  assert.equal(relationRoleFor({ from: peer, to: me, relationType: '客户' }, ''), null);
});
