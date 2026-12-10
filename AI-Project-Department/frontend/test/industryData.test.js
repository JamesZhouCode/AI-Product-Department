import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_INDUSTRY_CATALOG,
  industryEntryFor,
  parseIndustryCatalog,
  parseIndustryData,
} from '../src/features/app/industryData.js';

test('industry catalog keeps every independent industry addressable without static shards', () => {
  const ids = BUILT_IN_INDUSTRY_CATALOG.map((entry) => entry.id);
  const files = BUILT_IN_INDUSTRY_CATALOG.map((entry) => entry.file).filter(Boolean);

  assert.deepEqual(ids, ['integrated-circuit', 'storage', 'compute']);
  // 所有产业都不再携带静态数据文件位置，未上传时显示空状态。
  assert.deepEqual(files, []);
  assert.ok(BUILT_IN_INDUSTRY_CATALOG.every((entry) => entry.uploadOnly === true));
  const integratedCircuit = industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, '集成电路');
  assert.equal(integratedCircuit.file, undefined);
  assert.equal(integratedCircuit.uploadOnly, true);
  assert.equal(
    industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, '算力产业').id,
    'compute',
  );
  assert.equal(
    industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, '储能产业').uploadOnly,
    true,
  );
});

test('invalid catalog and data payloads fail explicitly', () => {
  assert.throws(() => parseIndustryCatalog({ industries: [] }), /目录为空/);
  assert.throws(() => parseIndustryCatalog({ industries: [{ id: 'power' }] }), /目录为空/);
  assert.throws(() => parseIndustryData({ companies: [] }), /数据分片格式不完整/);
  assert.deepEqual(parseIndustryData({ companies: [], relations: [] }), {
    companies: [],
    relations: [],
  });
});
