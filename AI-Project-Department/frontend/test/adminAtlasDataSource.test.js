// 管理员 Excel 数据源单测：真实表头口径解析 / 关系方向 / 图谱模型接入 / 本地存储。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import {
  buildMarketingState,
  marketingProfileFromState,
} from '../src/features/marketing/marketingModel.js';
import {
  ADMIN_PASSWORD,
  applyCompanyDetails,
  attachTopShareholders,
  buildDataSourceWorkbook,
  buildTemplateWorkbook,
  cleanCreditCode,
  clearAtlasOverride,
  hasAtlasOverride,
  parseAtlasUploads,
  mergeAtlasPayloads,
  parseAtlasWorkbook,
  parseCoordinateCell,
  parseLimitWan,
  readAtlasOverride,
  saveAtlasOverride,
  workbookToArrayBuffer,
} from '../src/features/admin/atlasDataSource.js';
import {
  buildFileRecords,
  buildLegacyEntries,
  deleteUploadedFile,
  listUploadedFiles,
  saveUploadedFiles,
} from '../src/features/admin/atlasUploadArchive.js';
import { buildIndustryAtlasModel } from '../src/features/insights/industryModel.js';
import { shareholderEntriesFor } from '../src/features/company/companyShareholders.js';
import { isSupplyRelation } from '../src/shared/relationTypes.js';
import { remapMockEvents } from '../src/features/marketing/marketingModel.js';

function installMockStorage() {
  const entries = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => (entries.has(key) ? entries.get(key) : null),
      setItem: (key, value) => entries.set(key, String(value)),
      removeItem: (key) => entries.delete(key),
    },
  };
  return entries;
}

function templateUploads() {
  const buffer = workbookToArrayBuffer(buildTemplateWorkbook('储能产业'));
  return [{ name: '储能_企业信息表.xlsx', buffer }];
}

test('管理员默认口令已更新', () => {
  assert.equal(ADMIN_PASSWORD, '6,H^Z93vUb(UCa$@37');
});

test('真实表头口径：主要环节 / 全部环节 / 上市 / 分层 / 省 正确解析', () => {
  const { data, summary } = parseAtlasUploads(templateUploads(), '储能产业');

  assert.equal(summary.companyCount, 2);
  assert.equal(summary.listedCount, 1);
  assert.equal(summary.chainCount, 2);
  assert.equal(summary.relationCount, 2);
  const first = data.companies[0];
  assert.equal(first.chain, '矿产资源与化工原料');
  assert.deepEqual(first.level2, ['矿产资源与化工原料', '储能电池本体']);
  assert.equal(first.classifications.length, 2);
  assert.equal(first.tier, 'leader');
  assert.equal(first.region.province, '江苏省');
  assert.equal(first.stockCode, '600096');
  assert.equal(first.tags[0], '上市企业');
  assert.equal(data.companies[1].tier, 'core');
  assert.equal(data.companies[1].tags.length, 0);
});

test('企业详情字段按真实表头解析，且不进入 localStorage 存档', () => {
  installMockStorage();
  const { data } = parseAtlasUploads(templateUploads(), '储能产业');
  const first = data.companies[0];
  assert.match(first.companyProfile, /磷化工/);
  assert.match(first.mainBusiness, /磷矿采选/);
  assert.equal(first.actualController, '示例市国有资产监督管理委员会');
  assert.match(first.executives, /董事长/);

  saveAtlasOverride('储能产业', { fileName: '储能_企业信息表.xlsx', data });
  const restored = readAtlasOverride('储能产业');
  assert.equal(restored.data.companies[0].companyProfile, undefined);
  assert.equal(restored.data.companies[0].executives, undefined);
});

test('企业信息表的「关键技术」挂到企业对象，并按详情归档口径往返', () => {
  installMockStorage();
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '一级环节',
        '二级环节',
        '省',
        '市',
        '上市标识',
        '关键技术',
        '主要业务',
      ],
      [
        '示例算力有限公司',
        '91310000MA1K35Q29K',
        '算力设备与网络',
        '交换机与网络设备',
        '上海市',
        '上海市',
        '否',
        '交换机/光传输',
        '交换机研发与销售',
      ],
    ]),
    '企业信息表',
  );
  const buffer = workbookToArrayBuffer(workbook);
  const { data } = parseAtlasUploads([{ name: '算力_企业信息表.xlsx', buffer }], '算力产业');
  const company = data.companies[0];
  assert.equal(company.keyTechnology, '交换机/光传输');
  assert.equal(company.mainBusiness, '交换机研发与销售');

  // 与公司简介 / 主营业务同口径：不进 localStorage 存档，靠详情归档补回。
  saveAtlasOverride('算力产业', { fileName: '算力_企业信息表.xlsx', data });
  assert.equal(readAtlasOverride('算力产业').data.companies[0].keyTechnology, undefined);
  const merged = applyCompanyDetails(data, {
    [company.id]: { keyTechnology: '交换机/光传输' },
  });
  assert.equal(merged.companies[0].keyTechnology, '交换机/光传输');

  // 回导出 Excel 时保留该列，导出件仍可再次上传。
  const exported = buildDataSourceWorkbook(data, '算力产业');
  const sheet = exported.Sheets[exported.SheetNames[0]];
  const headers = XLSX.utils.sheet_to_json(sheet, { header: 1 })[0];
  assert.ok(headers.includes('关键技术'));
});

test('Excel 经纬度解析为地图点位，并随存档保留', () => {
  installMockStorage();
  assert.deepEqual(parseCoordinateCell('102.6687,24.982409')?.lng, 102.6687);
  assert.equal(parseCoordinateCell('114.05，22.54')?.lat, 22.54);
  assert.equal(parseCoordinateCell('北京'), null);
  assert.equal(parseCoordinateCell('200,10'), null);

  const { data } = parseAtlasUploads(templateUploads(), '储能产业');
  const first = data.companies[0];
  assert.deepEqual([first.location.lng, first.location.lat], [120.585038, 31.301285]);
  assert.equal(first.locationStatus, 'verified');
  assert.equal(first.address, '江苏省苏州市示例路 1 号');

  saveAtlasOverride('储能产业', { fileName: '储能_企业信息表.xlsx', data });
  const restored = readAtlasOverride('储能产业');
  assert.deepEqual(
    [restored.data.companies[0].location.lng, restored.data.companies[0].location.lat],
    [120.585038, 31.301285],
  );
  assert.equal(hasAtlasOverride('储能产业'), true);
  clearAtlasOverride('储能产业');
  assert.equal(hasAtlasOverride('储能产业'), false);
});

test('上传数据源的营销模拟事件按企业 ID 重映射', () => {
  const events = [
    { eventId: 'mk-1', enterpriseId: 'cp-old-1', eventType: 'account_open' },
    { eventId: 'mk-2', enterpriseId: 'cp-old-2', eventType: 'demand_comm' },
  ];
  const companies = [{ id: 'cp-new-1' }, { id: 'cp-new-2' }];
  const mapped = remapMockEvents(events, companies);
  assert.deepEqual(
    mapped.map((event) => event.enterpriseId),
    ['cp-new-1', 'cp-new-2'],
  );
  assert.notEqual(mapped[0].eventId, 'mk-1');
});

test('IndexedDB 归档的详情字段可合并回企业对象', () => {
  const { data } = parseAtlasUploads(templateUploads(), '储能产业');
  // 模拟 localStorage 存档（不含详情长文本）读取后的企业对象。
  const unpacked = {
    ...data,
    companies: data.companies.map((company) => {
      const copy = { ...company };
      delete copy.companyProfile;
      delete copy.mainBusiness;
      delete copy.actualController;
      delete copy.executives;
      delete copy.location;
      delete copy.address;
      return copy;
    }),
  };
  const merged = applyCompanyDetails(unpacked, {
    [data.companies[0].id]: {
      companyProfile: '归档简介',
      mainBusiness: '归档主营',
      actualController: '归档实控人',
      executives: '归档高管',
      location: { lng: 121.47, lat: 31.23 },
      address: '归档地址',
    },
  });
  assert.equal(merged.companies[0].companyProfile, '归档简介');
  assert.equal(merged.companies[0].mainBusiness, '归档主营');
  assert.equal(merged.companies[0].actualController, '归档实控人');
  assert.equal(merged.companies[0].executives, '归档高管');
  assert.deepEqual(merged.companies[0].location, { lng: 121.47, lat: 31.23 });
  assert.equal(merged.companies[0].address, '归档地址');
  assert.equal(merged.companies[1].companyProfile, undefined);
});

test('早期无坐标存档：归档详情里的坐标补回后企业恢复地图点位', () => {
  const entries = installMockStorage();
  // 模拟早期上传存档：pack 数据里的企业没有 g 字段（当时尚未解析经纬度）。
  const legacyPayload = {
    version: 3,
    fileName: '早期上传.xlsx',
    industryId: 'storage',
    data: {
      meta: {
        industry: '储能产业',
        industryCode: 'storage',
        stats: {},
        counts: {},
        levels: [],
        positions: [],
        atlasPalette: [],
      },
      companies: [
        {
          i: 'cp-001',
          n: '云天化股份',
          c: '915300002919937260',
          h: '资源与材料',
          s: ['矿产资源'],
          l: 1,
          p: '云南',
          y: '昆明',
        },
      ],
      relations: [],
    },
  };
  entries.set('baihe-admin-atlas:storage', JSON.stringify(legacyPayload));
  const unpacked = readAtlasOverride('储能产业');
  assert.equal(unpacked.data.companies[0].location, undefined);
  // 归档详情里带坐标（从原件重新解析补回）后，坐标补齐、地图可布点。
  const merged = applyCompanyDetails(unpacked.data, {
    'cp-001': { location: { lng: 102.82, lat: 25.1 }, address: '云南昆明' },
  });
  assert.deepEqual(merged.companies[0].location, { lng: 102.82, lat: 25.1 });
  assert.ok(Number.isFinite(merged.companies[0].location.lng));
});

