// 产业图谱数据包（ZIP）单测：目录读取、12 张表名校验、条目解压。
// 用内存里现造的小压缩包验证边界，不依赖 G 盘上的真实数据包。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  ATLAS_ZIP_TABLE_COUNT,
  ATLAS_ZIP_TABLES,
  extractZipEntry,
  readZipEntries,
  validateZipTables,
} from '../src/features/admin/atlasZipPackage.js';

const HEADER = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;

/** 造一个最小可用的 ZIP（store / deflate 两种方式，UTF-8 文件名）。 */
function buildZip(files) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  files.forEach((file) => {
    const name = encoder.encode(file.name);
    const raw = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    const method = file.method ?? 0;
    const body = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(HEADER, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, Buffer.from(name), Buffer.from(body));
    centrals.push(central, Buffer.from(name));
    offset += 30 + name.length + body.length;
  });

  const centralBytes = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBytes, eocd]));
}

const TWELVE_TABLES = [
  '算力_产业链骨架_20261201.xlsx',
  '算力_企业信息表_20261201.xlsx',
  '算力_企业关系_20261213.xlsx',
  '算力_企业营销信息表_20261201.xlsx',
  '算力_债券信息表_20261208.xlsx',
  '算力_科技型企业评级_20261214.xlsx',
  '算力_普惠授信额度_20261214.xlsx',
  '算力_展会信息_20261201.xlsx',
  '算力_招投标信息表_20261207.xlsx',
  '算力_科技认证表_20261201.xlsx',
  '算力_资本市场波动_20261201.xlsx',
  '算力_项目信息表_20261201.xlsx',
];

const packageEntries = (names) =>
  names.map((name) => ({ name: `算力_全量数据_20261213/${name}`, data: 'x' }));

test('约定表清单正好 12 张，且标签不重复', () => {
  assert.equal(ATLAS_ZIP_TABLE_COUNT, 12);
  assert.equal(ATLAS_ZIP_TABLES.length, 12);
  assert.equal(new Set(ATLAS_ZIP_TABLES.map((item) => item.label)).size, 12);
  assert.equal(new Set(ATLAS_ZIP_TABLES.map((item) => item.key)).size, 12);
});

test('12 张表齐全：校验通过，且按约定顺序给出（骨架先于企业、营销先于企业）', () => {
  const entries = readZipEntries(buildZip(packageEntries(TWELVE_TABLES))).entries;
  const check = validateZipTables(entries);
  assert.equal(check.ok, true);
  assert.deepEqual(check.problems, []);
  assert.equal(check.tableCount, 12);
  const labels = check.tables.map((item) => item.table.label);
  assert.equal(labels[0], '产业链骨架');
  assert.equal(labels[1], '企业营销信息表');
  assert.equal(labels[labels.length - 1], '企业信息表');
  assert.equal(
    check.tables.find((item) => item.table.key === 'relations').shortName,
    '算力_企业关系_20261213.xlsx',
    '子目录里的文件名只取 basename',
  );
});

test('缺少一张表：校验失败并指名缺哪张，其他字段不受影响', () => {
  const missing = TWELVE_TABLES.filter((name) => !name.includes('企业关系'));
  const entries = readZipEntries(buildZip(packageEntries(missing))).entries;
  const check = validateZipTables(entries);
  assert.equal(check.ok, false);
  assert.equal(check.tableCount, 11);
  assert.ok(
    check.problems.some((text) => text.includes('缺少 1 张表：企业关系')),
    check.problems,
  );
});

test('多一个不属于约定的 xlsx：校验失败（不会静默忽略）', () => {
  const entries = readZipEntries(
    buildZip(packageEntries([...TWELVE_TABLES, '算力_季度汇报_20261201.xlsx'])),
  ).entries;
  const check = validateZipTables(entries);
  assert.equal(check.ok, false);
  assert.ok(
    check.problems.some((text) => text.includes('算力_季度汇报_20261201.xlsx')),
    check.problems,
  );
});

test('同一类表出现两份：校验失败并指出重复文件', () => {
  const entries = readZipEntries(
    buildZip(packageEntries([...TWELVE_TABLES, '算力_债券信息表_20261209.xlsx'])),
  ).entries;
  const check = validateZipTables(entries);
  assert.equal(check.ok, false);
  assert.ok(
    check.problems.some((text) => text.includes('同一类表出现多份')),
    check.problems,
  );
});

test('目录条目与系统伴随文件被忽略，不影响校验结果', () => {
  const entries = readZipEntries(
    buildZip([
      { name: '算力_全量数据_20261213/', data: '' },
      { name: '__MACOSX/算力_企业信息表_20261201.xlsx', data: 'junk' },
      { name: '算力_全量数据_20261213/.DS_Store', data: 'junk' },
      ...packageEntries(TWELVE_TABLES),
    ]),
  ).entries;
  const check = validateZipTables(entries);
  assert.equal(check.ok, true);
  assert.equal(check.tableCount, 12);
  assert.ok(check.ignored.length >= 2, '伴随文件应被列入 ignored');
});

test('非 ZIP 内容：目录读取直接报错（不会当成数据包继续解析）', () => {
  assert.throws(() => readZipEntries(new Uint8Array(64)), /ZIP/);
  assert.throws(() => readZipEntries(new Uint8Array(8)), /太小/);
});

test('条目解压：store 与 deflate 两种方式都能原样还原', async () => {
  const payload = '企业信息表内容'.repeat(200);
  const archive = buildZip([
    { name: 'store.xlsx', data: payload, method: 0 },
    { name: 'deflate.xlsx', data: payload, method: 8 },
  ]);
  const { entries } = readZipEntries(archive);
  const stored = await extractZipEntry(archive, entries[0]);
  const deflated = await extractZipEntry(archive, entries[1]);
  const decoder = new TextDecoder();
  assert.equal(decoder.decode(stored), payload);
  assert.equal(decoder.decode(deflated), payload);
  assert.ok(entries[1].compressedSize < entries[1].size, 'deflate 条目的压缩后体积应小于原始体积');
});
