import { ALL_CHAIN_COLOR_STOPS } from './chainPalette';
import { MARKETING_STATUSES } from './features/marketing/marketingModel';
import { publicUrl } from './shared/publicPaths';
import { RELATION_LINE_FALLBACK } from './shared/relationTypes.js';
import { MAP_LAYER_IDS, MAP_SOURCE_IDS } from './features/map/mapLayers';

// 底图配色：海面蓝 → 邻国陆地浅灰绿 → 中国境内更亮，让业务点更突出。
const MAP_SEA_COLOR = '#d8ecf3';
const MAP_NEIGHBOR_LAND_COLOR = '#e6ece7';
const MAP_CHINA_LAND_COLOR = '#fbfdf9';
const MAP_LAKE_COLOR = '#a3d9e7';
const MAP_LAKE_LINE_COLOR = '#79c2d4';
const MAP_RIVER_COLOR = '#a9d6e5';
const MAP_PROVINCE_LINE_COLOR = '#8fb4c8';

// OSM 底图切片的最大层级。为了压体积，切片只做到 z12（z14 版本 3.9GB，
// z12 版本 1.1GB，省 72%）；z13 以上由 MapLibre 基于该层级 overzoom 放大。
export const OSM_BASEMAP_MAX_ZOOM = 12;

const chainColorExpression = ['match', ['get', 'chainGroup'], ...ALL_CHAIN_COLOR_STOPS, '#647f96'];
const circleCompanyFilter = [
  'all',
  ['!', ['has', 'point_count']],
  ['!', ['get', 'overlapMember']],
  ['any', ['==', ['get', 'bankRelation'], 'none'], ['==', ['get', 'bankRelation'], 'contacted']],
];
const bankCompanyFilter = [
  'all',
  ['!', ['has', 'point_count']],
  ['!', ['get', 'overlapMember']],
  ['any', ['==', ['get', 'bankRelation'], 'customer'], ['==', ['get', 'bankRelation'], 'credit']],
];
const contactedCompanyFilter = [
  'all',
  ['!', ['has', 'point_count']],
  ['!', ['get', 'overlapMember']],
  ['==', ['get', 'bankRelation'], 'contacted'],
];
const creditCompanyFilter = [
  'all',
  ['!', ['has', 'point_count']],
  ['!', ['get', 'overlapMember']],
  ['==', ['get', 'bankRelation'], 'credit'],
];
// 营销契机：有 IPO / 并购重组 / 再融资 或重大项目（mapTags.hasMarketingOpportunity），
// 形态是点位正上方的红色风筝形标记（图层 company-opportunity-mark，与图例图标同形）—— 聚合圈与同坐标气泡已有自己的
// 表达，这里只处理独立点位。
const opportunityCompanyFilter = [
  'all',
  ['!', ['has', 'point_count']],
  ['!', ['get', 'overlapMember']],
  ['==', ['get', 'hasOpportunity'], true],
];
// 营销旗子：旗子要素由独立的 companyMarketingFlags 源提供（多旗模式：一个企业
// 达成多个营销阶段时按状态各出一面旗），按营销状态染色、按 flagIndex 横向展开。
const marketingFlagFilter = ['!=', ['get', 'marketingStatus'], 'none'];
// 营销状态 → 旗子颜色（未营销不出现在该图层）。同一枚 SDF 旗形图，按状态染色。
const marketingColorExpression = [
  'match',
  ['get', 'marketingStatus'],
  ...Object.entries(MARKETING_STATUSES)
    .filter(([key]) => key !== 'none')
    .flatMap(([key, meta]) => [key, meta.color]),
  'rgba(0,0,0,0)',
];
// 多旗展开位置：最高档旗（flagIndex 0）插在企业点位上，低档旗向右侧依次排开。
const marketingFlagOffsetExpression = [
  'match',
  ['get', 'flagIndex'],
  0,
  ['literal', [0, 0]],
  1,
  ['literal', [11, 0]],
  2,
  ['literal', [22, 0]],
  3,
  ['literal', [33, 0]],
  // 第五面旗（已营销 + 已开户 + 已存款 + 已贷款 + 中收全达成）。
  4,
  ['literal', [44, 0]],
  // 第六面旗（再加上「重点产品结算」，六档全达成时才会出现）。
  5,
  ['literal', [55, 0]],
  ['literal', [0, 0]],
];
// 聚合气泡营销覆盖率 → 外环描边色（灰→蓝→绿→紫）。
const clusterCoverageColorExpression = [
  'interpolate',
  ['linear'],
  ['/', ['get', 'marketingCount'], ['max', ['get', 'point_count'], 1]],
  0,
  '#9aa7b2',
  0.25,
  '#3b82c4',
  0.5,
  '#2f9e6e',
  0.75,
  '#7b5bc7',
  1,
  '#5b3fa8',
];
// 聚合气泡文案：企业总数；已营销时第二行展示营销覆盖率百分比。
const clusterCountTextExpression = [
  'concat',
  ['to-string', ['get', 'point_count_abbreviated']],
  [
    'case',
    ['>', ['get', 'marketingCount'], 0],
    [
      'concat',
      '\n',
      [
        'to-string',
        ['round', ['*', 100, ['/', ['get', 'marketingCount'], ['max', ['get', 'point_count'], 1]]]],
      ],
      '%',
    ],
    '',
  ],
];

