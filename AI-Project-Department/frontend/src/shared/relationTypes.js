// 关系类型口径（无内部依赖，便于单测与前端共用）。
// 供销类关系（地图关系线口径）：客户 / 供应商（上传 Excel）与供应 / 经销（默认数据）。
// 股东投资类关系不上图，改在企业详情卡的「股东信息」区块展示。
export const SUPPLY_RELATION_TYPES = new Set(['客户', '供应商', '供应', '经销']);

export function isSupplyRelation(relation) {
  return SUPPLY_RELATION_TYPES.has(String(relation?.relationType || ''));
}

// 关系线配色：地图线与图例共用这一份，避免两处各写一套色值后逐渐漂移。
// 供应（供应商 → 企业）蓝、经销（企业 → 经销商 / 客户）橙，与图例一一对应。
export const RELATION_LINE_COLOR = {
  供应: '#1769e0',
  供应商: '#1769e0',
  经销: '#ed861d',
  客户: '#ed861d',
};
// 未归类的关联关系（同集团等）走中性灰，不抢供销两色的主次。
export const RELATION_LINE_FALLBACK = '#71869a';

export function relationLineColor(relationType) {
  return RELATION_LINE_COLOR[String(relationType || '')] || RELATION_LINE_FALLBACK;
}
