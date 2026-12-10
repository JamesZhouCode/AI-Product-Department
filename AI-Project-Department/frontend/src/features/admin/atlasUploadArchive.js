// 管理员上传 Excel 原件归档。
// 解析后的数据仍按既有逻辑放 localStorage；原始 Excel 体积可能很大（几十 MB），
// 放 IndexedDB，避免触碰 localStorage 5MB 配额。
import { industryGroupFor } from '../../chainPalette.js';
import {
  COMPANY_DETAIL_FIELDS,
  attachTopShareholders,
  parseAtlasUploads,
} from './atlasDataSource.js';

const DB_NAME = 'baihe-admin-atlas-files';
const STORE = 'files';
const DETAILS_STORE = 'companyDetails';
const DB_VERSION = 2;
const INDEX_GROUP = 'industryGroup';

const memory = new Map();
const detailsMemory = new Map();
const hasIndexedDB = () => typeof indexedDB !== 'undefined' && indexedDB;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex(INDEX_GROUP, INDEX_GROUP, { unique: false });
      }
      if (!db.objectStoreNames.contains(DETAILS_STORE)) {
        db.createObjectStore(DETAILS_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 打开失败'));
  });
}

function runRequest(mode, operation, storeName = STORE) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = operation(transaction.objectStore(storeName));
        request.onsuccess = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error || new Error('IndexedDB 操作失败'));
        transaction.oncomplete = () => db.close();
      }),
  );
}

/** 从企业数组提取详情字段映射（IndexedDB 与后端落库共用同一口径）。 */
export function buildCompanyDetailMap(companies) {
  const details = {};
  (companies || []).forEach((company) => {
    if (!company?.id) return;
    const entry = {};
    COMPANY_DETAIL_FIELDS.forEach((field) => {
      if (company[field]) entry[field] = company[field];
    });
    if (Object.keys(entry).length) details[company.id] = entry;
  });
  return details;
}

/** 企业简介 / 主营业务 / 实控人 / 高管任职 / 前10大股东：单独归档到 IndexedDB。 */
export function saveCompanyDetails(industryId, companies) {
  const group = industryGroupFor(industryId);
  const details = buildCompanyDetailMap(companies);
  // enriched：表示归档已按最新解析逻辑补全（含坐标与股东信息），
  // 后续刷新直接走缓存，不再重解析大文件。
  const record = { id: group, industryGroup: group, details, enriched: true };
  if (!hasIndexedDB()) {
    detailsMemory.set(group, record);
    return Promise.resolve(record);
  }
  return runRequest('readwrite', (store) => store.put(record), DETAILS_STORE).then(() => record);
}

export function readCompanyDetails(industryId) {
  const group = industryGroupFor(industryId);
  if (!hasIndexedDB()) return Promise.resolve(detailsMemory.get(group)?.details || {});
  return runRequest('readonly', (store) => store.get(group), DETAILS_STORE)
    .then((record) => record?.details || {})
    .catch(() => ({}));
}

async function readArchiveRecord(industryId) {
  const group = industryGroupFor(industryId);
  if (!hasIndexedDB()) return detailsMemory.get(group) || null;
  return runRequest('readonly', (store) => store.get(group), DETAILS_STORE).catch(() => null);
}

/**
 * 兼容早期上传：
 * 1) 当时只保存了原件、未提取详情字段 —— 从归档原件解析一次并补存；
 * 2) 详情已归档但坐标尚未提取（早期上传没有「经纬度」解析）—— 同样从原件
 *    重新解析，把坐标补回详情归档，否则地图拓客会因为存档缺点位而一个点都没有；
 * 3) 归档缺少前 10 大股东（topShareholders）—— 同样从原件重新解析补存。
 * 补存一次后记录 enriched 标记，后续刷新直接走缓存。
 */
export async function ensureCompanyDetails(industryId) {
  const record = await readArchiveRecord(industryId);
  const existing = record?.details || {};
  const complete = Boolean(record?.enriched) && Object.keys(existing).length > 0;
  if (complete) return existing;
  let files;
  try {
    files = await listUploadedFiles(industryId);
  } catch {
    return existing;
  }
  const companyFiles = files.filter(
    (file) => file?.blob && (file.kind === '企业信息表' || /企业|公司|清单|图谱/.test(file.name)),
  );
  if (!companyFiles.length) return existing;
  try {
    const uploads = [];
    for (const file of companyFiles) {
      uploads.push({ name: file.name, buffer: await file.blob.arrayBuffer() });
    }
    const parsed = parseAtlasUploads(uploads, industryId);
    // 合并：新解析出的坐标 / 股东 + 旧归档里已有的详情文本（旧详情优先，避免被空值覆盖）。
    const enriched = attachTopShareholders(parsed.data);
    const mergedCompanies = (enriched.companies || []).map((company) => ({
      ...company,
      ...(existing?.[company.id] || {}),
      ...(company.location ? { location: company.location } : {}),
      ...(company.topShareholders?.length ? { topShareholders: company.topShareholders } : {}),
    }));
    await saveCompanyDetails(industryId, mergedCompanies);
    return readCompanyDetails(industryId);
  } catch {
    return existing;
  }
}

