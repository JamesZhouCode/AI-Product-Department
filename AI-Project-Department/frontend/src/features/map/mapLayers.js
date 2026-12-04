export const MAP_SOURCE_IDS = Object.freeze({
  land: 'land',
  lakes: 'lakes',
  rivers: 'rivers',
  cities: 'cities',
  provinces: 'provinces',
  osmBasemap: 'osmBasemap',
  chinaBoundaries: 'chinaBoundaries',
  shanghaiDistricts: 'shanghaiDistricts',
  companies: 'companies',
  companyMarketingFlags: 'companyMarketingFlags',
  companyOverlaps: 'companyOverlaps',
  relations: 'relations',
  // 链外供销对端（没有坐标，按固定半径环绕选中企业排布；只画点与线，不进信息卡）
  offChainCompanies: 'offChainCompanies',
});

export const MAP_LAYER_IDS = Object.freeze({
  background: 'background',
  landFill: 'land-fill',
  lakeFill: 'lake-fill',
  lakeLine: 'lake-line',
  riverLine: 'river-line',
  chinaProvinceFill: 'china-province-fill',
  chinaProvinceLine: 'china-province-line',
  provinceHighlightFill: 'province-highlight-fill',
  osmGreenFill: 'osm-green-fill',
  osmWaterFill: 'osm-water-fill',
  osmWaterwayLine: 'osm-waterway-line',
  roadCasingMajor: 'road-casing-major',
  roadFillMajor: 'road-fill-major',
  roadCasingMinor: 'road-casing-minor',
  roadFillMinor: 'road-fill-minor',
  roadFillService: 'road-fill-service',
  roadNameLabel: 'road-name-label',
  buildingFill: 'building-fill',
  osmTownLabel: 'osm-town-label',
  shanghaiDistrictFill: 'shanghai-district-fill',
  shanghaiDistrictLine: 'shanghai-district-line',
  cityLabelMajor: 'city-label-major',
  provinceLabel: 'province-label',
  cityLabelMedium: 'city-label-medium',
  cityLabelMinor: 'city-label-minor',
  cityLabelTaiwan: 'city-label-taiwan',
  relationLines: 'relation-lines',
  relationArrows: 'relation-arrows',
  offChainPoint: 'off-chain-point',
  companyClusters: 'company-clusters',
  companyClusterCoverage: 'company-cluster-coverage',
  companyClusterCount: 'company-cluster-count',
  companyHalo: 'company-halo',
  companyMarketingFlag: 'company-marketing-flag',
  companyOpportunityMark: 'company-opportunity-mark',
  companySelectedRing: 'company-selected-ring',
  companyPoints: 'company-points',
  contactedCompanyCheck: 'contacted-company-check',
  bankCompanySymbol: 'bank-company-symbol',
  bankCreditBadge: 'bank-credit-badge',
  companyLabel: 'company-label',
  companyOverlapHalo: 'company-overlap-halo',
  companyOverlaps: 'company-overlaps',
  companyOverlapCount: 'company-overlap-count',
});

export const INTERACTIVE_MAP_LAYERS = Object.freeze([
  MAP_LAYER_IDS.contactedCompanyCheck,
  MAP_LAYER_IDS.companyPoints,
  MAP_LAYER_IDS.bankCompanySymbol,
  MAP_LAYER_IDS.bankCreditBadge,
  MAP_LAYER_IDS.companyMarketingFlag,
  MAP_LAYER_IDS.companyOpportunityMark,
  MAP_LAYER_IDS.companyLabel,
  MAP_LAYER_IDS.companyHalo,
  MAP_LAYER_IDS.companyClusters,
  MAP_LAYER_IDS.companyOverlaps,
  MAP_LAYER_IDS.companyOverlapCount,
  MAP_LAYER_IDS.relationLines,
]);

export const COMPANY_INTERACTIVE_MAP_LAYERS = Object.freeze([
  MAP_LAYER_IDS.contactedCompanyCheck,
  MAP_LAYER_IDS.companyPoints,
  MAP_LAYER_IDS.bankCompanySymbol,
  MAP_LAYER_IDS.bankCreditBadge,
  MAP_LAYER_IDS.companyMarketingFlag,
  MAP_LAYER_IDS.companyOpportunityMark,
  MAP_LAYER_IDS.companyLabel,
  MAP_LAYER_IDS.companyHalo,
]);

export const OVERLAP_INTERACTIVE_MAP_LAYERS = Object.freeze([
  MAP_LAYER_IDS.companyOverlaps,
  MAP_LAYER_IDS.companyOverlapCount,
]);

export const CURSOR_MAP_LAYERS = Object.freeze([
  [MAP_LAYER_IDS.companyPoints, 'pointer'],
  [MAP_LAYER_IDS.contactedCompanyCheck, 'pointer'],
  [MAP_LAYER_IDS.bankCompanySymbol, 'pointer'],
  [MAP_LAYER_IDS.bankCreditBadge, 'pointer'],
  [MAP_LAYER_IDS.companyMarketingFlag, 'pointer'],
  [MAP_LAYER_IDS.companyOpportunityMark, 'pointer'],
  [MAP_LAYER_IDS.companyLabel, 'pointer'],
  [MAP_LAYER_IDS.relationLines, 'help'],
  [MAP_LAYER_IDS.companyOverlaps, 'pointer'],
  [MAP_LAYER_IDS.companyOverlapCount, 'pointer'],
  [MAP_LAYER_IDS.companyClusters, 'zoom-in'],
]);

// 企业图层全集（按样式顺序，含挂在独立 companyMarketingFlags 源上的旗子图层）：
// 聚合模式切换时整批移除，再由 companyLayerDefs 工厂按新模式重新生成并回填，
// 点位/旗子/徽标/标注的层叠关系才不会乱。营销契机感叹号排最后 = 压在所有企业图层之上。
export const COMPANY_SOURCE_LAYER_IDS = Object.freeze([
  MAP_LAYER_IDS.companyClusters,
  MAP_LAYER_IDS.companyClusterCoverage,
  MAP_LAYER_IDS.companyClusterCount,
  MAP_LAYER_IDS.companyHalo,
  MAP_LAYER_IDS.companySelectedRing,
  MAP_LAYER_IDS.companyPoints,
  MAP_LAYER_IDS.contactedCompanyCheck,
  MAP_LAYER_IDS.bankCompanySymbol,
  MAP_LAYER_IDS.bankCreditBadge,
  MAP_LAYER_IDS.companyMarketingFlag,
  MAP_LAYER_IDS.companyLabel,
  MAP_LAYER_IDS.companyOpportunityMark,
]);

// 同坐标合并气泡图层（挂在 companyOverlaps 源上），聚合模式切换时需重建 minzoom。
export const OVERLAP_LAYER_IDS = Object.freeze([
  MAP_LAYER_IDS.companyOverlapHalo,
  MAP_LAYER_IDS.companyOverlaps,
  MAP_LAYER_IDS.companyOverlapCount,
]);