test('信用代码占位符清洗：避免多家企业挤在同一个 id 上', () => {
  assert.equal(cleanCreditCode('-'), '');
  assert.equal(cleanCreditCode('—'), '');
  assert.equal(cleanCreditCode(' / '), '');
  assert.equal(cleanCreditCode(''), '');
  assert.equal(cleanCreditCode('915300002919937260'), '915300002919937260');
  // 清洗后无代码的企业走行号唯一 id，2416 家不再去重成 2390。
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '主要环节', '统一社会信用代码'],
      ['企业甲', '矿产资源', '-'],
      ['企业乙', '矿产资源', '-'],
    ]),
    '企业信息',
  );
  const { data } = parseAtlasUploads(
    [{ name: '占位符.xlsx', buffer: workbookToArrayBuffer(workbook) }],
    '储能产业',
  );
  const ids = data.companies.map((company) => company.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('旧存档重复 id：读取时追加序号恢复唯一性，企业总数不被去重', () => {
  const entries = installMockStorage();
  const companies = [
    { i: 'cp--', n: '企业甲', c: '-', h: '资源与材料', s: ['矿产资源'], l: 0 },
    { i: 'cp--', n: '企业乙', c: '-', h: '资源与材料', s: ['矿产资源'], l: 0 },
    { i: 'cp-001', n: '企业丙', c: '001', h: '资源与材料', s: ['矿产资源'], l: 0 },
  ];
  entries.set(
    'baihe-admin-atlas:storage',
    JSON.stringify({
      version: 3,
      fileName: '旧存档.xlsx',
      industryId: 'storage',
      data: {
        meta: { industry: '储能产业', industryCode: 'storage', atlasPalette: [] },
        companies,
        relations: [],
      },
    }),
  );
  const restored = readAtlasOverride('储能产业');
  const ids = restored.data.companies.map((company) => company.id);
  assert.equal(new Set(ids).size, 3);
  assert.equal(restored.data.companies.length, 3);
  assert.equal(restored.data.companies[0].name, '企业甲');
  assert.equal(restored.data.companies[1].name, '企业乙');
});

test('股东信息：按持股比例取前 10 条大股东，不含对外投资', () => {
  const entity = { name: '目标企业' };
  const relations = [];
  for (let index = 0; index < 14; index += 1) {
    relations.push({
      from: `股东${index}`,
      to: '目标企业',
      relationType: '股东',
      sharePct: String(20 - index),
    });
  }
  // 对外投资与关联方记录不应进入本企业股东名单。
  relations.push({ from: '目标企业', to: '被投企业', relationType: '对外投资', sharePct: '99' });
  relations.push({ from: '某股东', to: '其他企业', relationType: '股东', sharePct: '80' });
  const top = shareholderEntriesFor(entity, relations);
  assert.equal(top.length, 10);
  assert.equal(top[0].name, '股东0');
  assert.equal(top[9].name, '股东9');
  assert.ok(top.every((row) => row.name.startsWith('股东')));
  // 无占比时按出资额降序。
  const byAmount = shareholderEntriesFor(entity, [
    { from: '股东甲', to: '目标企业', relationType: '股东', amount: '1000万元' },
    { from: '股东乙', to: '目标企业', relationType: '股东', amount: '5000万元' },
  ]);
  assert.equal(byAmount[0].name, '股东乙');
});

test('供销关系判定：客户/供应商上图，股东/对外投资不上图', () => {
  assert.ok(isSupplyRelation({ relationType: '客户' }));
  assert.ok(isSupplyRelation({ relationType: '供应商' }));
  assert.ok(isSupplyRelation({ relationType: '供应' }));
  assert.ok(isSupplyRelation({ relationType: '经销' }));
  assert.equal(isSupplyRelation({ relationType: '股东' }), false);
  assert.equal(isSupplyRelation({ relationType: '对外投资' }), false);
  assert.equal(isSupplyRelation({ relationType: '股权' }), false);
});

test('关系表按客户 / 供应商分表还原供应方 → 需求方', () => {
  const companyWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyWorkbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '主要环节', '全部环节', '省', '市', '上市', '分层'],
      ['甲公司', '911100000000000001', '上游', '上游材料', '北京市', '北京', '是', '头部'],
      ['乙公司', '911100000000000002', '中游', '中游部件', '广东省', '深圳', '否', '腰部'],
    ]),
    '企业信息表',
  );
  const companyBuffer = workbookToArrayBuffer(companyWorkbook);
  const relationWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    relationWorkbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '客户名称', '合作金额(万元)', '数据来源'],
      ['甲公司', '乙公司', '8088.47', '公开披露'],
    ]),
    '客户',
  );
  XLSX.utils.book_append_sheet(
    relationWorkbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '供应商名称', '合作金额(万元)', '数据来源'],
      ['乙公司', '甲公司', '0', '招投标'],
    ]),
    '供应商',
  );
  const relationBuffer = XLSX.write(relationWorkbook, { bookType: 'xlsx', type: 'array' });

  const { data, summary } = parseAtlasUploads(
    [
      { name: '企业信息表.xlsx', buffer: companyBuffer },
      { name: '企业关系表.xlsx', buffer: relationBuffer },
    ],
    '储能产业',
  );

  assert.equal(summary.relationCount, 2);
  assert.ok(
    data.relations.some(
      (relation) =>
        relation.from === '甲公司' && relation.to === '乙公司' && relation.relationType === '客户',
    ),
  );
  assert.ok(
    data.relations.some(
      (relation) =>
        relation.from === '甲公司' &&
        relation.to === '乙公司' &&
        relation.relationType === '供应商',
    ),
  );
});

test('上传数据可直接驱动产业图谱模型，多环节企业保留多重归属', () => {
  const { data } = parseAtlasUploads(templateUploads(), '储能产业');
  const model = buildIndustryAtlasModel(data, '储能产业');

  assert.equal(model.totalCompanies, 2);
  assert.equal(model.companies.length, 2);
  assert.equal(model.secondary.length, 2);
  assert.ok(model.tertiary.length >= 3);
  assert.ok(
    model.tertiary.some(
      (node) =>
        node.label === '储能电池本体' && node.companies.some((c) => c.name === '示例科技有限公司'),
    ),
  );
});

test('数据源按产业链存储，可读取与恢复默认', () => {
  installMockStorage();
  const { data } = parseAtlasUploads(templateUploads(), '储能产业');

  assert.equal(readAtlasOverride('储能产业'), null);
  const saved = saveAtlasOverride('储能产业', { fileName: '快照.xlsx', data });
  assert.equal(saved.fileName, '快照.xlsx');
  assert.equal(readAtlasOverride('储能产业').data.companies.length, 2);
  assert.equal(readAtlasOverride('算力产业'), null);

  clearAtlasOverride('储能产业');
  assert.equal(readAtlasOverride('储能产业'), null);
});

test('单文件解析入口保持兼容', () => {
  const buffer = workbookToArrayBuffer(buildTemplateWorkbook('储能产业'));
  const { summary } = parseAtlasWorkbook(buffer, '储能产业', '模板.xlsx');
  assert.equal(summary.companyCount, 2);
});

test('上传文件清单：分类、大小与行业分组', () => {
  const records = buildFileRecords(
    '储能产业',
    [
      { name: '储能__企业信息表_20261127.xlsx', size: 1000 },
      { name: '储能_企业关系表_20261127.xlsx', size: 2000 },
      { name: '未知.xlsx', size: 3000 },
    ],
    '2026-11-29T00:00:00.000Z',
  );
  assert.equal(records.length, 3);
  assert.equal(records[0].kind, '企业信息表');
  assert.equal(records[1].kind, '关系表');
  assert.equal(records[2].kind, 'Excel 文件');
  assert.equal(
    buildFileRecords('算力产业', [{ name: '算力_产业链骨架_20261201.xlsx' }])[0].kind,
    '产业链骨架',
    '骨架表要单独归类，否则会被当成企业信息表解析出 0 家企业',
  );
  assert.equal(records[0].size, 1000);
  assert.equal(records[0].uploadedAt, '2026-11-29T00:00:00.000Z');
  assert.ok(records.every((record) => record.industryGroup && record.id));
});

test('早期上传识别串可拆成文件清单条目', () => {
  const entries = buildLegacyEntries(
    '储能__企业信息表_20261127.xlsx（企业信息表 1 张） + 储能_企业关系表_20261127.xlsx（关系表 4 张）',
  );
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, '储能__企业信息表_20261127.xlsx');
  assert.equal(entries[0].recognized, '企业信息表 1 张');
  assert.equal(entries[1].kind, '关系表');
  assert.equal(entries[0].legacy, true);
});

