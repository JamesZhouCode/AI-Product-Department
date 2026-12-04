import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_INDUSTRY_CATALOG,
  industryEntryFor,
  parseIndustryCatalog,
  parseIndustryData,
} from '../src/features/app/industryData.js';

test('industry catalog keeps every independent runtime shard addressable', () => {
  const ids = BUILT_IN_INDUSTRY_CATALOG.map((entry) => entry.id);
  // 集成电路没有内置分片（uploadOnly），其余产业各自指向唯一分片。
  const files = BUILT_IN_INDUSTRY_CATALOG.map((entry) => entry.file).filter(Boolean);

  assert.deepEqual(ids, ['integrated-circuit', 'storage', 'compute']);
  assert.equal(new Set(files).size, files.length);
  const integratedCircuit = industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, '集成电路');
  assert.equal(integratedCircuit.file, undefined);
  assert.equal(integratedCircuit.uploadOnly, true);
  assert.equal(
    industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, '算力产业').id,
    'compute',
  );
  assert.equal(
    industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, 'compute').file,
    'industries/companies-compute.json',
  );
  assert.equal(
    industryEntryFor({ industries: BUILT_IN_INDUSTRY_CATALOG }, '储能产业').file,
    'industries/companies-storage.json',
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
