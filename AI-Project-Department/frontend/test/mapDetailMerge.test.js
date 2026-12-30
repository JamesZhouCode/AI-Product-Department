import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendDetailCompanies,
  appendDetailRelations,
  mergeCompanyDetails,
  mergeMapDetailRecords,
  mergeRelationDetails,
  relationMergeKey,
} from '../src/features/map/mapDetailMerge.js';

const slimCompany = { id: 'cp-1', name: '甲公司', location: { lng: 120, lat: 30 } };
const fullCompany = {
  ...slimCompany,
  companyProfile: '完整简介',
  topShareholders: [{ name: '股东 A' }],
};
const slimRelation = { id: 'rel-1', from: '甲公司', to: '乙公司', relationType: '客户' };
const fullRelation = { ...slimRelation, amount: '500', relDate: '2025-01-01', source: '公开披露' };

test('完整企业记录按 id 覆盖精简点位，缺失字段随之补齐', () => {
  const companies = [slimCompany, { id: 'cp-2', name: '乙公司' }];
  const merged = mergeCompanyDetails(companies, { 'cp-1': fullCompany });
  assert.equal(merged[0].companyProfile, '完整简介');
  assert.equal(merged[0].name, '甲公司');
  assert.equal(merged[1], companies[1]);
});

test('完整关系按同一个 id 原位覆盖精简关系，不产生重复边', () => {
  const relations = [
    slimRelation,
    { id: 'rel-2', from: '乙公司', to: '丙公司', relationType: '供应商' },
  ];
  const merged = mergeRelationDetails(relations, [fullRelation]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0], fullRelation);
  assert.equal(merged[1], relations[1]);
  assert.equal(relationMergeKey(fullRelation), 'id:rel-1');
});

test('精简关系里没有的完整关系追加到末尾；无 id 关系按端点与类型归并', () => {
  const extra = { id: 'rel-3', from: '甲公司', to: '丁公司', relationType: '供应商' };
  const merged = mergeRelationDetails([slimRelation], [extra]);
  assert.deepEqual(merged, [slimRelation, extra]);
  const legacy = { from: '甲公司', to: '乙公司', relationType: '客户', amount: '1' };
  assert.equal(relationMergeKey(legacy), 'edge:甲公司|乙公司|客户');
  const replaced = mergeRelationDetails(
    [{ from: '甲公司', to: '乙公司', relationType: '客户' }],
    [legacy],
  );
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].amount, '1');
});

test('详情缓存追加：已加载的企业 / 关系不重复覆盖', () => {
  const first = appendDetailCompanies({}, [fullCompany]);
  assert.equal(Object.keys(first).length, 1);
  const again = appendDetailCompanies(first, [fullCompany]);
  assert.equal(again, first);
  const relations = appendDetailRelations([], [fullRelation]);
  assert.equal(relations.length, 1);
  const relationsAgain = appendDetailRelations(relations, [fullRelation]);
  assert.equal(relationsAgain, relations);
});

test('mergeMapDetailRecords：无详情时保持原引用，有详情时返回新数据源', () => {
  const data = { companies: [slimCompany], relations: [slimRelation], counts: { total: 1 } };
  assert.equal(mergeMapDetailRecords(data, {}, []), data);
  const merged = mergeMapDetailRecords(data, { 'cp-1': fullCompany }, [fullRelation]);
  assert.notEqual(merged, data);
  assert.equal(merged.companies[0].companyProfile, '完整简介');
  assert.equal(merged.relations[0].amount, '500');
  assert.deepEqual(merged.counts, { total: 1 });
});