test('上传原件归档可按行业列出并删除', async () => {
  const industry = '算力产业';
  const files = [
    { name: 'a.xlsx', size: 12, blob: new Blob(['a']) },
    { name: 'b.xlsx', size: 34, blob: new Blob(['b']) },
  ];
  const saved = await saveUploadedFiles(industry, files);
  assert.equal(saved.length, 2);
  const list = await listUploadedFiles(industry);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, files[0].name);
  await deleteUploadedFile(saved[0].id);
  assert.equal((await listUploadedFiles(industry)).length, 1);
  await deleteUploadedFile(saved[1].id);
});

test('已解析数据源可回导出含企业与关系工作表的 Excel', () => {
  const { data } = parseAtlasUploads(templateUploads(), '储能产业');
  const workbook = buildDataSourceWorkbook(data, '储能产业');
  assert.ok(workbook.SheetNames.some((name) => /企业信息表/.test(name)));
  assert.ok(workbook.SheetNames.some((name) => /客户|供应商/.test(name)));
  const buffer = workbookToArrayBuffer(workbook);
  const roundTrip = XLSX.read(buffer, { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(
    roundTrip.Sheets[roundTrip.SheetNames.find((name) => /企业信息表/.test(name))],
    { header: 1 },
  );
  assert.equal(rows.length, 3);
  assert.equal(rows[1][1], '示例科技有限公司');
});

test('分层列容错：「腰部企业 / 龙头企业 / 未评级」都能正确归一', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '主要环节', '省', '市', '分层'],
      ['甲公司', '上游', '广东省', '深圳', '龙头企业'],
      ['乙公司', '中游', '广东省', '深圳', '腰部企业'],
      ['丙公司', '下游', '广东省', '东莞', '未评级'],
      ['丁公司', '下游', '广东省', '东莞', '长尾'],
    ]),
    '企业信息表',
  );
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const { data } = parseAtlasWorkbook(buffer, '储能产业', '分层.xlsx');
  const tiers = Object.fromEntries(data.companies.map((c) => [c.name, c.tier || '']));

  assert.equal(tiers['甲公司'], 'leader');
  assert.equal(tiers['乙公司'], 'core');
  assert.equal(tiers['丙公司'], '', '未评级不应被误判为长尾');
  assert.equal(tiers['丁公司'], 'tail');
});

test('算力表口径：「客户分层」「上市标识」也要能解析（曾整列漏读，图谱显示头部 0）', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      [
        '所属产业链',
        '企业名称',
        '统一社会信用代码',
        '一级环节',
        '二级环节',
        '省',
        '市',
        '上市标识',
        '客户分层',
      ],
      [
        '算力产业链',
        '甲公司',
        '91310000MA1FL12345',
        '算力设备与网络',
        '交换机与网络设备',
        '广东省',
        '深圳',
        '是',
        '头部',
      ],
      [
        '算力产业链',
        '乙公司',
        '91440300MA5FL67890',
        '算力设备与网络',
        'AI服务器整机',
        '广东省',
        '深圳',
        '否',
        '腰部',
      ],
      [
        '算力产业链',
        '丙公司',
        '91440300MA5FL67891',
        '算力设备与网络',
        'AI服务器整机',
        '广东省',
        '深圳',
        '否',
        '尾部',
      ],
    ]),
    '企业信息表',
  );
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const { data } = parseAtlasWorkbook(buffer, '算力产业', '算力_企业信息表.xlsx');
  const byName = Object.fromEntries(data.companies.map((c) => [c.name, c]));

  assert.equal(byName['甲公司'].tier, 'leader');
  assert.equal(byName['乙公司'].tier, 'core');
  assert.equal(byName['丙公司'].tier, 'tail');
  assert.equal(byName['甲公司'].companyType, 'listed');
  assert.ok(byName['甲公司'].tags.includes('上市企业'));
  assert.equal(byName['乙公司'].companyType, 'ordinary');
});

test('关系表单独解析：允许没有企业表，且关系不被整批丢弃（逐文件落库用）', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '客户名称', '合作金额(万元)'],
      ['甲公司', '乙公司', 1200],
    ]),
    '客户',
  );
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });

  assert.throws(
    () => parseAtlasUploads([{ name: '关系表.xlsx', buffer }], '储能产业'),
    /企业信息表/,
    '多文件合并口径下缺企业表仍应报错',
  );

  const parsed = parseAtlasUploads([{ name: '关系表.xlsx', buffer }], '储能产业', {
    allowEmptyCompanies: true,
  });
  assert.equal(parsed.data.companies.length, 0);
  assert.equal(parsed.data.relations.length, 1, '纯关系表单独解析时关系必须保留');
  assert.equal(parsed.data.relations[0].from, '甲公司');
  assert.equal(parsed.data.relations[0].to, '乙公司');
});

function skeletonUpload(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([['行业', '序号', '一级环节', '二级环节'], ...rows]),
    'Sheet1',
  );
  return {
    name: '算力_产业链骨架_20261201.xlsx',
    buffer: XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }),
  };
}

function companyUpload(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([['企业名称', '一级环节', '二级环节', '省', '市'], ...rows]),
    '企业信息',
  );
  return {
    name: '算力_企业信息表.xlsx',
    buffer: XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }),
  };
}

test('产业链骨架表：按序号解析出一级环节顺序，不产出企业', () => {
  const parsed = parseAtlasUploads(
    [
      skeletonUpload([
        ['算力', '3', '算力基础设施'],
        ['算力', '1', '算力芯片与核心器件'],
        ['算力', '4', '算力服务与运营'],
        ['算力', '2', '算力设备与网络'],
      ]),
    ],
    '算力产业',
    { allowEmptyCompanies: true },
  );

  assert.deepEqual(parsed.chainOrder, [
    '算力芯片与核心器件',
    '算力设备与网络',
    '算力基础设施',
    '算力服务与运营',
  ]);
  assert.equal(parsed.data.companies.length, 0);
  assert.deepEqual(
    parsed.data.levels.map((level) => level.label),
    parsed.chainOrder,
    '只有骨架表时也带出环节清单（计数为 0）',
  );
  assert.ok(
    parsed.recognized[0].includes('产业链骨架'),
    '文件识别结果里要标明是骨架表，管理员才看得出它被认出来了',
  );
});

test('骨架表序号决定一级环节顺序：企业表里的行序被覆盖，颜色跟随环节', () => {
  const companyPart = parseAtlasUploads(
    [
      companyUpload([
        ['甲公司', '算力服务与运营', '算力租赁', '北京市', '北京市'],
        ['乙公司', '算力芯片与核心硬件', 'GPU', '上海市', '上海市'],
        ['丙公司', '算力基础设施', '智算中心', '广东省', '深圳市'],
        ['丁公司', '算力设备与网络', '交换机', '江苏省', '苏州市'],
        ['戊公司', '算力配套服务', '运维', '浙江省', '杭州市'],
      ]),
    ],
    '算力产业',
  );
  // 骨架表第 4 项写的是「算力芯片与核心器件」，企业表里叫「……核心硬件」，
  // 名称相近要认成同一个环节（顺序对得上），而不是当成两个环节。
  const skeletonPart = parseAtlasUploads(
    [
      skeletonUpload([
        ['算力', '1', '算力芯片与核心器件'],
        ['算力', '2', '算力设备与网络'],
        ['算力', '3', '算力基础设施'],
        ['算力', '4', '算力服务与运营'],
      ]),
    ],
    '算力产业',
    { allowEmptyCompanies: true },
  );

  const merged = mergeAtlasPayloads([companyPart, skeletonPart], '算力产业', [
    '算力_企业信息表.xlsx',
    '算力_产业链骨架_20261201.xlsx',
  ]);
  assert.deepEqual(
    merged.data.levels.map((level) => level.label),
    ['算力芯片与核心硬件', '算力设备与网络', '算力基础设施', '算力服务与运营', '算力配套服务'],
    '按骨架序号排序，骨架里没有的环节排最后',
  );
  assert.deepEqual(
    merged.data.atlasPalette.map((group) => group.label),
    merged.data.levels.map((level) => level.label),
    '调色板顺序与一级环节保持一致',
  );
  assert.deepEqual(
    merged.data.atlasPalette.map((group) => group.code),
    ['01', '02', '03', '04', '05'],
    '编号按新顺序重排',
  );
});

