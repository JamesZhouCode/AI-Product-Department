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

// 所有产业都只认管理员上传的数据源，不再回落到任何内置静态企业分片。
// 之前储能产业曾保留 companies-storage.json 作为默认数据，导致新拉代码后
// 还未上传就能看到 2,457 家企业；现已与算力 / 集成电路统一为 uploadOnly。
const UPLOAD_ONLY_INDUSTRY_IDS = new Set(INDUSTRY_PALETTE.map((industry) => industry.id));

export function isUploadOnlyIndustry(industry) {
  if (!industry) return false;
  return UPLOAD_ONLY_INDUSTRY_IDS.has(String(industry).trim());
}

// 目录服务不可用时仍保留各条链的正确映射，避免把其他产业链误显示成集成电路。
// 一级链的 id、名称和 code 以 chainPalette 为运行时显示契约；这里不再携带任何
// 静态数据文件位置。
export const BUILT_IN_INDUSTRY_CATALOG = INDUSTRY_PALETTE.map((industry) => ({
  id: industry.id,
  code: industry.code,
  label: industry.label,
  uploadOnly: true,
  status: 'ready',
}));

function isCatalogEntry(value) {
  // 只有产业元信息有效才纳入目录；数据一律来自上传，不再依赖 file 字段。
  return Boolean(value?.id && value?.label);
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