// 城市注记按人口分三档，避免低层级堆满名字。省名（province-label）z3 起全量显示，
// 城市名统一晚于省名出现：最小缩放只有省级名字，放大后才逐级出现大城市→中小城市。
const cityLabelLayers = [
  {
    id: MAP_LAYER_IDS.cityLabelMajor,
    minzoom: 5.5,
    filter: ['all', ['>=', ['get', 'pop'], 3000000], ['!=', ['get', 'taiwan'], 1]],
    size: 12.5,
    color: '#3d566b',
  },
  {
    id: MAP_LAYER_IDS.cityLabelMedium,
    minzoom: 6.5,
    filter: ['all', ['>=', ['get', 'pop'], 800000], ['!=', ['get', 'taiwan'], 1]],
    size: 11,
    color: '#557086',
  },
  {
    id: MAP_LAYER_IDS.cityLabelMinor,
    minzoom: 8,
    filter: ['all', ['<', ['get', 'pop'], 800000], ['!=', ['get', 'taiwan'], 1]],
    size: 10,
    color: '#6b8398',
  },
  // 台湾岛城市点单独一档：省名「台湾」由 provinces 源提供，此处只出城市名。
  {
    id: MAP_LAYER_IDS.cityLabelTaiwan,
    minzoom: 7.5,
    filter: ['==', ['get', 'taiwan'], 1],
    size: 11,
    color: '#557086',
  },
].map((entry) => ({
  id: entry.id,
  type: 'symbol',
  source: MAP_SOURCE_IDS.cities,
  minzoom: entry.minzoom,
  filter: entry.filter,
  layout: {
    'text-field': ['get', 'name'],
    'text-size': entry.size,
    'text-font': ['Noto Sans Regular'],
    'text-anchor': 'top',
    'text-offset': [0, 0.45],
    'text-allow-overlap': false,
    'symbol-sort-key': ['-', ['get', 'pop']],
  },
  paint: {
    'text-color': entry.color,
    'text-halo-color': '#ffffff',
    'text-halo-width': 1.3,
    'text-halo-blur': 0.2,
  },
}));

// companies 数据源工厂：clusterCompanies=false 时不聚合（每个企业都是独立点位，
// 用于算力产业「插旗营销」模式——缩放时不收敛成聚合圈）。
export function companiesSourceDef(clusterCompanies = true) {
  return {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: clusterCompanies,
    clusterMaxZoom: 9,
    clusterRadius: 42,
    // 聚合时同步汇总营销企业数（marketingWeight 由 feature 注入，未营销为 0），
    // 用于气泡第二行的营销覆盖率与外环配色。
    clusterProperties: {
      marketingCount: ['+', ['to-number', ['get', 'marketingWeight']]],
    },
  };
}