test('骨架表二级环节：企业表的乱序按骨架行序重排，名称近似项也能对上', () => {
  const skeletonPart = parseAtlasUploads(
    [
      skeletonUpload([
        ['算力', '3', '算力芯片与核心器件', '先进封装与测试'],
        ['算力', '1', '算力芯片与核心器件', 'AI芯片与加速卡'],
        ['算力', '7', '算力设备与网络', 'AI服务器整机'],
        ['算力', '2', '算力芯片与核心器件', 'PCB与覆铜版'],
        ['算力', '6', '算力设备与网络', '光模块与CPO'],
        ['算力', '8', '算力设备与网络', '电源与供配电'],
        ['算力', '5', '算力芯片与核心器件', '光芯片与光器件'],
      ]),
    ],
    '算力产业',
    { allowEmptyCompanies: true },
  );
  assert.deepEqual(skeletonPart.chainSectors, {
    算力芯片与核心器件: ['AI芯片与加速卡', 'PCB与覆铜版', '先进封装与测试', '光芯片与光器件'],
    算力设备与网络: ['光模块与CPO', 'AI服务器整机', '电源与供配电'],
  });
  assert.deepEqual(
    skeletonPart.data.atlasPalette[0].sectors,
    ['AI芯片与加速卡', 'PCB与覆铜版', '先进封装与测试', '光芯片与光器件'],
    '只上传骨架表时调色板也带出二级环节',
  );

  const companyPart = parseAtlasUploads(
    [
      companyUpload([
        ['甲公司', '算力芯片与核心硬件', '光芯片与光器件', '北京市', '北京市'],
        ['乙公司', '算力芯片与核心硬件', 'PCB与载板', '上海市', '上海市'],
        ['丙公司', '算力芯片与核心硬件', '先进封装与测试', '广东省', '深圳市'],
        ['丁公司', '算力芯片与核心硬件', 'AI芯片与加速卡', '江苏省', '苏州市'],
        ['戊公司', '算力设备与网络', '电源与铜连接', '浙江省', '杭州市'],
        ['己公司', '算力设备与网络', 'AI服务器整机', '安徽省', '合肥市'],
        ['庚公司', '算力设备与网络', '光模块与CPO', '四川省', '成都市'],
      ]),
    ],
    '算力产业',
  );
  const merged = mergeAtlasPayloads([companyPart, skeletonPart], '算力产业', [
    '算力_企业信息表.xlsx',
    '算力_产业链骨架_20261201.xlsx',
  ]);
  assert.deepEqual(merged.data.atlasPalette[0].sectors, [
    'AI芯片与加速卡',
    'PCB与载板',
    '先进封装与测试',
    '光芯片与光器件',
  ]);
  assert.deepEqual(
    merged.data.atlasPalette[1].sectors,
    ['光模块与CPO', 'AI服务器整机', '电源与铜连接'],
    '「电源与铜连接」对上骨架表的「电源与供配电」，按序号排到最后',
  );
  assert.deepEqual(merged.data.atlasPalette[0].atlas.sectors, merged.data.atlasPalette[0].sectors);
  assert.deepEqual(merged.data.chainSectors, skeletonPart.chainSectors);
});

test('多文件合并：企业去重 + 关系只保留两端在链（与整批解析口径一致）', () => {
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '主要环节', '全部环节', '省', '市'],
      ['甲公司', '电芯', '电芯', '江苏省', '苏州市'],
      ['乙公司', '电芯', '电芯', '广东省', '深圳市'],
      ['丙公司', 'PCS', 'PCS', '广东省', '深圳市'],
      ['甲公司', '电芯', '电芯', '江苏省', '苏州市'],
    ]),
    '企业信息',
  );
  const relationBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    relationBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '客户名称'],
      ['甲公司', '乙公司'],
      ['甲公司', '链外公司'],
    ]),
    '客户',
  );
  const companyPart = parseAtlasUploads(
    [
      {
        name: '企业信息表.xlsx',
        buffer: XLSX.write(companyBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const relationPart = parseAtlasUploads(
    [
      {
        name: '关系表.xlsx',
        buffer: XLSX.write(relationBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );

  assert.equal(companyPart.data.companies.length, 3, '同一文件内重复企业按名称去重');
  assert.equal(relationPart.data.relations.length, 2, '纯关系表单独解析先全部保留');

  const merged = mergeAtlasPayloads([companyPart, relationPart], '储能产业', [
    '企业信息表.xlsx',
    '关系表.xlsx',
  ]);
  assert.equal(merged.data.companies.length, 3);
  assert.equal(merged.data.relations.length, 1, '两端都在企业表的关系才上图');
  assert.equal(merged.data.relations[0].from, '甲公司');
  assert.equal(merged.data.relations[0].to, '乙公司');
  assert.equal(merged.summary.relationCount, 1);
});

test('落库口径：keepAllRelations 保留链外对端的关系（后端按需展开）', () => {
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '一级环节', '二级环节', '省', '市'],
      ['甲公司', '电芯', '电芯', '江苏省', '苏州市'],
      ['乙公司', '电芯', '电芯', '广东省', '深圳市'],
    ]),
    '企业信息',
  );
  const relationBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    relationBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '客户名称'],
      ['甲公司', '乙公司'],
      ['甲公司', '链外公司'],
    ]),
    '客户',
  );
  const companyPart = parseAtlasUploads(
    [
      {
        name: '企业信息表.xlsx',
        buffer: XLSX.write(companyBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const relationPart = parseAtlasUploads(
    [
      {
        name: '关系表.xlsx',
        buffer: XLSX.write(relationBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const parts = [companyPart, relationPart];
  const labels = ['企业信息表.xlsx', '关系表.xlsx'];

  const display = mergeAtlasPayloads(parts, '储能产业', labels);
  assert.equal(display.data.relations.length, 1, '展示口径只留两端在链');

  const stored = mergeAtlasPayloads(parts, '储能产业', labels, { keepAllRelations: true });
  assert.equal(stored.data.relations.length, 2, '落库口径保留链外对端，供选中企业时展开');
  assert.ok(
    stored.data.relations.some((relation) => relation.to === '链外公司'),
    '链外对端不应在落库时被裁掉',
  );
});

test('本地缓存裁剪：只存两端在链的供销关系，避免大表撑爆 localStorage', () => {
  installMockStorage();
  const data = {
    industry: '储能产业',
    companies: [
      {
        id: 'cp-1',
        name: '甲公司',
        chain: '电芯',
        level2: ['电芯'],
        tags: [],
        classifications: [],
      },
      {
        id: 'cp-2',
        name: '乙公司',
        chain: '电芯',
        level2: ['电芯'],
        tags: [],
        classifications: [],
      },
    ],
    relations: [
      { from: '甲公司', to: '乙公司', relationType: '客户' },
      { from: '甲公司', to: '丙公司', relationType: '客户' },
      { from: '甲公司', to: '乙公司', relationType: '股东' },
      { from: '乙公司', to: '甲公司', relationType: '供应商' },
    ],
  };
  const saved = saveAtlasOverride('储能产业', { fileName: 'a.xlsx', data });
  const relations = saved.data.relations;
  assert.equal(relations.length, 2, '链外关系与非供销关系不进本地缓存');
  assert.deepEqual(
    relations.map((relation) => `${relation.f}-${relation.t}-${relation.y}`),
    ['甲公司-乙公司-客户', '乙公司-甲公司-供应商'],
  );
  clearAtlasOverride('储能产业');
});

test('股东批量索引：与逐企业扫描结果一致', () => {
  const relations = [
    { from: '甲投资', to: '甲公司', relationType: '股东', sharePct: '30' },
    { from: '乙投资', to: '甲公司', relationType: '股东', sharePct: '55' },
    { from: '丙投资', to: '乙公司', relationType: '股东', sharePct: '10' },
    { from: '甲公司', to: '乙公司', relationType: '客户' },
  ];
  const data = {
    companies: [
      { id: 'cp-1', name: '甲公司' },
      { id: 'cp-2', name: '乙公司' },
    ],
    relations,
  };
  const enriched = attachTopShareholders(data);
  assert.deepEqual(
    enriched.companies[0].topShareholders.map((item) => item.name),
    ['乙投资', '甲投资'],
    '按持股比例降序',
  );
  assert.deepEqual(
    enriched.companies[1].topShareholders.map((item) => item.name),
    ['丙投资'],
  );
  assert.equal(enriched.companies[0].topShareholders.length, 2, '供销关系不算股东');
});

test('环节口径：同时存在新旧列时，一级 / 二级环节以「一级环节」「二级环节」为准', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '主要环节', '全部环节', '一级环节', '二级环节', '省', '市'],
      [
        '甲公司',
        '矿产资源与化工原料',
        '矿产资源与化工原料；回收与循环利用',
        '资源与材料',
        '矿产资源与加工材料',
        '江苏省',
        '苏州市',
      ],
      [
        '乙公司',
        '储能电池本体',
        '储能电池本体',
        '电池与核心部件',
        '储能电芯制造',
        '广东省',
        '深圳市',
      ],
    ]),
    'Sheet1',
  );
  const parsed = parseAtlasUploads(
    [{ name: '企业信息.xlsx', buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }) }],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const data = parsed.data;
  assert.deepEqual(
    data.levels.map((level) => level.label),
    ['资源与材料', '电池与核心部件'],
    '一级环节取「一级环节」列，不再取「主要环节」',
  );
  assert.deepEqual(data.companies[0].level2, ['矿产资源与加工材料']);
  assert.deepEqual(data.companies[1].level2, ['储能电芯制造']);
  assert.equal(data.companies[0].sector, '矿产资源与加工材料');
  assert.deepEqual(
    data.companies[0].classifications.map((entry) => `${entry.chain}/${entry.sector}`),
    ['资源与材料/矿产资源与加工材料'],
  );
});

test('环节口径：老模板没有一级 / 二级环节列时回退到「主要环节」「全部环节」', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '主要环节', '全部环节'],
      ['甲公司', '矿产资源与化工原料', '矿产资源与化工原料；回收与循环利用'],
    ]),
    'Sheet1',
  );
  const parsed = parseAtlasUploads(
    [{ name: '老模板.xlsx', buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }) }],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const company = parsed.data.companies[0];
  assert.equal(company.chain, '矿产资源与化工原料');
  assert.deepEqual(company.level2, ['矿产资源与化工原料', '回收与循环利用']);
});

