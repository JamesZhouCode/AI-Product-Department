// 资质兜底索引单测：后端合并数据没取到时，用导出索引把 company.qualifications 补齐，
// 保证地图「科技资质」下拉的选项计数不为 0（否则整组会被隐藏）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyQualificationIndex,
  hasQualifications,
  qualificationKeysFromIndex,
} from '../src/features/admin/qualificationIndex.js';

const INDEX = {
  version: 1,
  qualificationKeys: ['highTech', 'littleGiant'],
  byCode: {
    '915300002919937260': ['highTech', 'littleGiant'],
  },
  byName: {
    宁德时代新能源科技股份有限公司: ['highTech'],
    '上海电气（集团）总公司': ['littleGiant'],
  },
};

test('信用代码命中：补齐 qualifications', () => {
  const companies = [
    { id: 'c1', name: '云南云天化股份有限公司', creditCode: '915300002919937260' },
  ];
  const [merged] = applyQualificationIndex(companies, INDEX);
  assert.deepEqual(merged.qualifications, { highTech: true, littleGiant: true });
});

test('信用代码缺失时按名称兜底，全角括号/空格不影响匹配', () => {
  const companies = [
    { id: 'c2', name: '上海电气(集团)总公司 ' },
    { id: 'c3', name: '宁德时代新能源科技股份有限公司' },
  ];
  const merged = applyQualificationIndex(companies, INDEX);
  assert.deepEqual(merged[0].qualifications, { littleGiant: true });
  assert.deepEqual(merged[1].qualifications, { highTech: true });
});

test('后端数据自带资质时不覆盖', () => {
  const companies = [
    {
      id: 'c4',
      name: '云南云天化股份有限公司',
      creditCode: '915300002919937260',
      qualifications: { techSme: true },
    },
  ];
  const merged = applyQualificationIndex(companies, INDEX);
  assert.equal(merged, companies, '无需补数据时应原样返回，避免下游 memo 失效');
  assert.deepEqual(companies[0].qualifications, { techSme: true });
});

test('索引里没有的企业保持原样；空索引直接返回入参', () => {
  const companies = [{ id: 'c5', name: '不存在的公司' }];
  assert.equal(applyQualificationIndex(companies, INDEX), companies);
  assert.equal(applyQualificationIndex(companies, { byCode: {}, byName: {} }), companies);
  assert.equal(applyQualificationIndex(companies, null), companies);
  assert.equal(qualificationKeysFromIndex(companies[0], INDEX), null);
});

test('hasQualifications：只有非空对象才算自带资质', () => {
  assert.equal(hasQualifications({ qualifications: { highTech: true } }), true);
  assert.equal(hasQualifications({ qualifications: {} }), false);
  assert.equal(hasQualifications({}), false);
  assert.equal(hasQualifications(null), false);
});