// 同坐标企业合并气泡（橙色圆 + 数量）。minZoom 可按聚合模式调整：
// 聚合模式下低层级由聚合圈兜底，z9 起才显示气泡；不聚合模式需全程显示（minZoom 3），
// 否则同坐标企业在低层级会既不进聚合圈也不进点位图层，出现空白。
export function overlapLayers(minZoom = 9) {
  return [
    {
      id: MAP_LAYER_IDS.companyOverlapHalo,
      type: 'circle',
      source: MAP_SOURCE_IDS.companyOverlaps,
      // 必须与 companyClusters 的 clusterMaxZoom(9) 衔接：z>9 聚合已失效，
      // 而 companyPoints 等图层用 ['!', ['get','overlapMember']] 排除了同坐标企业，
      // 此处若设 14，z10–13 就没有任何图层渲染这些点（整段空白带）。
      // 取 9（而非 10）是为了不留 z9.01–9.99 的缝隙：clusterMaxZoom 是浮点比较，
      // z=9 恰好也在其中，仅在该点会与聚合圈短暂共存，可忽略。
      minzoom: minZoom,
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'selected'], false], 20, 16],
        'circle-color': '#ef9026',
        'circle-opacity': 0.16,
        'circle-stroke-width': 0,
      },
    },
    {
      id: MAP_LAYER_IDS.companyOverlaps,
      type: 'circle',
      source: MAP_SOURCE_IDS.companyOverlaps,
      minzoom: minZoom,
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'selected'], false], 11, 9],
        'circle-color': '#f5a038',
        'circle-opacity': 0.98,
        'circle-stroke-color': [
          'case',
          ['boolean', ['get', 'selected'], false],
          '#b8650f',
          '#ffffff',
        ],
        'circle-stroke-width': ['case', ['boolean', ['get', 'selected'], false], 2.4, 1.8],
      },
    },
    {
      id: MAP_LAYER_IDS.companyOverlapCount,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companyOverlaps,
      minzoom: minZoom,
      layout: {
        'text-field': ['get', 'count'],
        'text-size': 10,
        'text-font': ['Noto Sans Medium'],
        'text-allow-overlap': true,
      },
      paint: { 'text-color': '#5b340a', 'text-halo-color': '#fff4df', 'text-halo-width': 0.4 },
    },
  ];
}
// 挂在 companies 源（含营销旗子的独立 companyMarketingFlags 源）上的企业图层工厂。
// clusterCompanies=false 为营销插旗模式：企业点位统一为蓝色，不再按产业链环节分色。
// 行业切换重建数据源时必须用本工厂重新生成图层定义，不能复用 map.getStyle() 里的
// 旧定义——否则先打开其他行业再切进营销行业时，点位仍是首次建样式的旧配色。
export function companyLayerDefs(clusterCompanies = true) {
  const pointColor = clusterCompanies ? chainColorExpression : '#1769e0';
  return [
    {
      id: MAP_LAYER_IDS.companyClusters,
      type: 'circle',
      source: MAP_SOURCE_IDS.companies,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': '#e4f5f4',
        'circle-radius': ['step', ['get', 'point_count'], 14, 20, 18, 80, 23, 250, 28],
        'circle-opacity': 0.94,
        'circle-stroke-color': '#0b918e',
        'circle-stroke-width': 1.8,
      },
    },
    {
      // 聚合气泡外圈营销覆盖率环：半径比气泡大 3px，颜色随覆盖率灰→蓝→绿→紫渐变。
      // 只有区域内存在已营销企业时才绘制，避免满屏空环。
      id: MAP_LAYER_IDS.companyClusterCoverage,
      type: 'circle',
      source: MAP_SOURCE_IDS.companies,
      filter: ['all', ['has', 'point_count'], ['>', ['get', 'marketingCount'], 0]],
      paint: {
        'circle-radius': ['step', ['get', 'point_count'], 17, 20, 21, 80, 26, 250, 31],
        'circle-color': 'rgba(255,255,255,0)',
        'circle-stroke-color': clusterCoverageColorExpression,
        'circle-stroke-width': 3.4,
        'circle-stroke-opacity': 0.95,
      },
    },
    {
      id: MAP_LAYER_IDS.companyClusterCount,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companies,
      filter: ['has', 'point_count'],
      layout: {
        'text-field': clusterCountTextExpression,
        'text-size': 10,
        'text-font': ['Noto Sans Medium'],
        'text-line-height': 1.15,
      },
      paint: { 'text-color': '#075c5b', 'text-halo-color': '#ffffff', 'text-halo-width': 0.8 },
    },
    {
      id: MAP_LAYER_IDS.companyHalo,
      type: 'circle',
      source: MAP_SOURCE_IDS.companies,
      filter: circleCompanyFilter,
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'selected'], false], 18, 8],
        'circle-color': [
          'case',
          ['boolean', ['get', 'selected'], false],
          // 选中柔光晕跟随点位统一色（插旗模式下为蓝色）。
          pointColor,
          '#0c9b91',
        ],
        'circle-opacity': ['case', ['boolean', ['get', 'selected'], false], 0.16, 0.12],
        'circle-stroke-width': 0,
      },
    },
    {
      id: MAP_LAYER_IDS.companySelectedRing,
      type: 'circle',
      source: MAP_SOURCE_IDS.companies,
      filter: ['all', ...circleCompanyFilter.slice(1), ['==', ['get', 'selected'], true]],
      paint: {
        'circle-radius': 13,
        'circle-color': 'rgba(255,255,255,0)',
        // 选中环跟随点位统一色（插旗模式下为蓝色，不再按环节/营销状态变色）。
        'circle-stroke-color': pointColor,
        'circle-stroke-width': 2,
        'circle-stroke-opacity': 0.9,
      },
    },
    {
      id: MAP_LAYER_IDS.companyPoints,
      type: 'circle',
      source: MAP_SOURCE_IDS.companies,
      filter: circleCompanyFilter,
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'selected'], false], 7, 5],
        // 企业点统一颜色（插旗模式下为蓝色），不再按产业链环节分色。
        'circle-color': pointColor,
        'circle-opacity': 1,
        'circle-stroke-color': [
          'case',
          ['boolean', ['get', 'selected'], false],
          pointColor,
          '#ffffff',
        ],
        'circle-stroke-width': ['case', ['boolean', ['get', 'selected'], false], 2.5, 1.8],
      },
    },
    {
      id: MAP_LAYER_IDS.contactedCompanyCheck,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companies,
      minzoom: 5,
      filter: contactedCompanyFilter,
      layout: {
        'icon-image': 'contacted-check',
        'icon-size': ['case', ['boolean', ['get', 'selected'], false], 0.9, 0.78],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['case', ['boolean', ['get', 'selected'], false], 3, 2],
      },
      paint: { 'icon-color': '#ffffff', 'icon-opacity': 1 },
    },
    {
      id: MAP_LAYER_IDS.bankCompanySymbol,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companies,
      minzoom: 5,
      filter: bankCompanyFilter,
      layout: {
        'icon-image': 'bank-badge',
        'icon-size': ['case', ['boolean', ['get', 'selected'], false], 0.98, 0.78],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['case', ['boolean', ['get', 'selected'], false], 2, 1],
      },
      paint: {
        'icon-color': pointColor,
        'icon-halo-color': ['case', ['boolean', ['get', 'selected'], false], pointColor, '#ffffff'],
        'icon-halo-width': ['case', ['boolean', ['get', 'selected'], false], 1.4, 1],
        'icon-halo-blur': 0.1,
        'icon-opacity': 1,
      },
    },
    {
      id: MAP_LAYER_IDS.bankCreditBadge,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companies,
      minzoom: 5,
      filter: creditCompanyFilter,
      layout: {
        'icon-image': 'credit-shield',
        'icon-size': ['case', ['boolean', ['get', 'selected'], false], 0.96, 0.82],
        'icon-offset': [8, -8],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: {
        'icon-color': '#d39b2b',
        'icon-halo-color': '#ffffff',
        'icon-halo-width': 1.15,
        'icon-halo-blur': 0.1,
        'icon-opacity': 0.98,
      },
    },
    {
      // 营销插旗（客户营销点亮）：一枚 SDF 旗形图按营销状态染色，
      // 旗杆底端锚在企业点位上（bottom-left），视觉上是「在企业头上插旗」。
      // 多旗模式：一个企业达成多个营销阶段时插多面旗，最高档旗插在点位上，
      // 低档旗按 flagIndex 向右侧依次展开。旗子可点击（COMPANY_INTERACTIVE_MAP_LAYERS）。
      id: MAP_LAYER_IDS.companyMarketingFlag,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companyMarketingFlags,
      minzoom: 3,
      filter: marketingFlagFilter,
      layout: {
        'icon-image': 'marketing-flag',
        'icon-size': ['case', ['boolean', ['get', 'selected'], false], 1.3, 1.1],
        'icon-anchor': 'bottom-left',
        'icon-offset': marketingFlagOffsetExpression,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': [
          'case',
          ['boolean', ['get', 'selected'], false],
          ['-', 4, ['get', 'flagIndex']],
          ['-', 2, ['get', 'flagIndex']],
        ],
      },
      paint: {
        'icon-color': marketingColorExpression,
        'icon-opacity': 1,
      },
    },
    {
      id: MAP_LAYER_IDS.companyLabel,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companies,
      minzoom: 5,
      filter: ['all', ['!', ['has', 'point_count']], ['!', ['get', 'overlapMember']]],
      layout: {
        'text-field': ['get', 'mapLabel'],
        'text-size': 11,
        'text-font': ['Noto Sans Medium'],
        'text-offset': [0, 1.15],
        'text-anchor': 'top',
        'text-allow-overlap': false,
      },
      paint: {
        'text-color': '#21394f',
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.7,
        'text-halo-blur': 0.25,
      },
    },
    {
      // 营销契机标记：红色感叹号立在企业点位正上方，是「有契机」的唯一标记
      // （早期那圈绿色柔光垫已去掉，避免与选中光晕、聚合覆盖率环叠在一起发糊）。
      // 定义放在企业图层最后：点位、选中环、标注、旗子、徽标都不会压住它；
      // 同坐标气泡与关系线之后再靠 useMapController 的 moveLayer 提到最顶。
      // 图标是彩色位图（红渐变 + 白描边 + 白色六边形靶点），反光由 useMapController 逐帧换图
      // （updateImage）驱动，所以这里不设 icon-color；偏移 -16.5px 让标记的下半部分悬在点位白环之上，
      // 不压蓝点与标注。
      id: MAP_LAYER_IDS.companyOpportunityMark,
      type: 'symbol',
      source: MAP_SOURCE_IDS.companies,
      minzoom: 3,
      filter: opportunityCompanyFilter,
      layout: {
        'icon-image': 'opportunity-mark',
        'icon-size': ['case', ['boolean', ['get', 'selected'], false], 1.32, 1.12],
        'icon-offset': [0, -16.5],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['case', ['boolean', ['get', 'selected'], false], 3, 2],
      },
      paint: {
        'icon-opacity': 1,
      },
    },
  ];
}