test('资本市场波动表：解析为事件并按信用代码挂到企业', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      [
        '序号',
        '交易所',
        '资本波动类型',
        '证券代码',
        '工商全称',
        '统一社会信用代码',
        '拟融资金额(亿元)',
        '受理日期',
        '一级环节',
        '二级环节',
        '分层',
      ],
      [
        '1',
        '上交所',
        'IPO',
        '',
        '甲公司',
        '91310000AAAA1111X',
        '27.8062',
        '2026-05-15',
        '资源与材料',
        '矿产资源与加工材料',
        '腰部',
      ],
      [
        '2',
        '深交所',
        '再融资',
        '',
        '甲公司',
        '91310000AAAA1111X',
        '3.0000',
        '2026-09-15',
        '资源与材料',
        '矿产资源与加工材料',
        '腰部',
      ],
      [
        '3',
        '北交所',
        '并购重组',
        '875029',
        '乙公司',
        '91310000BBBB2222Y',
        '0',
        '2026-06-25',
        '核心装备',
        '智能制造装备',
        '尾部',
      ],
    ]),
    '储能资本波动',
  );
  const parsed = parseAtlasUploads(
    [
      {
        name: '储能_资本市场波动_20261127.xlsx',
        buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  assert.equal(parsed.data.capitalEvents.length, 3);
  assert.equal(parsed.summary.capitalCount, 3);
  assert.equal(parsed.summary.companyCount, 0, '资本表不算企业信息表');
  assert.equal(parsed.data.capitalEvents[0].amount, '27.8062');
  assert.equal(parsed.data.capitalEvents[2].amount, '', '0 元并购重组不显示金额');
  assert.match(parsed.recognized[0], /资本市场波动表/);
});

test('资本市场波动表单独上传后与关系表合并：事件挂到合并后的企业上', () => {
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '分层'],
      ['甲公司', '91310000AAAA1111X', '资源与材料', '矿产资源与加工材料', '腰部'],
      ['乙公司', '91310000BBBB2222Y', '核心装备', '智能制造装备', '尾部'],
    ]),
    'Sheet1',
  );
  const capitalBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    capitalBook,
    XLSX.utils.aoa_to_sheet([
      ['交易所', '资本波动类型', '工商全称', '统一社会信用代码', '拟融资金额(亿元)', '受理日期'],
      ['上交所', 'IPO', '甲公司', '91310000AAAA1111X', '27.8062', '2026-05-15'],
      ['深交所', '再融资', '甲公司', '91310000AAAA1111X', '3', '2026-09-15'],
      ['上交所', '再融资', '乙公司', '91310000BBBB2222Y', '8', '2026-04-07'],
      ['上交所', '再融资', '链外公司', '91310000CCCC3333Z', '5', '2026-04-07'],
    ]),
    '储能资本波动',
  );

  const companyPart = parseAtlasUploads(
    [
      {
        name: '企业信息表.xlsx',
        buffer: XLSX.write(companyBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const capitalPart = parseAtlasUploads(
    [
      {
        name: '资本市场波动.xlsx',
        buffer: XLSX.write(capitalBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );

  const merged = mergeAtlasPayloads([companyPart, capitalPart], '储能产业', [
    '企业信息表.xlsx',
    '资本市场波动.xlsx',
  ]);
  const jia = merged.companies.find((company) => company.name === '甲公司');
  assert.equal(jia.capitalEvents.length, 2);
  assert.deepEqual(
    jia.capitalEvents.map((event) => event.type),
    ['再融资', 'IPO'],
    '同企业多条事件按受理日期倒序',
  );
  const yi = merged.companies.find((company) => company.name === '乙公司');
  assert.equal(yi.capitalEvents.length, 1);
  assert.equal(merged.data.capitalEvents.length, 4, '链外事件保留在数据源，只是不挂企业');
  assert.equal(merged.data.counts.capitalEventCount, 4);
});

test('项目信息表：解析为项目事件并按工商全称挂到企业', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['工商全称', '统一社会信用代码', '项目类型', '项目名称', '项目开始时间（关键时间）', '备注'],
      [
        '丙公司',
        '91620981MAC7YBXHX4',
        '国家级',
        '山东省肥城市300MW/1800MWh压缩空气储能示范项目',
        '2024-01-17',
        '示范项目',
      ],
      ['丙公司', '', '省级', '江苏省储能调峰项目', '2025-06-30', ''],
      ['丁公司', '', '专项项目', '浙江省用户侧储能项目', '2026-03-15', ''],
    ]),
    '项目信息',
  );
  const parsed = parseAtlasUploads(
    [
      {
        name: '储能_项目信息表_20261127.xlsx',
        buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  assert.equal(parsed.data.projectEvents.length, 3, '项目表不算企业信息表');
  assert.equal(parsed.summary.projectCount, 3);
  assert.equal(parsed.summary.companyCount, 0);
  assert.equal(parsed.data.capitalEvents.length, 0, '不能被误判为资本市场波动表');
  assert.match(parsed.recognized[0], /项目信息表/);
  const event = parsed.data.projectEvents[0];
  assert.equal(event.type, '国家级');
  assert.equal(event.projectName, '山东省肥城市300MW/1800MWh压缩空气储能示范项目');
  assert.equal(event.startedAt, '2024-01-17');
  assert.equal(event.note, '示范项目');
});

test('项目信息表与企业信息表合并：多个项目按开始时间倒序挂到企业', () => {
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '分层'],
      ['丙公司', '91620981MAC7YBXHX4', '系统集成与工程建设', '储能系统集成', '腰部'],
      ['丁公司', '91330000DDDD4444W', '应用与运营', '电网侧储能', '龙头'],
    ]),
    'Sheet1',
  );
  const projectBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    projectBook,
    XLSX.utils.aoa_to_sheet([
      ['工商全称', '统一社会信用代码', '项目类型', '项目名称', '项目开始时间（关键时间）'],
      ['丙公司', '91620981MAC7YBXHX4', '国家级', '压缩空气储能示范项目', '2024-01-17'],
      ['丙公司', '', '省级', '储能调峰项目', '2025-06-30'],
      ['丁公司', '91330000DDDD4444W', '专项项目', '用户侧储能项目', '2026-03-15'],
      ['链外公司', '91310000EEEE5555V', '国家级', '链外储能项目', '2024-05-01'],
    ]),
    '项目信息',
  );

  const companyPart = parseAtlasUploads(
    [
      {
        name: '企业信息表.xlsx',
        buffer: XLSX.write(companyBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const projectPart = parseAtlasUploads(
    [
      {
        name: '项目信息表.xlsx',
        buffer: XLSX.write(projectBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const merged = mergeAtlasPayloads([companyPart, projectPart], '储能产业', [
    '企业信息表.xlsx',
    '项目信息表.xlsx',
  ]);
  const bing = merged.companies.find((company) => company.name === '丙公司');
  assert.equal(bing.projectEvents.length, 2);
  assert.deepEqual(
    bing.projectEvents.map((event) => event.startedAt),
    ['2025-06-30', '2024-01-17'],
    '同企业多个项目按开始时间倒序',
  );
  const ding = merged.companies.find((company) => company.name === '丁公司');
  assert.equal(ding.projectEvents.length, 1);
  assert.equal(merged.data.projectEvents.length, 4, '链外项目保留在数据源，只是不挂企业');
  assert.equal(merged.data.counts.projectEventCount, 4);
});

test('项目信息表：日期单元格（1/17/24 这类短日期）归一为 ISO', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['工商全称', '统一社会信用代码', '项目类型', '项目名称', '项目开始时间（关键时间）', '备注'],
      ['戊公司', '', '国家级', '某储能示范项目', new Date(Date.UTC(2024, 0, 17)), ''],
    ]),
    'Sheet1',
  );
  const parsed = parseAtlasUploads(
    [
      {
        name: '储能_项目信息表_20261204.xlsx',
        buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const event = parsed.data.projectEvents[0];
  assert.equal(event.startedAt, '2024-01-17', '日期单元格不能原样显示成 1/17/24');
});

test('企业信息表「上市」列：是 / 否 与其他写法统一归一为上市标记', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '上市', '分层'],
      ['甲公司', '91310000AAAA1111X', '资源与材料', '锂矿', '是', '龙头'],
      ['乙公司', '91310000BBBB2222Y', '资源与材料', '锂矿', '否', '腰部'],
      ['丙公司', '91310000CCCC3333Z', '资源与材料', '锂矿', '上市公司', '腰部'],
      ['丁公司', '91310000DDDD4444W', '资源与材料', '锂矿', 'A股', '长尾'],
      ['戊公司', '91310000EEEE5555V', '资源与材料', '锂矿', '未上市', '长尾'],
      ['己公司', '91310000FFFF6666U', '资源与材料', '锂矿', '', '长尾'],
    ]),
    '企业信息',
  );
  const parsed = parseAtlasUploads(
    [{ name: '企业信息表.xlsx', buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }) }],
    '储能产业',
  );
  const byName = new Map(parsed.data.companies.map((company) => [company.name, company]));
  const listedFlags = ['甲公司', '乙公司', '丙公司', '丁公司', '戊公司', '己公司'].map((name) =>
    (byName.get(name).tags || []).includes('上市企业'),
  );
  assert.deepEqual(listedFlags, [true, false, true, true, false, false]);
  assert.equal(byName.get('甲公司').companyType, 'listed');
  assert.equal(byName.get('乙公司').companyType, 'ordinary');
  assert.equal(parsed.summary.listedCount, 3);
});

