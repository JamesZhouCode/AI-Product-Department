import { normalize } from '../../shared/text.js';

// 「科技资质」兜底索引：由 tools/build_qualification_index.py 从已上传的企业信息表导出，
// 产物在 public/data/company-qualification-index.json。
//
// 为什么需要：资质只存在于后端合并数据（/api/atlas/data，首屏 20+MB）。一旦后端不可用
// 或请求超时，前端回退到静态分片，而静态分片没有 qualifications 字段，地图上「科技资质」
// 下拉就会因为整组计数为 0 被隐藏。这份索引按「统一社会信用代码 → 企业名称」补齐，
// 让筛选入口在任何数据来源下都在。
//
// 口径：后端合并数据里的 qualifications 永远优先，索引只填空，不覆盖。
const cache = new WeakMap();

function lookupsFor(index) {
  if (!index || typeof index !== 'object') return null;
  const cached = cache.get(index);
  if (cached) return cached;
  const byCode = new Map(Object.entries(index.byCode || {}));
  const byName = new Map();
  for (const [name, keys] of Object.entries(index.byName || {})) {
    const key = normalize(name);
    if (key) byName.set(key, keys);
  }
  const entry = { byCode, byName };
  cache.set(index, entry);
  return entry;
}

/** 索引里该企业的资质 key 列表；没有命中返回 null。 */
export function qualificationKeysFromIndex(company, index) {
  const lookups = lookupsFor(index);
  if (!lookups || !company) return null;
  const code = String(company.creditCode || '').trim();
  if (code && lookups.byCode.has(code)) return lookups.byCode.get(code);
  const name = normalize(company.name);
  if (!name) return null;
  return lookups.byName.get(name) || null;
}

/** 企业是否已带资质字段（后端数据自带时不走索引）。 */
export function hasQualifications(company) {
  return Boolean(company?.qualifications && Object.keys(company.qualifications).length);
}

/**
 * 给缺少资质字段的企业补上 qualifications（{ key: true }）。
 * 没有任何企业需要补时原样返回入参，避免下游 memo 失效重算。
 */
export function applyQualificationIndex(companies, index) {
  if (!Array.isArray(companies) || !companies.length || !index) return companies;
  if (!Object.keys(index.byCode || {}).length && !Object.keys(index.byName || {}).length) {
    return companies;
  }
  let changed = false;
  const next = companies.map((company) => {
    if (!company || hasQualifications(company)) return company;
    const keys = qualificationKeysFromIndex(company, index);
    if (!keys || !keys.length) return company;
    changed = true;
    return {
      ...company,
      qualifications: Object.fromEntries(keys.map((key) => [key, true])),
    };
  });
  return changed ? next : companies;
}
