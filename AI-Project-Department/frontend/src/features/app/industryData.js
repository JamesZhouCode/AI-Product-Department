import { INDUSTRY_PALETTE } from '../../chainPalette.js';

export const EMPTY_DATA = {
  counts: {
    listed: 0,
    ordinary: 0,
    key: 0,
    keyProfiles: 0,
    keyTargetRows: 0,
    excludedKeyProfiles: 0,
    unresolvedKeyProfiles: 0,
    totalCompanies: 0,
    relationCount: 0,
    mapped: 0,
    verifiedLocation: 0,
    candidateLocation: 0,
    regionReferenceLocation: 0,
    pendingLocation: 0,
    missingAddress: 0,
  },
  companies: [],
  relations: [],
};

const DATA_FILE_BY_INDUSTRY = {
  storage: 'industries/companies-storage.json',
  compute: 'industries/companies-compute.json',
};

// 只认管理员上传的数据源、不回落到内置静态分片的产业。
//   - 算力：内置分片是 2026-11 的旧口径（2,108 家），与上传后的真实数据并存时，
//     切换产业会先渲染这一屏旧数据再被后端覆盖 —— 表现为「闪一下旧图」；
//   - 集成电路：内置企业清单（companies.json，4,477 家）与静态快照已整体删除，
//     该产业只认上传数据，没有上传就是空状态。
// 统一在这两类产业上禁止静态回落，避免切产业时先展示写死的旧数据。
const UPLOAD_ONLY_INDUSTRY_IDS = new Set(['compute', 'integrated-circuit']);

export function isUploadOnlyIndustry(industry) {
  return UPLOAD_ONLY_INDUSTRY_IDS.has(String(industry || '').trim());
}

// 目录服务不可用时仍保留各条链的正确映射，避免把其他产业链误显示成集成电路。
// 一级链的 id、名称和 code 以 chainPalette 为运行时显示契约，这里只补数据文件位置。
export const BUILT_IN_INDUSTRY_CATALOG = INDUSTRY_PALETTE.map((industry) => ({
  id: industry.id,
  code: industry.code,
  label: industry.label,
  file: DATA_FILE_BY_INDUSTRY[industry.id],
  uploadOnly: UPLOAD_ONLY_INDUSTRY_IDS.has(industry.id),
  status: 'ready',
}));

function isCatalogEntry(value) {
  // uploadOnly 的产业没有内置文件，只有管理员上传后才有数据。
  return Boolean(value?.id && value?.label && (value?.file || value?.uploadOnly));
}

export function parseIndustryCatalog(payload) {
  const industries = Array.isArray(payload?.industries)
    ? payload.industries.filter(isCatalogEntry)
    : [];
  if (!industries.length) throw new Error('产业链目录为空或格式不完整');
  return { ...payload, industries };
}

export function parseIndustryData(payload) {
  if (!payload || !Array.isArray(payload.companies) || !Array.isArray(payload.relations))
    throw new Error('产业链数据分片格式不完整');
  return payload;
}

export function industryEntryFor(catalog, activeIndustry) {
  return (
    catalog?.industries?.find(
      (entry) => entry.label === activeIndustry || entry.id === activeIndustry,
    ) || null
  );
}