test('企业营销信息表：解析为营销记录并挂到企业（含中收与各级别）', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      [
        '序号',
        '企业名称',
        '统一社会信用代码',
        '已营销',
        '已开户',
        '已存款',
        '存款级别',
        '已贷款',
        '贷款级别',
        '存在中收',
        '中收级别',
      ],
      ['1', '甲公司', '91310000AAAA1111X', '是', '是', '是', 'C', '否', '', '是', 'D'],
      ['2', '乙公司', '91310000BBBB2222Y', '是', '是', '否', '', '否', '', '否', ''],
    ]),
    'Sheet1',
  );
  const parsed = parseAtlasUploads(
    [
      {
        name: '储能_企业营销信息表_20261127.xlsx',
        buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  assert.equal(parsed.summary.companyCount, 0, '营销表不算企业信息表');
  assert.equal(parsed.data.marketingRecords.length, 2);
  assert.equal(parsed.summary.marketingCount, 2);
  assert.match(parsed.recognized[0], /企业营销信息表/);
  const first = parsed.data.marketingRecords[0];
  assert.equal(first.marketed, true);
  assert.equal(first.deposit, true);
  assert.equal(first.depositLevel, 'C');
  assert.equal(first.loan, false);
  assert.equal(first.fee, true);
  assert.equal(first.feeLevel, 'D');
});

test('企业营销信息表：营销中 / 有存款 / 有贷款 / 存款档位 / 重点结算产品类型 都能识别', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      [
        '序号',
        '企业名称',
        '统一社会信用代码',
        '营销中',
        '已开户',
        '有存款',
        '存款档位',
        '有贷款',
        '贷款档位',
        '重点结算产品类型',
      ],
      [
        '1',
        '中兴通讯股份有限公司',
        '9144030027939873X7',
        '是',
        '是',
        '是',
        'C',
        '是',
        'B',
        '云跨行',
      ],
      [
        '2',
        '武汉长江计算科技有限公司',
        '91420100MA49G4LC2U',
        '是',
        '是',
        '是',
        'B',
        '否',
        '',
        '无',
      ],
    ]),
    'Sheet1',
  );
  const parsed = parseAtlasUploads(
    [
      {
        name: '算力_企业营销信息表_20261201.xlsx',
        buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '算力产业',
    { allowEmptyCompanies: true },
  );
  assert.equal(parsed.data.marketingRecords.length, 2);
  assert.match(parsed.recognized[0], /企业营销信息表/);
  const [first, second] = parsed.data.marketingRecords;
  assert.equal(first.marketed, true, '「营销中」等同已营销');
  assert.equal(first.deposit, true, '「有存款」等同已存款');
  assert.equal(first.depositLevel, 'C', '「存款档位」等同存款级别');
  assert.equal(first.loan, true, '「有贷款」等同已贷款');
  assert.equal(first.loanLevel, 'B', '「贷款档位」等同贷款级别');
  assert.equal(first.settlement, true, '「重点结算产品类型」填了产品即视为已结算');
  assert.equal(second.loan, false);
  assert.equal(second.settlement, false, '「无」视为未结算');

  const part = parseAtlasUploads(
    [
      companyUpload([
        ['中兴通讯股份有限公司', '算力设备与网络', '交换机与网络设备', '广东省', '深圳市'],
        ['武汉长江计算科技有限公司', '算力设备与网络', 'AI服务器整机', '湖北省', '武汉市'],
      ]),
    ],
    '算力产业',
  );
  const merged = mergeAtlasPayloads([part, parsed], '算力产业', [
    '算力_企业信息表.xlsx',
    '算力_企业营销信息表_20261201.xlsx',
  ]);
  const byName = new Map(merged.data.companies.map((company) => [company.name, company]));
  assert.equal(byName.get('中兴通讯股份有限公司').marketing.status, 'settlement');
  assert.deepEqual(byName.get('中兴通讯股份有限公司').marketing.statuses, [
    'settlement',
    'loan',
    'deposit',
    'account',
    'marketing',
  ]);
  assert.equal(byName.get('武汉长江计算科技有限公司').marketing.status, 'deposit');
});

test('营销记录与企业信息表合并：按信用代码挂 marketing 状态，中收为最高档', () => {
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '分层'],
      ['甲公司', '91310000AAAA1111X', '应用与运营', '电网侧储能', '龙头'],
      ['乙公司', '91310000BBBB2222Y', '应用与运营', '电网侧储能', '腰部'],
      ['丙公司', '91310000CCCC3333Z', '应用与运营', '电网侧储能', '腰部'],
    ]),
    '企业信息',
  );
  const marketingBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    marketingBook,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '已营销',
        '已开户',
        '已存款',
        '存款级别',
        '已贷款',
        '贷款级别',
        '存在中收',
        '中收级别',
      ],
      ['甲公司', '91310000AAAA1111X', '是', '是', '是', 'C', '否', '', '是', 'D'],
      ['乙公司', '91310000BBBB2222Y', '是', '是', '否', '', '是', 'B', '否', ''],
      ['链外公司', '91310000EEEE5555V', '是', '是', '是', 'A', '否', '', '否', ''],
    ]),
    '营销信息',
  );
  const companyPart = parseAtlasUploads(
    [
      {
        name: '企业信息表.xlsx',
        buffer: XLSX.write(companyBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const marketingPart = parseAtlasUploads(
    [
      {
        name: '企业营销信息表.xlsx',
        buffer: XLSX.write(marketingBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const merged = mergeAtlasPayloads([companyPart, marketingPart], '储能产业', [
    '企业信息表.xlsx',
    '企业营销信息表.xlsx',
  ]);
  const byName = new Map(merged.companies.map((company) => [company.name, company]));
  assert.equal(byName.get('甲公司').marketing.status, 'fee', '中收为最高档');
  assert.deepEqual(byName.get('甲公司').marketing.statuses, [
    'fee',
    'deposit',
    'account',
    'marketing',
  ]);
  assert.equal(byName.get('甲公司').marketing.depositLevel, 'C');
  assert.equal(byName.get('甲公司').marketing.feeLevel, 'D');
  assert.equal(byName.get('乙公司').marketing.status, 'loan');
  assert.equal(byName.get('乙公司').marketing.loanLevel, 'B');
  assert.equal(byName.get('丙公司').marketing, undefined, '表里没有的企业不挂营销状态');
  assert.equal(merged.data.marketingRecords.length, 3, '链外记录保留在数据源');
  assert.equal(merged.data.counts.marketingCompanyCount, 2);
});

test('企业营销信息表：补上「有重点产品结算」列后自动解析成 settlement 档', () => {
  const marketingBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    marketingBook,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '已营销',
        '已开户',
        '已存款',
        '已贷款',
        '存在中收',
        '有重点产品结算',
        '重点产品结算级别',
      ],
      // 有结算 → 最高档 settlement
      ['甲公司', '91310000AAAA1111X', '是', '是', '是', '是', '是', '是', 'B'],
      // 明确写「否」→ 不达成
      ['乙公司', '91310000BBBB2222Y', '是', '是', '否', '否', '否', '否', ''],
      // 没有该列内容（空）→ 不达成，也不影响原有最高档
      ['丙公司', '91310000CCCC3333Z', '是', '是', '否', '否', '是', '', ''],
    ]),
    '营销信息',
  );
  const parsed = parseAtlasUploads(
    [
      {
        name: '企业营销信息表.xlsx',
        buffer: XLSX.write(marketingBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '储能产业',
    { allowEmptyCompanies: true },
  );
  const byName = new Map(parsed.data.marketingRecords.map((record) => [record.name, record]));
  assert.equal(byName.get('甲公司').settlement, true);
  assert.equal(byName.get('甲公司').settlementLevel, 'B');
  assert.equal(byName.get('乙公司').settlement, false);
  assert.equal(byName.get('丙公司').settlement, false);
  // 记录挂到企业后的营销状态：甲公司 settlement 最高，丙公司回落到 fee
  const states = parsed.data.marketingRecords.map((record) => buildMarketingState(record));
  assert.equal(states[0].status, 'settlement');
  assert.equal(states[2].status, 'fee');
});

test('企业营销信息表：「营销日志」挂到企业对象，占位符按空、随本地缓存保留', () => {
  installMockStorage();
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '省', '市', '上市标识', '关键技术'],
      [
        '甲公司',
        '91310000AAAA1111X',
        '算力设备与网络',
        '交换机与网络设备',
        '上海市',
        '上海市',
        '否',
        '',
      ],
      [
        '乙公司',
        '91310000BBBB2222Y',
        '算力设备与网络',
        '交换机与网络设备',
        '上海市',
        '上海市',
        '否',
        '',
      ],
    ]),
    '企业信息表',
  );
  const marketingBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    marketingBook,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '营销中',
        '已开户',
        '有存款',
        '有贷款',
        '重点结算产品类型',
        '营销日志',
      ],
      // Excel 单元格内换行 → 详情卡按多行展示
      [
        '甲公司',
        '91310000AAAA1111X',
        '是',
        '是',
        '是',
        '是',
        '云跨行',
        '2022年7月首次拜访\n2022年10月开户',
      ],
      // 「无」是占位符，按空处理，避免详情卡出现一行「无」
      ['乙公司', '91310000BBBB2222Y', '是', '否', '否', '否', '无', '无'],
    ]),
    '营销信息',
  );
  const companyPart = parseAtlasUploads(
    [
      {
        name: '企业信息表.xlsx',
        buffer: XLSX.write(companyBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '算力产业',
    { allowEmptyCompanies: true },
  );
  const marketingPart = parseAtlasUploads(
    [
      {
        name: '企业营销信息表.xlsx',
        buffer: XLSX.write(marketingBook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '算力产业',
    { allowEmptyCompanies: true },
  );
  const merged = mergeAtlasPayloads([companyPart, marketingPart], '算力产业', [
    '企业信息表.xlsx',
    '企业营销信息表.xlsx',
  ]);
  const byName = new Map(merged.companies.map((company) => [company.name, company]));
  assert.equal(byName.get('甲公司').marketing.log, '2022年7月首次拜访\n2022年10月开户');
  assert.equal(byName.get('乙公司').marketing.log, '');
  // 详情卡直接读 profile.log（一段原文，不再拆成事件）
  assert.equal(
    marketingProfileFromState(byName.get('甲公司').marketing).log,
    '2022年7月首次拜访\n2022年10月开户',
  );
  // 营销状态随企业对象进本地缓存（m 字段），刷新后日志仍在
  saveAtlasOverride('算力产业', { fileName: '算力_营销信息表.xlsx', data: merged.data });
  const restored = readAtlasOverride('算力产业');
  assert.equal(restored.data.companies[0].marketing.log, '2022年7月首次拜访\n2022年10月开户');
});

test('企业资质列：7 个「（是/否）」列解析为 company.qualifications', () => {
  const { data, summary } = parseAtlasUploads(templateUploads(), '储能产业');
  const [first, second] = data.companies;
  assert.deepEqual(first.qualifications, { highTech: true, littleGiant: true });
  assert.deepEqual(second.qualifications, {
    techSme: true,
    srdiSme: true,
    innovativeSme: true,
  });
  assert.equal(data.counts.qualificationCounts.highTech, 1);
  assert.equal(data.counts.qualificationCounts.innovativeSme, 1);
  assert.equal(data.counts.qualifiedCompanyCount, 2);
  assert.deepEqual(summary.qualificationCounts, data.counts.qualificationCounts);
});

test('企业资质列：表头多括号 / 是（有效期）写法都能识别', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '一级环节',
        '二级环节',
        '高新技术企业（是/否）',
        '科技型中小企业（是/否）',
        '专精特新小巨人企业（是/否）',
        '专精特新中小企业（是/否））',
        '国家技术创新示范企业（是/否）',
        '国家级制造业单项冠军企业（是/否）',
        '创新型中小企业（是/否）',
      ],
      [
        '甲企业',
        '91310000AAAA1111X',
        '应用与运营',
        '电网侧储能',
        '是（有效期至 2027 年）',
        '否',
        '是',
        '是',
        '否',
        '否',
        '',
      ],
      [
        '乙企业',
        '91310000BBBB2222Y',
        '应用与运营',
        '电网侧储能',
        '否',
        '否',
        '否',
        '否',
        '否',
        '是',
        '否',
      ],
    ]),
    '企业信息',
  );
  const { data } = parseAtlasUploads(
    [{ name: '企业信息表.xlsx', buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }) }],
    '储能产业',
  );
  const byName = new Map(data.companies.map((company) => [company.name, company]));
  assert.deepEqual(byName.get('甲企业').qualifications, {
    highTech: true,
    littleGiant: true,
    srdiSme: true,
  });
  assert.deepEqual(byName.get('乙企业').qualifications, { manufacturingChampion: true });
});