export function buildMapStyle({ clusterCompanies = true } = {}) {
  const publicRoot = publicUrl('');
  return {
    version: 8,
    glyphs: `${publicRoot}assets/fonts/{fontstack}/{range}.pbf`,
    sources: {
      // 底图三件套全部来自 Natural Earth（公有领域，免署名），由
      // tools/build_ne_basemap.py 裁剪生成，不含任何国界/省界数据。
      [MAP_SOURCE_IDS.land]: { type: 'geojson', data: `${publicRoot}data/basemap/land.geojson` },
      [MAP_SOURCE_IDS.lakes]: { type: 'geojson', data: `${publicRoot}data/basemap/lakes.geojson` },
      [MAP_SOURCE_IDS.rivers]: {
        type: 'geojson',
        data: `${publicRoot}data/basemap/rivers.geojson`,
      },
      [MAP_SOURCE_IDS.cities]: {
        type: 'geojson',
        data: `${publicRoot}data/basemap/cities.geojson`,
      },
      // 省名标注点（34 个省级行政区，含台湾/港澳）：取自阿里 DataV GeoAtlas
      // 省级中心（国内口径，此前企业坐标兜底同源），只做名称标注、不画省界。
      [MAP_SOURCE_IDS.provinces]: {
        type: 'geojson',
        data: `${publicRoot}data/basemap/provinces.geojson`,
      },
      // OSM 全国街道级矢量底图（Planetiler 生成，OpenMapTiles schema）。
      // ODbL 许可：地图角落须显示 © OpenStreetMap contributors。
      // 有意不引入 OSM 的 boundary 与 place(city/state/country) 图层：
      // 境界用国内口径数据、城市标注沿用 cities.geojson（含台湾标注逻辑）。
      [MAP_SOURCE_IDS.osmBasemap]: {
        type: 'vector',
        url: `pmtiles://${publicRoot}map/osm-china.pmtiles`,
        // 切片只到 z12，必须显式声明 maxzoom，否则 MapLibre 在 z13+ 会直接放弃该源、
        // 底图整片空白；声明后 z13 以上自动 overzoom（放大 z12 瓦片，路网连续）。
        maxzoom: OSM_BASEMAP_MAX_ZOOM,
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
      // 国界与省界沿用国内口径数据（含台湾、港澳、南海诸岛）。
      [MAP_SOURCE_IDS.chinaBoundaries]: {
        type: 'geojson',
        data: `${publicRoot}data/china-provinces.geojson`,
      },
      [MAP_SOURCE_IDS.shanghaiDistricts]: {
        type: 'geojson',
        data: `${publicRoot}data/shanghai-districts.geojson`,
      },
      // Keep overview clusters only below the street-detail threshold. At z10+
      // every mapped company feature is rendered individually.
      [MAP_SOURCE_IDS.companies]: companiesSourceDef(clusterCompanies),
      // 营销旗子独立数据源：一企多旗（每面旗一个要素），与点位/聚合源解耦。
      [MAP_SOURCE_IDS.companyMarketingFlags]: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },
      [MAP_SOURCE_IDS.companyOverlaps]: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },
      [MAP_SOURCE_IDS.relations]: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },
      // 链外供销对端：没有经纬度，位置由前端按固定像素半径环绕选中企业算出来。
      [MAP_SOURCE_IDS.offChainCompanies]: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },
    },
    layers: [
      {
        id: MAP_LAYER_IDS.background,
        type: 'background',
        paint: { 'background-color': MAP_SEA_COLOR },
      },
      {
        id: MAP_LAYER_IDS.landFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.land,
        paint: { 'fill-color': MAP_NEIGHBOR_LAND_COLOR, 'fill-opacity': 1 },
      },
      {
        id: MAP_LAYER_IDS.chinaProvinceFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.chinaBoundaries,
        paint: { 'fill-color': MAP_CHINA_LAND_COLOR, 'fill-opacity': 1 },
      },
      // OSM 绿地（林地/草地），给陆地加一点生态色。
      {
        id: MAP_LAYER_IDS.osmGreenFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'landcover',
        minzoom: 6,
        filter: ['any', ['==', ['get', 'class'], 'wood'], ['==', ['get', 'class'], 'grass']],
        paint: { 'fill-color': '#e7efdc', 'fill-opacity': 0.6 },
      },
      // OSM 水面（湖、库、宽河道），与 NE 湖泊同色系。
      {
        id: MAP_LAYER_IDS.osmWaterFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'water',
        minzoom: 4,
        filter: ['!=', ['get', 'class'], 'ocean'],
        paint: { 'fill-color': MAP_LAKE_COLOR, 'fill-opacity': 1 },
      },
      // OSM 河流水线（NE 河流覆盖低层级干流，此处补充支流细节）。
      {
        id: MAP_LAYER_IDS.osmWaterwayLine,
        type: 'line',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'waterway',
        minzoom: 6,
        paint: {
          'line-color': MAP_RIVER_COLOR,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.4, 10, 1.1, 14, 2.4],
        },
      },
      {
        id: MAP_LAYER_IDS.lakeFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.lakes,
        paint: { 'fill-color': MAP_LAKE_COLOR, 'fill-opacity': 1 },
      },
      {
        id: MAP_LAYER_IDS.lakeLine,
        type: 'line',
        source: MAP_SOURCE_IDS.lakes,
        paint: { 'line-color': MAP_LAKE_LINE_COLOR, 'line-width': 0.6 },
      },
      {
        id: MAP_LAYER_IDS.riverLine,
        type: 'line',
        source: MAP_SOURCE_IDS.rivers,
        paint: {
          'line-color': MAP_RIVER_COLOR,
          // 干流粗、支流细：scalerank 越小越主干。
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            3,
            ['case', ['<=', ['get', 'rank'], 2], 1.1, 0.5],
            7,
            ['case', ['<=', ['get', 'rank'], 2], 2.4, 1.2],
          ],
        },
      },
      {
        id: MAP_LAYER_IDS.chinaProvinceLine,
        type: 'line',
        source: MAP_SOURCE_IDS.chinaBoundaries,
        paint: {
          'line-color': MAP_PROVINCE_LINE_COLOR,
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.55, 7, 1, 11, 1.5],
          'line-opacity': 0.78,
        },
      },
      // ===== OSM 道路网：先画描边（casing）再画路面，形成常规路网观感 =====
      {
        id: MAP_LAYER_IDS.roadCasingMajor,
        type: 'line',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'transportation',
        minzoom: 5,
        filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false],
        paint: {
          'line-color': '#c9a54f',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.8, 8, 1.6, 12, 3.4, 15, 6],
        },
      },
      {
        id: MAP_LAYER_IDS.roadFillMajor,
        type: 'line',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'transportation',
        minzoom: 5,
        filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false],
        paint: {
          'line-color': [
            'match',
            ['get', 'class'],
            'motorway',
            '#e2972f',
            'trunk',
            '#e8b45c',
            '#f3d992',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.5, 8, 1.1, 12, 2.4, 15, 4.6],
        },
      },
      {
        id: MAP_LAYER_IDS.roadCasingMinor,
        type: 'line',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'transportation',
        minzoom: 7.5,
        filter: ['match', ['get', 'class'], ['secondary', 'tertiary'], true, false],
        paint: {
          'line-color': '#c4bba7',
          'line-width': ['interpolate', ['linear'], ['zoom'], 7.5, 0.5, 10, 1.1, 13, 2.6, 15, 4],
        },
      },
      {
        id: MAP_LAYER_IDS.roadFillMinor,
        type: 'line',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'transportation',
        minzoom: 7.5,
        filter: ['match', ['get', 'class'], ['secondary', 'tertiary'], true, false],
        paint: {
          'line-color': '#fdf3d0',
          'line-width': ['interpolate', ['linear'], ['zoom'], 7.5, 0.35, 10, 0.8, 13, 2, 15, 3.2],
        },
      },
      // 支路/街巷：街道级细节的主体，z10.5 起逐步显现。
      {
        id: MAP_LAYER_IDS.roadFillService,
        type: 'line',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'transportation',
        minzoom: 10.5,
        filter: ['match', ['get', 'class'], ['minor', 'service', 'track'], true, false],
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10.5, 0.35, 13, 1.2, 15, 2.2],
        },
      },
      // 主干道路名，沿路标注。
      // 注：底图切片只到 z12，building（建筑轮廓）图层已无数据源，故不再定义；
      // z12 以上的细节由 MapLibre 自动 overzoom 渲染，避免 3.9GB→1.1GB 之外的额外体积。
      {
        id: MAP_LAYER_IDS.roadNameLabel,
        type: 'symbol',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'transportation_name',
        minzoom: 12.5,
        layout: {
          'text-field': ['coalesce', ['get', 'name'], ['get', 'name:latin']],
          'text-size': 9.5,
          'text-font': ['Noto Sans Regular'],
          'symbol-placement': 'line',
          'text-max-angle': 38,
        },
        paint: {
          'text-color': '#8a8374',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.2,
        },
      },
      // 顶栏区域切换的省份高亮：选中省后该省范围着色（filter 由 useMapController 按短名切换）。
      // 位置与上海区高亮一致（OSM 底图之上、企业图层之下），放大后高亮不会被路网盖住。
      {
        id: MAP_LAYER_IDS.provinceHighlightFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.provinces,
        filter: ['==', ['get', 'name'], '__none__'],
        paint: { 'fill-color': '#1769e0', 'fill-opacity': 0.12 },
      },
      {
        id: MAP_LAYER_IDS.shanghaiDistrictFill,
        type: 'fill',
        source: MAP_SOURCE_IDS.shanghaiDistricts,
        minzoom: 7,
        filter: ['==', ['get', 'name'], '__none__'],
        paint: { 'fill-color': '#1769e0', 'fill-opacity': 0.09 },
      },
      {
        id: MAP_LAYER_IDS.shanghaiDistrictLine,
        type: 'line',
        source: MAP_SOURCE_IDS.shanghaiDistricts,
        minzoom: 7,
        paint: {
          'line-color': '#3589d8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.75, 13, 1.7],
          'line-opacity': 0.6,
        },
      },
      // 省级行政区名称标注（34 个，含台湾/港澳）：全国视图起即完整出现，
      // allow-overlap 保证不被城市名/企业标注挤掉；排在城市名之前（省名更大、层级更高）。
      {
        id: MAP_LAYER_IDS.provinceLabel,
        type: 'symbol',
        source: MAP_SOURCE_IDS.provinces,
        minzoom: 3,
        layout: {
          'text-field': ['get', 'name'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 13, 6, 15, 9, 16],
          'text-font': ['Noto Sans Regular'],
          'text-letter-spacing': 0.35,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#1d3a52',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.8,
          'text-halo-blur': 0.2,
        },
      },
      ...cityLabelLayers,
      // OSM 镇/村级小地名：市级以上由 cities.geojson 提供，此处只补基层地名。
      // 有意排除 city/town 以上的行政区划标注（country/state 隐藏，市名已覆盖）。
      {
        id: MAP_LAYER_IDS.osmTownLabel,
        type: 'symbol',
        source: MAP_SOURCE_IDS.osmBasemap,
        'source-layer': 'place',
        minzoom: 9.5,
        filter: [
          'match',
          ['get', 'class'],
          ['town', 'village', 'suburb', 'neighbourhood', 'quarter', 'hamlet'],
          true,
          false,
        ],
        layout: {
          'text-field': ['coalesce', ['get', 'name'], ['get', 'name:latin']],
          'text-size': 9.5,
          'text-font': ['Noto Sans Regular'],
          'text-anchor': 'top',
          'text-offset': [0, 0.4],
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#7d92a3',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.2,
        },
      },
      {
        id: MAP_LAYER_IDS.relationLines,
        type: 'line',
        source: MAP_SOURCE_IDS.relations,
        paint: {
          // 线色由要素自带（shared/relationTypes 的同一份配色）：供应蓝、经销橙，
          // 与地图图例完全一致；未归类的关联关系回落中性灰。
          'line-color': ['coalesce', ['get', 'lineColor'], RELATION_LINE_FALLBACK],
          'line-width': ['case', ['has', 'offChain'], 1.4, 2.1],
          // 链外对端（无坐标、环绕排布）线更多更密，压淡一点，避免盖住链内关系。
          'line-opacity': ['case', ['has', 'offChain'], 0.5, 0.86],
          'line-dasharray': [1.5, 1.5],
        },
      },
      {
        // 方向箭头：沿虚线等距排布，指向要素坐标的绘制方向 —— 供应指向被选中的企业，
        // 经销由该企业指向经销商（坐标顺序见 mapFeatures.relationEndpoints）。
        // 箭头是 SDF 单色图，按要素 lineColor 染色，和线、图例同色。
        id: MAP_LAYER_IDS.relationArrows,
        type: 'symbol',
        source: MAP_SOURCE_IDS.relations,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 78,
          'icon-image': 'relation-arrow',
          'icon-size': 0.66,
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-padding': 0,
        },
        paint: {
          'icon-color': ['coalesce', ['get', 'lineColor'], RELATION_LINE_FALLBACK],
          'icon-opacity': ['case', ['has', 'offChain'], 0.6, 0.95],
        },
      },
      {
        // 链外供销商：空心蓝色圆圈（白底 + 蓝环），与链上企业的实心蓝点区分。
        // 不吃点击（不在 interactive 图层里），只做 hover 显示名称。
        id: MAP_LAYER_IDS.offChainPoint,
        type: 'circle',
        source: MAP_SOURCE_IDS.offChainCompanies,
        paint: {
          'circle-radius': 5,
          'circle-color': '#ffffff',
          'circle-opacity': 0.92,
          'circle-stroke-color': '#1769e0',
          'circle-stroke-width': 1.8,
          'circle-stroke-opacity': 0.95,
        },
      },
      ...companyLayerDefs(clusterCompanies),
      ...overlapLayers(),
    ],
  };
}
