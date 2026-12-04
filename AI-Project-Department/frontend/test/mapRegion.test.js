// 区域归属：上传表的「省 / 市」可能是营销归属而非企业所在地，
// 与地址省份冲突时要按地址纠正，否则筛选南通会把甘肃的点也带出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { regionForCompany } from '../src/features/map/useMapFilterData.js';

const shanghaiDistricts = new Set(['浦东新区', '黄浦区']);

test('区域归属：省列与地址省份冲突时以地址为准', () => {
  const region = regionForCompany(
    {
      name: '甘肃金川瑞翔新材料股份有限公司',
      address: '甘肃省兰州市榆中县和平镇牡丹东路99号研发大楼108室',
      region: { province: '江苏省', city: '南通' },
    },
    null,
    shanghaiDistricts,
  );

  assert.equal(region.province, '甘肃省');
  assert.equal(region.city, '');
  assert.equal(region.district, '');
});

test('区域归属：省列与地址一致时保留原省市', () => {
  const region = regionForCompany(
    {
      name: '江苏中天科技股份有限公司',
      address: '江苏省南通市如东县河口镇中天路1号',
      region: { province: '江苏省', city: '南通市' },
    },
    null,
    shanghaiDistricts,
  );

  assert.equal(region.province, '江苏省');
  assert.equal(region.city, '南通市');
});

test('区域归属：地址无法解析时沿用省列', () => {
  const region = regionForCompany(
    {
      name: '某储能企业',
      address: '高新区科技路8号',
      region: { province: '江苏省', city: '苏州市' },
    },
    null,
    shanghaiDistricts,
  );

  assert.equal(region.province, '江苏省');
  assert.equal(region.city, '苏州市');
});

test('区域归属：直辖市按地址归一', () => {
  const region = regionForCompany(
    {
      name: '日电(中国)有限公司',
      address: '北京市朝阳区东方东路19号院5号楼8层',
      region: { province: '境外/无中国登记主体', city: '' },
    },
    null,
    shanghaiDistricts,
  );

  assert.equal(region.province, '北京市');
});