test('企业资质列：基础信息表新版「…标识」列也能解析为 company.qualifications', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '一级环节',
        '二级环节',
        '高新技术企业标识',
        '科技型中小企业标识',
        '专精特新小巨人企业标识',
        '专精特新中小企业标识',
        '国家技术创新示范企业标识',
        '国家级制造业单项冠军企业标识',
        '创新型中小企业标识',
        '是否企业标识',
      ],
      [
        '甲企业',
        '91310000AAAA1111X',
        '应用与运营',
        '电网侧储能',
        '是',
        '否',
        '是',
        '否',
        '否',
        '否',
        '是',
        '否',
      ],
    ]),
    '企业信息',
  );
  const { data } = parseAtlasUploads(
    [{ name: '企业信息表.xlsx', buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }) }],
    '储能产业',
  );
  assert.deepEqual(data.companies[0].qualifications, {
    highTech: true,
    littleGiant: true,
    innovativeSme: true,
  });
});

test('企业资质列：全部为否时不写 qualifications 字段（控制落库体积）', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '一级环节', '二级环节', '高新技术企业（是/否）'],
      ['丙企业', '应用与运营', '电网侧储能', '否'],
    ]),
    '企业信息',
  );
  const { data } = parseAtlasUploads(
    [{ name: '企业信息表.xlsx', buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }) }],
    '储能产业',
  );
  assert.equal(data.companies[0].qualifications, undefined);
  assert.equal(data.counts.qualifiedCompanyCount, 0);
});

// ---- 三级环节（集成电路专有）----

function tertiaryCompanyUpload(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '一级环节', '二级环节', '三级环节', '省', '市'],
      ...rows,
    ]),
    '企业信息',
  );
  return {
    name: '集成电路_企业信息表.xlsx',
    buffer: XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }),
  };
}

function tertiarySkeletonUpload(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([['行业', '序号', '一级环节', '二级环节', '三级环节'], ...rows]),
    'Sheet1',
  );
  return {
    name: '集成电路_产业链骨架.xlsx',
    buffer: XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }),
  };
}

test('三级环节：企业优先挂三级，没填三级的才回落到二级', () => {
  const parsed = parseAtlasUploads(
    [
      tertiaryCompanyUpload([
        ['甲企业', '集成电路设计', '数字电路芯片', '片上系统（SoC）', '上海市', '上海市'],
        ['乙企业', '集成电路设计', '数字电路芯片', '', '上海市', '上海市'],
        // 环节名本身带斜杠（配套/外围环节）：不能当成多值拆开。
        ['丙企业', '集成电路材料', '配套/外围环节', '元器件/芯片分销', '广东省', '深圳市'],
      ]),
    ],
    '集成电路',
    { allowEmptyCompanies: true },
  );
  const byName = new Map(parsed.data.companies.map((company) => [company.name, company]));

  const first = byName.get('甲企业');
  assert.deepEqual(first.level2, ['数字电路芯片']);
  assert.deepEqual(first.level3, ['片上系统（SoC）']);
  assert.equal(first.sector, '片上系统（SoC）', '归属节点是三级环节');
  assert.equal(first.secondarySector, '数字电路芯片', '二级环节单独保留');
  assert.equal(first.classifications[0].secondary, '数字电路芯片');

  const second = byName.get('乙企业');
  assert.equal(second.level3, undefined);
  assert.equal(second.sector, '数字电路芯片', '没有三级环节时挂到二级');

  const third = byName.get('丙企业');
  assert.deepEqual(third.level2, ['配套/外围环节'], '环节名里的斜杠不是分隔符');
  assert.equal(third.sector, '元器件/芯片分销');

  const group = parsed.data.atlasPalette.find((item) => item.label === '集成电路设计');
  assert.deepEqual(group.tertiarySectors, ['片上系统（SoC）']);
  assert.equal(group.sectorParents['片上系统（SoC）'], '数字电路芯片');
});

test('骨架表三级环节：图谱按「二级分组 → 三级节点」展开', () => {
  const parsed = parseAtlasUploads(
    [
      tertiarySkeletonUpload([
        ['集成电路', '1', '集成电路设计', '数字电路芯片', '片上系统（SoC）'],
        ['集成电路', '2', '集成电路设计', '数字电路芯片', '专用集成电路（ASIC）'],
        ['集成电路', '3', '集成电路设计', '模拟电路芯片', '电源管理类-非驱动IC'],
      ]),
      tertiaryCompanyUpload([
        ['甲企业', '集成电路设计', '数字电路芯片', '片上系统（SoC）', '上海市', '上海市'],
        ['乙企业', '集成电路设计', '数字电路芯片', '专用集成电路（ASIC）', '江苏省', '南京市'],
        ['丙企业', '集成电路设计', '模拟电路芯片', '电源管理类-非驱动IC', '广东省', '深圳市'],
        // 没有三级环节：直接挂在二级节点下。
        ['丁企业', '集成电路设计', '模拟电路芯片', '', '广东省', '深圳市'],
      ]),
    ],
    '集成电路',
    { allowEmptyCompanies: true },
  );
  const model = buildIndustryAtlasModel(parsed.data, '集成电路');
  assert.equal(model.hasTertiary, true);
  assert.equal(model.sectorCount, 2, '二级环节去重数量');

  const nodes = model.tertiary;
  const soc = nodes.find((node) => node.label === '片上系统（SoC）');
  assert.equal(soc.tertiaryLabel, '片上系统（SoC）');
  assert.equal(soc.secondaryLabel, '数字电路芯片', '三级节点记住自己的二级父环节');
  assert.equal(soc.primaryLabel, '集成电路设计');
  assert.equal(soc.count, 1);

  // 没有三级环节的企业落在二级节点上：secondaryLabel 为空，图谱里归到「未细分」组。
  const secondaryNode = nodes.find((node) => node.label === '模拟电路芯片');
  assert.equal(secondaryNode.tertiaryLabel, '');
  assert.equal(secondaryNode.secondaryLabel, '');
  assert.equal(secondaryNode.count, 1);
});

