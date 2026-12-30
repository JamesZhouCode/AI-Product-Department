// 地图按视野 / 选中加载的「完整详情」与首屏精简数据的合并规则（纯函数，便于单测）。
//
// 首屏点位接口只带精简关系（id / from / to / relationType），完整关系与同一 id
// 的精简关系一一对应：合并时用完整关系原位覆盖精简关系，其余精简关系保留，
// 因此产业图谱的关系计数不会因为只拉了部分详情而减少。

export const EMPTY_DETAILS = Object.freeze({ group: '', byId: {}, relations: [] });

export function detailCompanyKey(company) {
  return String(company?.id || company?.name || '').trim();
}

export function relationMergeKey(relation) {
  const id = String(relation?.id || '').trim();
  if (id) return `id:${id}`;
  return `edge:${relation?.from || ''}|${relation?.to || ''}|${relation?.relationType || ''}`;
}

// 完整企业记录覆盖同 id 的精简点位记录；缺口字段随完整记录补齐。
export function mergeCompanyDetails(companies, detailById) {
  if (!Array.isArray(companies) || !detailById || !Object.keys(detailById).length) return companies;
  let changed = false;
  const next = companies.map((company) => {
    const detail = detailById[detailCompanyKey(company)] || detailById[company?.name];
    if (!detail || detail === company) return company;
    changed = true;
    return { ...company, ...detail };
  });
  return changed ? next : companies;
}

// 完整关系按 mergeKey 原位覆盖精简关系；精简关系里没有的补在末尾。
export function mergeRelationDetails(relations, detailRelations) {
  const list = Array.isArray(relations) ? relations : [];
  if (!Array.isArray(detailRelations) || !detailRelations.length) return list;
  const indexByKey = new Map();
  list.forEach((relation, index) => {
    const key = relationMergeKey(relation);
    if (!indexByKey.has(key)) indexByKey.set(key, index);
  });
  let next = null;
  for (const relation of detailRelations) {
    if (!relation) continue;
    const key = relationMergeKey(relation);
    if (indexByKey.has(key)) {
      const index = indexByKey.get(key);
      if ((next || list)[index] === relation) continue;
      if (!next) next = list.slice();
      next[index] = relation;
    } else {
      if (!next) next = list.slice();
      indexByKey.set(key, next.length);
      next.push(relation);
    }
  }
  return next || list;
}

// 把详情缓存合并进当前数据源；没有任何详情时原样返回，保持引用稳定。
export function mergeMapDetailRecords(data, detailById, detailRelations) {
  if (!data) return data;
  const hasCompanies = Boolean(detailById && Object.keys(detailById).length);
  const hasRelations = Array.isArray(detailRelations) && detailRelations.length > 0;
  if (!hasCompanies && !hasRelations) return data;
  const companies = hasCompanies
    ? mergeCompanyDetails(data.companies || [], detailById)
    : data.companies;
  const relations = hasRelations
    ? mergeRelationDetails(data.relations || [], detailRelations)
    : data.relations;
  if (companies === data.companies && relations === data.relations) return data;
  return { ...data, companies, relations };
}

// 往详情缓存追加完整企业记录（已加载过的企业不重复覆盖）。
export function appendDetailCompanies(byId, companies) {
  if (!Array.isArray(companies) || !companies.length) return byId;
  let changed = false;
  const next = { ...byId };
  for (const company of companies) {
    if (!company) continue;
    const key = detailCompanyKey(company);
    if (!key || next[key]) continue;
    next[key] = company;
    changed = true;
  }
  return changed ? next : byId;
}

// 往详情缓存追加完整关系（按 mergeKey 去重）。
export function appendDetailRelations(relations, incoming) {
  if (!Array.isArray(incoming) || !incoming.length) return relations;
  const seen = new Set((relations || []).map(relationMergeKey));
  let next = relations || [];
  for (const relation of incoming) {
    if (!relation) continue;
    const key = relationMergeKey(relation);
    if (seen.has(key)) continue;
    if (next === relations) next = relations.slice();
    seen.add(key);
    next.push(relation);
  }
  return next;
}
