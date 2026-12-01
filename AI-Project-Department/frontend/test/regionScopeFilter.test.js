// 区域筛选严格口径：仅依据企业「省」字段，统计缺失数据。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filterCompaniesByRegionScope,
  provinceCore,
} from '../src/features/map/regionScopeFilter.js';

const companies = [
  { name: 'A', region: { province: '广东省', city: '深圳市' } },
  { name: 'B', region: { province: '广东', city: '广州市' } },
  { name: 'C', region: { province: '北京市' } },
  { name: 'D', region: { province: '' } },
  { name: 'E' },
];

test('省份全称与简称归一到同一核心名', () => {
  assert.equal(provinceCore('广东省'), '广东');
  assert.equal(provinceCore('广东'), '广东');
  assert.equal(provinceCore('内蒙古自治区'), '内蒙古');
  assert.equal(provinceCore('北京市'), '北京');
  assert.equal(provinceCore(''), '');
});

test('按省筛选：只保留该省企业，兼容简称，统计缺失省份', () => {
  const result = filterCompaniesByRegionScope(companies, '广东省');
  assert.deepEqual(
    result.scopedCompanies.map((c) => c.name),
    ['A', 'B'],
  );
  assert.equal(result.total, 5);
  assert.equal(result.matched, 2);
  assert.equal(result.unknown, 2);
  assert.equal(result.missingScope, false);
});

test('全国（省为空）：不过滤，但仍统计缺失省份', () => {
  const result = filterCompaniesByRegionScope(companies, '');
  assert.equal(result.scopedCompanies.length, 5);
  assert.equal(result.matched, 5);
  assert.equal(result.unknown, 2);
});

test('整份数据都缺省份：无法判断，标记 missingScope 并保守展示全部', () => {
  const result = filterCompaniesByRegionScope([{ name: 'X' }, { name: 'Y' }], '上海市');
  assert.equal(result.missingScope, true);
  assert.equal(result.matched, 2);
  assert.equal(result.scopedCompanies.length, 2);
});

test('选中区域无匹配企业：matched 为 0，不误报缺失', () => {
  const result = filterCompaniesByRegionScope(companies, '四川省');
  assert.equal(result.matched, 0);
  assert.equal(result.unknown, 2);
  assert.equal(result.missingScope, false);
});
