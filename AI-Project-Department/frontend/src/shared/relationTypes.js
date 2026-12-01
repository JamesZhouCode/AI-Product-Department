// 关系类型口径（无内部依赖，便于单测与前端共用）。
// 供销类关系（地图关系线口径）：客户 / 供应商（上传 Excel）与供应 / 经销（默认数据）。
// 股东投资类关系不上图，改在企业详情卡的「股东信息」区块展示。
export const SUPPLY_RELATION_TYPES = new Set(['客户', '供应商', '供应', '经销']);

export function isSupplyRelation(relation) {
  return SUPPLY_RELATION_TYPES.has(String(relation?.relationType || ''));
}