test('招投标信息表识别、解析与企业挂载（营销契机筛选口径）', () => {
  installMockStorage();
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      [
        '企业工商名称',
        '统一社会信用代码',
        '角色类型',
        '原始名称',
        '公告日期',
        '公告类型',
        '公告标题',
        '项目名称',
        '省份',
        '城市',
        '采购方式',
        '预算金额',
        '中标金额',
        '招标方(原文)',
        '中标方(原文)',
        '信息来源',
      ],
      [
        '甲算力科技有限公司',
        '91310000MA1K1234X1',
        '中标方',
        '甲算力',
        '2026-11-24',
        '中标结果',
        '某智算中心服务器采购中标公告',
        '某智算中心服务器采购',
        '上海市',
        '上海市',
        '公开招标',
        '',
        '1200',
        '乙数据中心有限公司',
        '甲算力科技有限公司',
        '公共资源交易平台',
      ],
      [
        '甲算力科技有限公司',
        '91310000MA1K1234X1',
        '招标方',
        '甲算力',
        '2026-10-02',
        '招标公告',
        '甲算力液冷设备采购',
        '甲算力液冷设备采购',
        '上海市',
        '上海市',
        '邀请招标',
        '800',
        '',
        '甲算力科技有限公司',
        '',
        '企业采购平台',
      ],
      [
        '丙通信股份有限公司',
        '91440300MA12345678',
        '中标方',
        '丙通信',
        '2026-09-18',
        '中标结果',
        '交换机框架采购',
        '交换机框架采购',
        '广东省',
        '深圳市',
        '集中采购',
        '',
        '350',
        '丁运营商',
        '丙通信股份有限公司',
        '运营商采购平台',
      ],
    ]),
    '最终版',
  );
  const buffer = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
  const parsed = parseAtlasUploads(
    [{ name: '算力_招投标信息表_20261207.xlsx', buffer }],
    '算力产业',
    { allowEmptyCompanies: true },
  );
  assert.match(parsed.recognized[0], /招投标信息表/);
  assert.equal(parsed.data.biddingEvents.length, 3);
  assert.equal(parsed.data.counts.biddingEventCount, 3);
  assert.equal(parsed.data.biddingEvents[0].role, '中标方');
  assert.equal(parsed.data.biddingEvents[0].projectName, '某智算中心服务器采购');
  assert.equal(parsed.data.biddingEvents[0].creditCode, '91310000MA1K1234X1');

  // 缓存往返：招投标事件仍需回挂到企业，离线刷新后筛选/统计不丢。
  const saved = saveAtlasOverride('算力产业', {
    fileName: '算力_招投标信息表_20261207.xlsx',
    data: parsed.data,
  });
  assert.equal(saved.data.biddingEvents.length, 3);
  const restored = readAtlasOverride('算力产业');
  assert.equal(restored.data.biddingEvents.length, 3);
  assert.equal(restored.data.counts.biddingCompanyCount, 0, '仅事件表时没有企业主表');
});

test('招投标事件与企业信息表合并：按信用代码挂到企业并按公告日期倒序', () => {
  const companyBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyBook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '分层', '省', '市'],
      [
        '甲算力科技有限公司',
        '91310000MA1K1234X1',
        '算力设备与网络',
        'AI服务器整机',
        '龙头',
        '上海市',
        '上海市',
      ],
      [
        '丙通信股份有限公司',
        '91440300MA12345678',
        '算力设备与网络',
        '交换机与网络设备',
        '腰部',
        '广东省',
        '深圳市',
      ],
    ]),
    'Sheet1',
  );
  const bidBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    bidBook,
    XLSX.utils.aoa_to_sheet([
      ['企业工商名称', '统一社会信用代码', '角色类型', '公告日期', '项目名称', '公告标题'],
      ['甲算力科技有限公司', '91310000MA1K1234X1', '中标方', '2026-10-02', '项目A', '公告A'],
      ['甲算力科技有限公司', '91310000MA1K1234X1', '招标方', '2026-11-24', '项目B', '公告B'],
      ['丙通信股份有限公司', '91440300MA12345678', '中标方', '2026-09-18', '项目C', '公告C'],
    ]),
    '最终版',
  );
  const parts = [companyBook, bidBook].map((book, index) =>
    parseAtlasUploads(
      [
        {
          name: index ? '算力_招投标信息表.xlsx' : '算力_企业信息表.xlsx',
          buffer: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
        },
      ],
      '算力产业',
      { allowEmptyCompanies: true },
    ),
  );
  const merged = mergeAtlasPayloads(
    parts,
    '算力产业',
    parts.map((part) => part.recognized[0]),
  );
  const jia = merged.data.companies.find((company) => company.name === '甲算力科技有限公司');
  assert.equal(jia.biddingEvents.length, 2);
  assert.deepEqual(
    jia.biddingEvents.map((event) => event.date),
    ['2026-11-24', '2026-10-02'],
    '招标公告与中标公告都算，按日期倒序',
  );
  assert.equal(merged.data.counts.biddingCompanyCount, 2);
  assert.equal(merged.summary.biddingCount, 3);
});

test('授信额度支持数值与区间：单值转万元数，区间折算万元后保留上下限', () => {
  assert.equal(parseLimitWan('8,000'), 8000);
  assert.equal(parseLimitWan('5000 万'), 5000);
  assert.equal(parseLimitWan('1亿'), 10000);
  assert.equal(parseLimitWan('0-6000'), '0-6000');
  assert.equal(parseLimitWan('5000-1亿'), '5000-10000');
  assert.equal(parseLimitWan('0–5000万元'), '0-5000');
  assert.equal(parseLimitWan('—'), null);
  assert.equal(parseLimitWan(''), null);
});

test('普惠授信额度 / 科技型企业评级两张表按企业挂载，缺失的企业不臆造数据', () => {
  const companyWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    companyWorkbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '一级环节', '二级环节', '省', '市', '分层'],
      ['甲公司', '911100000000000001', '上游', '上游材料', '北京市', '北京', '头部'],
      ['乙公司', '911100000000000002', '中游', '中游部件', '广东省', '深圳', '腰部'],
      ['丙公司', '911100000000000003', '下游', '下游整机', '江苏省', '南京', '长尾'],
    ]),
    '企业信息表',
  );
  const limitWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    limitWorkbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '对公主动授信（万）', '普惠主动授信（万）'],
      ['甲公司', '911100000000000001', '8,000', '5,000'],
      ['乙公司', '911100000000000002', '2,000', '—'],
    ]),
    '普惠授信额度',
  );
  const ratingWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    ratingWorkbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '统一社会信用代码', '科技型企业“1+N”综合评级', '科技型企业“1+N”综合评分'],
      ['甲公司', '911100000000000001', 'A', '98'],
      ['乙公司', '911100000000000002', 'B', '76.5'],
    ]),
    '科技型企业评级',
  );

  const { data, inclusiveLimits, techRatings } = parseAtlasUploads(
    [
      { name: '企业信息表.xlsx', buffer: workbookToArrayBuffer(companyWorkbook) },
      {
        name: '普惠授信额度.xlsx',
        buffer: XLSX.write(limitWorkbook, { bookType: 'xlsx', type: 'array' }),
      },
      {
        name: '科技型企业评级.xlsx',
        buffer: XLSX.write(ratingWorkbook, { bookType: 'xlsx', type: 'array' }),
      },
    ],
    '算力产业',
  );

  // 额度表同一张表里解析「对公主动授信」与「普惠主动授信」两列；
  // 单列是「—」的另一列仍有效，两列都为空才丢弃。
  assert.equal(inclusiveLimits.length, 2);
  assert.equal(inclusiveLimits[0].corporateLimitWan, 8000);
  assert.equal(inclusiveLimits[0].limitWan, 5000);
  assert.equal(inclusiveLimits[1].corporateLimitWan, 2000);
  assert.equal(inclusiveLimits[1].limitWan, undefined);
  assert.equal(techRatings.length, 2);

  const byName = Object.fromEntries(data.companies.map((item) => [item.name, item]));
  assert.equal(byName['甲公司'].corporateLimit, 8000);
  assert.equal(byName['甲公司'].inclusiveLimit, 5000);
  assert.equal(byName['甲公司'].techRating, 'A');
  assert.equal(byName['甲公司'].techRatingScore, 98);
  assert.equal(byName['乙公司'].inclusiveLimit, undefined, '表里普惠额度是「—」→ 不挂该字段');
  assert.equal(byName['乙公司'].corporateLimit, 2000, '对公额度有值仍要挂上');
  assert.equal(byName['乙公司'].techRating, 'B');
  assert.equal(byName['乙公司'].techRatingScore, 76.5);
  assert.equal(byName['丙公司'].inclusiveLimit, undefined);
  assert.equal(byName['丙公司'].corporateLimit, undefined);
  assert.equal(byName['丙公司'].techRating, undefined);

  // 两张表都没有被误判成企业信息表（企业仍是 3 家，不是 5 家）。
  assert.equal(data.companies.length, 3);
  assert.equal(data.counts.inclusiveLimitCompanyCount, 1);
  assert.equal(data.counts.corporateLimitCompanyCount, 2);
  assert.equal(data.counts.techRatingCompanyCount, 2);
});
