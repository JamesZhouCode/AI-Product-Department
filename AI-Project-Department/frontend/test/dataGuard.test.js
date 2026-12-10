// 上传数据整形兜底：外部 Excel 解析出的字段缺失 / 类型错乱，必须先补成页面
// 假定的形状，否则各页面在渲染时直接抛错、整屏白屏。
// 这里锁住四件事：列表字段一律数组、经纬度非法即置空、空名与重复企业被丢弃、
// 缺两端的关系被剔除。
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectDataSource, normalizeDataSource } from '../src/features/app/dataGuard.js';

test('整形：缺失字段补默认值，页面可安全访问嵌套属性', () => {
  const { data, repaired } = normalizeDataSource({
    companies: [{ id: 'a', name: '甲公司' }],
  });
  const company = data.companies[0];
  assert.deepEqual(company.tags, []);
  assert.deepEqual(company.level1, []);
  assert.deepEqual(company.classifications, []);
  assert.deepEqual(company.biddingEvents, []);
  assert.deepEqual(company.region, { province: '', city: '', district: '' });
  assert.equal(company.location, null);
  assert.deepEqual(company.tierScores, {});
  assert.deepEqual(company.qualifications, {});
  assert.deepEqual(company.marketing, {});
  assert.ok(repaired >= 1, '应统计到被修正的企业数');
});

test('整形：字符串型列表字段包成数组，分数文本转数字', () => {
  const { data } = normalizeDataSource({
    companies: [
      {
        id: 'b',
        name: '乙公司',
        tags: '上市企业',
        level1: '资源与材料',
        tierScores: { position: '15', tech: '16.5', share: 'x' },
      },
    ],
  });
  const company = data.companies[0];
  assert.deepEqual(company.tags, ['上市企业']);
  assert.deepEqual(company.level1, ['资源与材料']);
  assert.equal(company.chain, '资源与材料');
  assert.equal(company.tierScores.position, 15);
  assert.equal(company.tierScores.tech, 16.5);
  assert.equal(company.tierScores.share, null, '无法解析的分数置 null，而不是 NaN');
});

test('整形：非法坐标置空，正常坐标保留为数字', () => {
  const { data } = normalizeDataSource({
    companies: [
      { id: 'c1', name: '丙公司', location: { lng: '102.6', lat: '24.9' } },
      { id: 'c2', name: '丁公司', location: { lng: 0, lat: 0 } },
      { id: 'c3', name: '戊公司', location: { lng: 999, lat: 20 } },
      { id: 'c4', name: '己公司', location: null },
    ],
  });
  assert.deepEqual(data.companies[0].location.lng, 102.6);
  assert.deepEqual(data.companies[0].location.lat, 24.9);
  assert.equal(data.companies[1].location, null);
  assert.equal(data.companies[2].location, null);
  assert.equal(data.companies[3].location, null);
});

test('整形：空名企业、非对象项、重复 id 一并丢弃', () => {
  const { data, repaired } = normalizeDataSource({
    companies: [
      { id: 'x', name: '正常公司' },
      { id: 'x', name: '重复 id 公司' },
      { id: 'y', name: '   ' },
      null,
      'not-an-object',
    ],
  });
  assert.equal(data.companies.length, 1);
  assert.equal(data.companies[0].name, '正常公司');
  assert.ok(repaired >= 3);
});

test('整形：缺 from / to 的关系被剔除，其余保留', () => {
  const { data, dropped } = normalizeDataSource({
    companies: [{ id: 'a', name: '甲公司' }],
    relations: [
      { id: 'r1', from: '甲', to: '乙' },
      { id: 'r2', from: null, to: '乙' },
      { id: 'r3', from: '甲' },
      {},
    ],
  });
  assert.equal(data.relations.length, 1);
  assert.equal(data.relations[0].id, 'r1');
  assert.equal(dropped, 3);
});

test('整形：结构完全不是数组时不抛错', () => {
  const { data } = normalizeDataSource({
    companies: {},
    relations: 'oops',
    counts: null,
  });
  assert.deepEqual(data.companies, []);
  assert.deepEqual(data.relations, []);
  assert.deepEqual(data.counts, {});
});

test('体检：统计缺名 / 缺坐标 / 缺环节的企业数', () => {
  const report = inspectDataSource({
    companies: [
      { id: 'a', name: '甲', location: { lng: 1, lat: 1 }, level1: ['链'] },
      { id: 'b', name: '乙' },
      { id: 'c', name: '' },
    ],
  });
  assert.equal(report.total, 3);
  assert.equal(report.noName, 1);
  assert.equal(report.noLocation, 2);
  assert.equal(report.noChain, 2);
});
