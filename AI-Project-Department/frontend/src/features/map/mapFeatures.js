import { chainGroupFor } from '../../chainPalette.js';
import { BANK_RELATION_LABELS } from '../company/bankRelations.js';
import { normalize } from '../../shared/text.js';
import { isListedCompany } from './mapTags.js';

// 坐标工具（pointKey / 同坐标错开 staggeredCoordinates）在 mapCoordinates.js，
// 此处转发导出保持既有调用点不变。
export { pointKey, staggeredCoordinates } from './mapCoordinates.js';

function mapLabelFor(name) {
  return String(name || '')
    .replaceAll('（', '(')
    .replaceAll('）', ')');
}

export function companyToFeature(
  company,
  point = company.location,
  bankRelation = 'none',
  marketingStatus = 'none',
) {
  if (!point) return null;
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [Number(point.lng), Number(point.lat)] },
    properties: {
      id: company.id,
      name: company.name,
      // Keep the source name intact for selection and detail panels. MapLibre's
      // line breaking renders full-width parentheses inconsistently in labels,
      // so the map gets a display-only ASCII-punctuation variant.
      mapLabel: mapLabelFor(company.name),
      listed: isListedCompany(company),
      chain: company.chain,
      // 二级链 id 只在本一级链内唯一，必须带上一級链才能取到正确配色。
      chainGroup: chainGroupFor(company.chain, company.primaryIndustry),
      sector: company.sector,
      locationStatus: company.locationStatus || '已复核',
      bankRelation,
      bankRelationLabel: BANK_RELATION_LABELS[bankRelation] || BANK_RELATION_LABELS.none,
      // 营销状态（客户营销点亮）：none/marketing/account/deposit/loan。
      // marketingWeight 供聚合 clusterProperties 汇总已营销数（未营销恒为 0）。
      marketingStatus,
      marketingWeight: marketingStatus === 'none' ? 0 : 1,
      selected: false,
    },
  };
}

export function relationFeature(from, to, relation) {
  if (!from?.location || !to?.location) return null;
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [from.location.lng, from.location.lat],
        [to.location.lng, to.location.lat],
      ],
    },
    properties: {
      id: relation.id,
      from: relation.from,
      to: relation.to,
      relationType: relation.relationType,
      depth: relation.depth,
      source: relation.source || '来源待补',
    },
  };
}

export function relationPeer(relation, entityName) {
  return normalize(relation.from) === normalize(entityName) ? relation.to : relation.from;
}

// 供销类关系口径在 shared/relationTypes.js（无内部依赖，便于单测），此处转发导出。
export { SUPPLY_RELATION_TYPES, isSupplyRelation } from '../../shared/relationTypes.js';

export function relationDirection(relation) {
  if (relation.relationType === '供应')
    return { from: relation.to, to: relation.from, label: '供应商 → 企业' };
  if (relation.relationType === '供应商')
    return { from: relation.from, to: relation.to, label: '供应商 → 企业' };
  if (relation.relationType === '客户')
    return { from: relation.from, to: relation.to, label: '企业 → 客户' };
  if (relation.relationType === '经销')
    return { from: relation.from, to: relation.to, label: '企业 → 经销商' };
  if (relation.relationType === '股权')
    return { from: relation.to, to: relation.from, label: '股东/投资方 → 企业' };
  if (relation.relationType === '同一集团' || relation.relationType === '同一实控人')
    return { from: relation.from, to: relation.to, label: '同集团（实控人归口）' };
  return { from: relation.from, to: relation.to, label: '关系方向' };
}