export function deleteCompanyDetails(industryId) {
  const group = industryGroupFor(industryId);
  detailsMemory.delete(group);
  if (!hasIndexedDB()) return Promise.resolve();
  return runRequest('readwrite', (store) => store.delete(group), DETAILS_STORE).catch(() => {});
}

export function classifyUploadFile(name) {
  const text = String(name || '');
  // 企业营销信息表（已营销 / 已开户 / 已存款 / 已贷款 / 存在中收）单独成一类：
  // 它带「企业名称 + 信用代码」，但没有环节 / 分层，不能当成企业信息表。
  if (/营销|中收/.test(text)) return '企业营销信息表';
  // 招投标信息表（中标方 / 招标方公告）单独成一类：主体是公告事件而非企业名录。
  if (/招投标|招标|中标|投标/.test(text)) return '招投标信息表';
  // 债券信息表（交易所 / 交易商协会受理的债券发行项目）同理：主体是发行项目，
  // 表里是「发行人」而不是「企业名称」，不能当成企业名录。
  if (/债券/.test(text)) return '债券信息表';
  // 项目信息表（国家级 / 省级 / 专项项目）单独成一类：主体是项目而非企业名录。
  if (/项目/.test(text)) return '项目信息表';
  // 资本市场波动表（IPO / 再融资 / 并购重组）单独成一类：它带「一级环节 / 二级环节」列，
  // 但主体是事件而非企业名录，不能当成企业信息表。
  if (/资本|波动|融资|IPO|并购/i.test(text)) return '资本市场波动表';
  // 产业链骨架表（行业 / 序号 / 一级环节 / 二级环节）：只定义环节顺序，不含企业，
  // 必须在「企业 / 清单」之前拦下，否则会被当成企业信息表解析出 0 家企业。
  if (/骨架|环节表|环节清单/.test(text)) return '产业链骨架';
  if (/关系|客户|供应商|股东|投资/.test(text)) return '关系表';
  if (/企业|公司|清单|图谱/.test(text)) return '企业信息表';
  return 'Excel 文件';
}

export function buildFileRecords(industryId, files, uploadedAt = new Date().toISOString()) {
  const group = industryGroupFor(industryId);
  const stamp = Date.now();
  return files.map((file, index) => ({
    id: `${group}:${stamp}:${index}:${Math.random().toString(36).slice(2, 8)}`,
    industryGroup: group,
    name: String(file?.name || `未命名文件 ${index + 1}`),
    size: Number(file?.size ?? file?.blob?.size ?? 0),
    uploadedAt: file?.uploadedAt || uploadedAt,
    kind: classifyUploadFile(file?.name),
    blob: file?.blob,
  }));
}

/** 兼容早期版本：只存了识别串、没有保存原件的历史上传。 */
export function buildLegacyEntries(fileName) {
  if (!fileName) return [];
  return String(fileName)
    .split(/\s*\+\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((raw, index) => {
      const match = raw.match(/^(.*?)\s*（(.+?)）\s*$/);
      const name = (match?.[1] || raw).trim();
      return {
        id: `legacy:${index}:${name}`,
        name,
        recognized: match?.[2] || '',
        kind: classifyUploadFile(name),
        legacy: true,
      };
    });
}

export async function saveUploadedFiles(industryId, files) {
  const records = buildFileRecords(industryId, files);
  if (!hasIndexedDB()) {
    records.forEach((record) => memory.set(record.id, record));
    return records;
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    records.forEach((record) => store.put(record));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('原件保存失败'));
  });
  db.close();
  return records;
}

export async function listUploadedFiles(industryId) {
  const group = industryGroupFor(industryId);
  if (!hasIndexedDB()) {
    return Array.from(memory.values())
      .filter((record) => record.industryGroup === group)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }
  const records = await runRequest('readonly', (store) =>
    store.index(INDEX_GROUP).getAll(IDBKeyRange.only(group)),
  );
  return (records || []).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

export async function getUploadedFile(id) {
  if (!hasIndexedDB()) return memory.get(id) || null;
  return (await runRequest('readonly', (store) => store.get(id))) || null;
}

export async function deleteUploadedFile(id) {
  if (!hasIndexedDB()) {
    memory.delete(id);
    return;
  }
  await runRequest('readwrite', (store) => store.delete(id));
}
