import * as XLSX from 'xlsx';
import { industryGroupFor } from '../../chainPalette.js';
import { QUALIFICATION_TAGS } from '../../shared/qualifications.js';
import { isSupplyRelation } from '../../shared/relationTypes.js';
import {
  buildShareholderIndex,
  shareholderEntriesFromIndex,
} from '../company/companyShareholders.js';
import { buildMarketingState } from '../marketing/marketingModel.js';

// 管理员入口默认口令。仅用于前端本地演示，不提供真实鉴权能力。
export const ADMIN_PASSWORD = '6,H^Z93vUb(UCa$@37';

const STORAGE_PREFIX = 'baihe-admin-atlas:';
const STORAGE_VERSION = 3;
// localStorage 只存「刷新后首屏够用」的关系量：先按上限截断，配额不足时再降级。
const RELATION_STORAGE_LIMIT = 12000;
const RELATION_STORAGE_FALLBACK = 2000;
// 招投标事件（万条级别）缓存时按企业截断：每家只留最近若干条，
// 保证「是否有招投标」的筛选/统计口径不变，又不撑爆 localStorage。
const BID_STORAGE_LIMIT = 5;
const BID_STORAGE_FALLBACK = 2;

const list = (value) => (Array.isArray(value) ? value : []);
const storage = () =>
  typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;

function storageKey(industryId) {
  return `${STORAGE_PREFIX}${industryGroupFor(industryId)}`;
}

/**
 * 压缩持久化：localStorage 通常只有 5MB，全量企业对象（含重复派生字段）
 * 在 2400 家 + 9000 条关系时会超容。写入时只存原子字段，读取时重建派生字段。
 */
/** 按企业分组保留最近若干条招投标事件（整批事件按日期已经倒序）。 */
function packBidEvents(events, limit) {
  const perCompany = new Map();
  const result = [];
  for (const event of Array.isArray(events) ? events : []) {
    const key = String(event?.creditCode || event?.name || '').trim();
    const count = perCompany.get(key) || 0;
    if (count >= limit) continue;
    perCompany.set(key, count + 1);
    result.push(event);
  }
  return result;
}

function packData(data, options = {}) {
  const companies = data?.companies || [];
  const relationLimit = Number.isFinite(options.relationLimit)
    ? options.relationLimit
    : RELATION_STORAGE_LIMIT;
  const bidLimit = Number.isFinite(options.bidLimit) ? options.bidLimit : BID_STORAGE_LIMIT;
  const inChain = new Set(companies.map((company) => String(company.name || '').trim()));
  const relations = [];
  for (const relation of data?.relations || []) {
    if (relations.length >= relationLimit) break;
    // localStorage 只承担刷新后的首屏：只存供销类（地图关系线口径），且两端
    // 都在企业表里 —— 关系表动辄数十万条，不裁剪会直接撑爆 5MB 配额。
    if (!isSupplyRelation(relation)) continue;
    if (!inChain.has(String(relation.from || '').trim())) continue;
    if (!inChain.has(String(relation.to || '').trim())) continue;
    relations.push({
      f: relation.from,
      t: relation.to,
      y: relation.relationType,
      a: relation.amount,
      s: relation.source,
      d: relation.relDate,
      b: relation.sourceTable,
      x: relation.description,
    });
  }
  return {
    meta: {
      schemaVersion: data?.schemaVersion,
      generatedAt: data?.generatedAt,
      industry: data?.industry,
      industryCode: data?.industryCode,
      source: data?.source,
      stats: data?.stats,
      counts: data?.counts,
      levels: data?.levels,
      positions: data?.positions,
      atlasPalette: data?.atlasPalette,
      // 骨架表的环节顺序随本地缓存一起存，刷新后仍按序号排列。
      chainOrder: data?.chainOrder,
      chainSectors: data?.chainSectors,
      chainTertiary: data?.chainTertiary,
      warnings: data?.warnings,
    },
    companies: companies.map((company) => ({
      i: company.id,
      n: company.name,
      c: company.creditCode,
      h: company.chain,
      s: company.level2,
      // 三级环节（集成电路专有）：s 仍是二级，s3 存三级，解包时按「三级优先」还原归属。
      ...(Array.isArray(company.level3) && company.level3.length ? { s3: company.level3 } : {}),
      l: (company.tags || []).includes('上市企业') ? 1 : 0,
      k: company.stockCode,
      t: company.tier,
      p: company.region?.province,
      y: company.region?.city,
      b: company.businessStatus,
      d: company.domestic,
      g:
        company.location &&
        Number.isFinite(company.location.lng) &&
        Number.isFinite(company.location.lat)
          ? [Number(company.location.lng), Number(company.location.lat)]
          : undefined,
      w: company.address,
      // 营销状态（企业营销信息表解析结果，仅表里有的企业才有）。
      ...(company.marketing ? { m: company.marketing } : {}),
      // 企业资质（7 个「（是/否）」列的为「是」项，如 { highTech: true }）。
      ...(company.qualifications ? { q: company.qualifications } : {}),
      // 对公 / 普惠主动授信（万元）与科技型企业“1+N”评级 / 评分（两张独立小表挂上来的）。
      ...(company.corporateLimit != null ? { cl: company.corporateLimit } : {}),
      ...(company.inclusiveLimit != null ? { il: company.inclusiveLimit } : {}),
      ...(company.techRating ? { tr: company.techRating } : {}),
      ...(company.techRatingScore != null ? { ts: company.techRatingScore } : {}),
    })),
    relations,
    // 资本市场波动事件（几十条级别）随本地缓存一起存，离线也能筛选与展示详情。
    capitalEvents: (data?.capitalEvents || []).map((event) => ({
      n: event.name,
      c: event.creditCode,
      e: event.exchange,
      y: event.type,
      a: event.amount,
      d: event.acceptedAt,
      k: event.stockCode,
      h: event.chain,
      s: event.sector,
      t: event.tierLabel,
    })),
    // 项目信息表事件（数百条级别），同样随本地缓存一起存。
    projectEvents: (data?.projectEvents || []).map((event) => ({
      n: event.name,
      c: event.creditCode,
      y: event.type,
      p: event.projectName,
      d: event.startedAt,
      o: event.note,
    })),
    // 招投标事件（万条级别）：按企业分组只留最近 bidLimit 条，字段压到单字母，
    // 避免 localStorage 配额溢出；命中企业的筛选/统计口径不受截断影响。
    biddingEvents: packBidEvents(data?.biddingEvents, bidLimit).map((event) => ({
      n: event.name,
      c: event.creditCode,
      r: event.role,
      o: event.originalName,
      d: event.date,
      y: event.noticeType,
      t: event.title,
      p: event.projectName,
      v: event.province,
      w: event.city,
      m: event.procurement,
      b: event.budget,
      a: event.amount,
      e: event.tenderee,
      i: event.winner,
      s: event.source,
    })),
    // 债券发行事件（几千条级别）：债券表是全市场口径，本地缓存只留链内企业的记录
    // （未命中的发行人挂不到任何企业上，存下来只会白占配额），再按企业截断。
    bondEvents: packBidEvents(
      (data?.bondEvents || []).filter((event) => inChain.has(String(event?.name || '').trim())),
      bidLimit,
    ).map((event) => ({
      n: event.name,
      c: event.creditCode,
      t: event.title,
      v: event.variety,
      g: event.category,
      a: event.scale,
      s: event.status,
      d: event.acceptedAt,
      u: event.updatedAt,
      p: event.province,
      i: event.industry,
      w: event.underwriter,
      k: event.code,
      m: event.market,
    })),
    // 企业营销信息表记录：企业对象上已带营销状态，这里保留原始记录供合并 / 统计使用。
    marketingRecords: (data?.marketingRecords || []).map((record) => ({
      n: record.name,
      c: record.creditCode,
      y: record.marketed ? 1 : 0,
      a: record.account ? 1 : 0,
      d: record.deposit ? 1 : 0,
      dl: record.depositLevel,
      l: record.loan ? 1 : 0,
      ll: record.loanLevel,
      f: record.fee ? 1 : 0,
      fl: record.feeLevel,
    })),
  };
}

function unpackData(packed) {
  const meta = packed.meta || {};
  const industry = meta.industry || '';
  // 兼容旧存档：副标题曾是「管理员上传」，改为按该环节包含的产品重新生成。
  const atlasPalette = Array.isArray(meta.atlasPalette)
    ? meta.atlasPalette.map((group) => {
        if (!group || (group.note !== '管理员上传' && group.atlas?.note !== '管理员上传')) {
          return group;
        }
        const note = noteFromSectors(group.atlas?.sectors || group.sectors);
        return { ...group, note, atlas: { ...(group.atlas || {}), note } };
      })
    : meta.atlasPalette;
  // 兼容旧存档：早期解析没有清洗信用代码占位符（如「-」），
  // 多家企业会共用同一个 id（如 cp--），营销统计按 id 去重后企业数变少、
  // 详情与营销状态互相覆盖。读取时对重复 id 追加序号，恢复唯一性。
  const seenIds = new Set();
  const companies = (packed.companies || []).map((company, index) => {
    let id = String(company.i || '').trim();
    if (!id) id = `xl-${index + 1}`;
    while (seenIds.has(id)) id = `${id}-${index + 1}`;
    seenIds.add(id);
    return {
      id,
      name: company.n,
      normalizedName: company.n,
      aliases: [company.n],
      creditCode: company.c,
      companyType: company.l ? 'listed' : 'ordinary',
      tags: company.l ? ['上市企业'] : [],
      primaryIndustry: industry,
      industry,
      chain: company.h,
      level1: [company.h],
      level2: company.s,
      ...(Array.isArray(company.s3) && company.s3.length ? { level3: company.s3 } : {}),
      secondaryIndustry: company.h,
      // 归属口径与上传解析一致：有三级环节挂三级，没有才挂二级。
      sector: (company.s3 && company.s3[0]) || company.s?.[0],
      secondarySector: company.s?.[0],
      tertiarySector: (company.s3 && company.s3[0]) || '',
      classifications: ((company.s3 && company.s3.length ? company.s3 : company.s) || []).map(
        (sector) => ({
          chain: company.h,
          sector,
          secondary: company.s?.[0] || '',
          ...(company.s3 && company.s3.length ? { tertiary: sector } : {}),
          source: '管理员上传 Excel',
          confidence: 1,
        }),
      ),
      classificationStatus: 'mapped',
      classificationMethod: '管理员上传',
      ...(company.t ? { tier: company.t } : {}),
      ...(company.k ? { stockCode: company.k } : {}),
      ...(company.b ? { businessStatus: company.b } : {}),
      ...(company.d ? { domestic: company.d } : {}),
      region: company.p ? { province: company.p, city: company.y || '', district: '' } : undefined,
      ...(Array.isArray(company.g)
        ? {
            location: {
              lng: company.g[0],
              lat: company.g[1],
              coordinateSystem: 'Excel 原始坐标',
              precision: 'Excel 经纬度',
              source: '管理员上传 Excel',
            },
            locationStatus: 'verified',
            locationSource: '管理员上传 Excel',
          }
        : { location: undefined, locationStatus: '', locationSource: '' }),
      ...(company.w ? { address: company.w, addressSource: '管理员上传 Excel' } : {}),
      // 营销状态直接还原（企业营销信息表解析结果）。
      ...(company.m ? { marketing: company.m } : {}),
      // 企业资质（高新技术 / 专精特新等）直接还原。
      ...(company.q ? { qualifications: company.q } : {}),
      // 对公 / 普惠主动授信与科技型企业评级（离线兜底时分层分类仍能显示这两列）。
      ...(company.cl != null ? { corporateLimit: company.cl } : {}),
      ...(company.il != null ? { inclusiveLimit: company.il } : {}),
      ...(company.tr ? { techRating: company.tr } : {}),
      ...(company.ts != null ? { techRatingScore: company.ts } : {}),
      mapDisplay: true,
      source: '管理员上传 Excel',
    };
  });
  const relations = (packed.relations || []).map((relation, index) => ({
    id: `xl-rel-${index + 1}`,
    from: relation.f,
    to: relation.t,
    relationType: relation.y,
    relationLabel: relation.y,
    ...(relation.a ? { amount: relation.a } : {}),
    ...(relation.s ? { source: relation.s } : {}),
    ...(relation.d ? { relDate: relation.d } : {}),
    ...(relation.b ? { sourceTable: relation.b } : {}),
    ...(relation.x ? { description: relation.x } : {}),
    scope: 'in-chain',
  }));
  const capitalEvents = (packed.capitalEvents || []).map((event, index) => ({
    id: `cap-local-${index + 1}`,
    name: event.n,
    creditCode: event.c || '',
    exchange: event.e || '',
    type: event.y || '资本事件',
    amount: event.a || '',
    acceptedAt: event.d || '',
    stockCode: event.k || '',
    chain: event.h || '',
    sector: event.s || '',
    tierLabel: event.t || '',
  }));
  const projectEvents = (packed.projectEvents || []).map((event, index) => ({
    id: `prj-local-${index + 1}`,
    name: event.n,
    creditCode: event.c || '',
    type: event.y || '项目',
    projectName: event.p || '',
    startedAt: event.d || '',
    note: event.o || '',
  }));
  const biddingEvents = (packed.biddingEvents || []).map((event, index) => ({
    id: `bid-local-${index + 1}`,
    name: event.n || '',
    creditCode: event.c || '',
    role: event.r || '中标方',
    originalName: event.o || '',
    date: event.d || '',
    noticeType: event.y || '',
    title: event.t || '',
    projectName: event.p || '',
    province: event.v || '',
    city: event.w || '',
    procurement: event.m || '',
    budget: event.b || '',
    amount: event.a || '',
    tenderee: event.e || '',
    winner: event.i || '',
    source: event.s || '',
  }));
  const bondEvents = (packed.bondEvents || []).map((event, index) => ({
    id: `bond-local-${index + 1}`,
    name: event.n || '',
    creditCode: event.c || '',
    title: event.t || '',
    variety: event.v || '',
    category: event.g || '',
    scale: event.a || '',
    status: event.s || '',
    acceptedAt: event.d || '',
    updatedAt: event.u || '',
    province: event.p || '',
    industry: event.i || '',
    underwriter: event.w || '',
    code: event.k || '',
    market: event.m || '',
  }));
  const withEvents = attachBondEvents(
    attachBidEvents(
      attachProjectEvents(attachCapitalEvents(companies, capitalEvents), projectEvents),
      biddingEvents,
    ),
    bondEvents,
  );
  return {
    ...meta,
    atlasPalette,
    // 事件按信用代码/企业名回挂到企业，离线缓存与后端数据同口径。
    companies: withEvents,
    relations,
    capitalEvents,
    projectEvents,
    biddingEvents,
    bondEvents,
  };
}

/** 当前产业链是否已由管理员上传数据覆盖（用于地图营销界面联动）。 */
export function hasAtlasOverride(industryId) {
  const store = storage();
  if (!store || !industryId) return false;
  return Boolean(store.getItem(storageKey(industryId)));
}

/**
 * 读取某个产业链的管理员上传数据源；无上传或数据损坏时返回 null。
 */
export function readAtlasOverride(industryId) {
  const store = storage();
  if (!store || !industryId) return null;
  try {
    const raw = store.getItem(storageKey(industryId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== STORAGE_VERSION) return null;
    if (!Array.isArray(parsed?.data?.companies)) return null;
    return { ...parsed, data: unpackData(parsed.data) };
  } catch {
    return null;
  }
}

/**
 * 写入管理员上传的数据源。保存后由 App 层递增版本号触发全站重读。
 */
export function saveAtlasOverride(
  industryId,
  { fileName, data, uploadedAt, cleared = false, localOnly = false },
) {
  const store = storage();
  if (!store || !industryId) return null;
  const key = storageKey(industryId);
  const build = (relationLimit, bidLimit) => ({
    version: STORAGE_VERSION,
    fileName: String(fileName || (cleared ? '' : '未命名文件')),
    uploadedAt: uploadedAt || new Date().toISOString(),
    industryId: industryGroupFor(industryId),
    // cleared：上传文件被全部删除后的「空数据源」状态，
    // 与「从未上传」（无存档）区分开，避免前端回落到内置静态分片。
    cleared: Boolean(cleared),
    // localOnly：解析结果只在当前浏览器，未写入后端（后端上传失败/超时）。
    // 前台页面只认后端数据源，需在管理面板明确提示，不能当成导入成功。
    localOnly: Boolean(localOnly),
    data: packData(data, { relationLimit, bidLimit }),
  });
  // 配额兜底：关系表 / 招投标事件过大时按上限逐级下调重试，优先保证企业数据能落盘
  // （关系线少几条、招投标详情少展示几条，都不影响「是否命中」的筛选与统计口径）。
  const relationCount = (data?.relations || []).length;
  const bidCount = (data?.biddingEvents || []).length;
  const attempts = [];
  const relationSteps =
    relationCount > RELATION_STORAGE_FALLBACK
      ? [RELATION_STORAGE_LIMIT, RELATION_STORAGE_FALLBACK, 0]
      : [RELATION_STORAGE_LIMIT];
  const bidSteps =
    bidCount > 1000 ? [BID_STORAGE_LIMIT, BID_STORAGE_FALLBACK, 1] : [BID_STORAGE_LIMIT];
  relationSteps.forEach((relationLimit) => {
    bidSteps.forEach((bidLimit) => attempts.push({ relationLimit, bidLimit }));
  });
  let lastError = null;
  for (const { relationLimit, bidLimit } of attempts) {
    const payload = build(relationLimit, bidLimit);
    try {
      store.setItem(key, JSON.stringify(payload));
      return payload;
    } catch (failure) {
      lastError = failure;
    }
  }
  throw lastError || new Error('浏览器本地存储写入失败');
}

export function clearAtlasOverride(industryId) {
  const store = storage();
  if (!store || !industryId) return;
  store.removeItem(storageKey(industryId));
}

// ---- Excel 列识别 -------------------------------------------------------

const normalizeCell = (value) =>
  String(value ?? '')
    // 英文 / 中文引号一并剔除：「科技型企业“1+N”综合评级」在导出的表里
    // 常见中文引号，也有用英文双引号写的版本，只有归一后才能对上同一列。
    .replace(/[（）()\s·.。、“”‘’"'：:_\n\r]/g, '')
    .toLowerCase();

// 字段口径参照《储能__企业信息表_20261127》真实表头。
const COLUMN_ALIASES = {
  name: ['企业名称', '公司名称', '客户名称', '企业', '公司', 'name', 'companyname'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证', 'creditcode'],
  // 一级环节：企业信息表里「一级环节」是权威口径；老模板只有「主要环节」时退用它。
  chain: [
    '一级环节',
    '产业链',
    '一级链',
    '主要环节',
    '主环节',
    '所属环节',
    '环节',
    'chain',
    'level1',
  ],
  // 「主要环节」单列保留，仅作为旧模板的兜底二级口径。
  mainChain: ['主要环节', '主环节', '所属环节'],
  sectorAll: ['全部环节', '所有环节', '环节集合'],
  // 二级环节（权威列）：企业信息表里独立成列，直接作为二级环节。
  sectorExact: ['二级环节'],
  // 三级环节（集成电路专有）：企业归属优先挂三级环节，表里没有该列或本行没填时
  // 才回落到二级环节（见 toCompany 的归属口径）。
  sectorDetail: ['三级环节', '三级节点', '三级链'],
  // 二级环节（兼容列）：老模板用细分领域 / 主营技术定位等列承载二级口径。
  sector: [
    '细分领域',
    '细分行业',
    '子环节',
    '二级链',
    '主营/技术定位',
    '主营技术定位',
    'sector',
    'level2',
  ],
  // 上市口径：储能表用「上市」，算力表用「上市标识」（是 / 否），两种写法都要认。
  listed: [
    '上市',
    '上市标识',
    '是否上市',
    '上市状态',
    '上市与否',
    '企业性质',
    'listed',
    'companytype',
    'type',
  ],
  stockCode: ['证券代码', '股票代码', 'stockcode'],
  province: ['省', '省份', '注册省', '所在省', 'province'],
  city: ['市', '城市', '注册市', '所在市', 'city'],
  // 地图拓客点位：Excel「经纬度」列按「经度,纬度」解析。
  coordinates: ['经纬度', '经纬度坐标', '坐标', 'lnglat', 'coordinates'],
  address: ['注册地址', '地址', '办公地址', '企业地址', 'address'],
  // 分层口径：储能表列名是「分层」，算力表叫「客户分层」（值仍是 头部 / 腰部 / 尾部），
  // 两种列名都要认，否则整档企业对不上、产业图谱显示「头部 0，中部 0，尾部 0」。
  tier: [
    '分层',
    '客户分层',
    '企业分层',
    '分层结果',
    '企业分档',
    '客户分档',
    '梯队',
    '层次',
    '企业层次',
    'tier',
  ],
  status: ['营业状态', '经营状态', 'status'],
  position: ['境内/境外', '境内外', '境内境外'],
  // 企业详情卡片字段：来自管理员上传的企业信息表。
  companyProfile: [
    '公司概况/公司简介',
    '公司简介',
    '公司概况',
    '企业简介',
    '企业概况',
    '简介',
    'profile',
  ],
  mainBusiness: ['主要业务', '主营业务', '主营描述', 'mainbusiness', 'business'],
  // 关键技术：企业信息表里是「技术方向」类的短字段（如「交换机/光传输」「AI服务器/服务器」），
  // 与主营业务分开陈列，便于营销时先看技术标签再读主营描述。
  keyTechnology: ['关键技术', '核心技术', '技术方向', '主营技术', 'keytechnology', 'keytech'],
  actualController: ['实际控制人', '实控人', '控制人', 'controller'],
  executives: ['高管任职/主要人员', '高管任职', '主要人员', '高管情况', '高管', 'executives'],
  // 分层分类的七维分数与总分：以业务上传表为唯一口径，页面不再重算。
  // 表里的分数是通用口径原始分（七维满分合计 100），直接相加即为「总分」。
  scorePosition: ['行业地位'],
  scoreShare: ['市场份额'],
  scoreTech: ['技术壁垒'],
  scoreLinkValue: ['环节价值'],
  scoreScale: ['规模盈利'],
  scorePurity: ['主业纯度'],
  scoreCustomer: ['客户结构'],
  scoreTotal: ['总分', '七维总分', '合计得分'],
};

// 七维分数字段 → 模型维度 key。分数列值为数字或「—」，统一转数值，空/占位视为缺分。
export const TIERING_SCORE_FIELDS = {
  position: 'scorePosition',
  tech: 'scoreTech',
  share: 'scoreShare',
  scale: 'scoreScale',
  customer: 'scoreCustomer',
  linkValue: 'scoreLinkValue',
  purity: 'scorePurity',
};

function parseScoreCell(value) {
  const text = String(value ?? '')
    .replace(/,/g, '')
    .trim();
  if (!text || /^[-—–]+$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

// 资本市场波动表（交易所受理的 IPO / 再融资 / 并购重组事件）。
// 与关系表、企业表分开上传，按统一社会信用代码（其次工商全称）挂到企业上。
const CAPITAL_ALIASES = {
  name: ['工商全称', '企业名称', '公司名称', '工商名称'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证'],
  exchange: ['交易所', '证券市场'],
  type: ['资本波动类型', '资本事件类型', '融资类型', '事件类型'],
  amount: ['拟融资金额(亿元)', '拟融资金额（亿元）', '拟融资金额', '融资金额', '募集资金'],
  acceptedAt: ['受理日期', '受理时间', '申报日期', '事件日期'],
  stockCode: ['证券代码', '股票代码'],
  chain: ['一级环节'],
  sector: ['二级环节'],
  tier: ['分层'],
};

// 项目信息表（企业参与的重大项目：国家级 / 省级 / 专项项目）。
// 与企业表、资本表分开上传，按统一社会信用代码（其次工商全称）挂到企业上。
// 招投标信息表（中标方 / 招标方在公告中的参与记录）。
// 按企业工商名称 + 统一社会信用代码挂到企业 company.biddingEvents，
// 地图「营销契机 → 招投标」筛选、「统计概览 → 招投标」与企业详情卡共用这份数据。
const BID_ALIASES = {
  name: ['企业工商名称', '工商全称', '企业名称', '公司名称', '工商名称'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证'],
  role: ['角色类型'],
  originalName: ['原始名称'],
  date: ['公告日期', '发布日期'],
  noticeType: ['公告类型'],
  title: ['公告标题'],
  projectName: ['项目名称'],
  province: ['省份'],
  city: ['城市'],
  procurement: ['采购方式'],
  budget: ['预算金额'],
  amount: ['中标金额'],
  tenderee: ['招标方(原文)', '招标方（原文）', '招标方'],
  winner: ['中标方(原文)', '中标方（原文）', '中标方'],
  source: ['信息来源'],
};

// 债券信息表（交易所 / 交易商协会受理的债券发行项目：公司债 / ABS / 公募 REITs…）。
// 主体是「发行项目」而非企业名录，按发行人名称挂到 company.bondEvents，
// 地图「营销契机 → 发行债券」筛选、「统计概览 → 发行债券」与企业详情卡共用这份数据。
// 多 sheet 的汇总表（上交所 / 深交所 / 北交所 / 交易商协会）会各自命中一次，
// 解析后按「发行人 + 债券名称 + 受理日期」去重，同一只债券只留一条。
const BOND_ALIASES = {
  name: ['发行人', '发行人名称', '发行主体', '发行方'],
  creditCode: ['统一社会信用代码', '发行人统一社会信用代码', '信用代码'],
  title: ['债券名称', '债券项目名称', '债券全称'],
  variety: ['品种', '债券类别', '债券类型'],
  category: ['产品类别', '资产类别'],
  scale: [
    '计划发行规模(亿元)',
    '计划发行规模（亿元）',
    '申报规模(亿元)',
    '申报规模（亿元）',
    '计划发行金额(亿元)',
    '计划发行金额（亿元）',
    '发行规模',
  ],
  status: ['项目状态', '审核状态'],
  acceptedAt: ['受理日期', '申报日期'],
  updatedAt: ['更新日期', '最新更新日期'],
  province: ['省份(推断)', '省份（推断）', '发行人省份', '省份'],
  industry: ['所属行业'],
  underwriter: ['承销商/管理人', '承销商', '主承销商'],
  code: ['项目编号', '项目ID'],
};

const PROJECT_ALIASES = {
  name: ['工商全称', '企业名称', '公司名称', '工商名称'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证'],
  type: ['项目类型', '项目级别', '项目类别'],
  projectName: ['项目名称', '重大项目', '项目清单'],
  startedAt: [
    '项目开始时间（关键时间）',
    '项目开始时间(关键时间)',
    '项目开始时间',
    '关键时间',
    '开始时间',
  ],
  note: ['备注', '说明'],
};

// 企业营销信息表（已营销 / 已开户 / 已存款 / 已贷款 / 存在中收 / 有重点产品结算 + 各级别）。
// 与关系表、企业表分开上传，按统一社会信用代码（其次工商全称）挂到企业上，
// 地图「营销状态」标签条与详情卡都直接读这份表，不再使用任何演示事件。
const MARKETING_ALIASES = {
  name: ['工商全称', '企业名称', '公司名称', '客户名称', '工商名称'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证'],
  // 「已营销」与「营销中」是同一个阶段，表里两种写法都有。
  marketed: ['已营销', '营销中', '是否营销', '是否营销中', '营销状态'],
  account: ['已开户', '有开户', '是否开户'],
  // 「已存款 / 有存款」同义，档位列有的叫「存款档位」。
  deposit: ['已存款', '有存款', '是否存款', '是否有存款'],
  depositLevel: ['存款级别', '存款等级', '存款分层', '存款档位'],
  loan: ['已贷款', '有贷款', '是否贷款', '是否有贷款'],
  loanLevel: ['贷款级别', '贷款等级', '贷款分层', '贷款档位'],
  fee: ['存在中收', '已中收', '是否中收', '中收', '中间业务收入'],
  feeLevel: ['中收级别', '中收等级', '中间业务收入级别'],
  // 重点产品结算：既可能是「是 / 否」，也可能直接填产品类型（如「云跨行」）。
  settlement: [
    '有重点产品结算',
    '重点产品结算',
    '是否重点产品结算',
    '重点产品结算情况',
    '已重点产品结算',
    '重点结算产品类型',
    '重点结算产品',
    '结算产品类型',
  ],
  settlementLevel: ['重点产品结算级别', '重点产品结算等级', '结算级别', '结算等级', '结算产品级别'],
  // 营销日志：表里唯一的自由文本列（如「2022 年 7 月拜访，10 月开户，2023 年贷款」），
  // 详情卡「营销状态」区块原样展示，不做结构化拆分。
  log: ['营销日志', '营销记录', '营销过程', '营销过程记录', '营销情况', '营销日志/记录'],
};

// 普惠授信额度表（企业名称 / 统一社会信用代码 / 对公主动授信（万）/ 普惠主动授信（万））：
// 分层分类客户清单的「对公主动授信」「普惠主动授信」唯一来源，不再按分层基准 × 七维得分自评估；
// 表里没有的企业留空（页面显示「—」），不推断额度。
const INCLUSIVE_ALIASES = {
  name: ['企业名称', '工商全称', '公司名称', '客户名称', '企业'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证'],
  limit: [
    '普惠主动授信（万）',
    '普惠主动授信(万)',
    '普惠主动授信（万元）',
    '普惠主动授信(万元)',
    '普惠主动授信',
    '普惠授信额度（万）',
    '普惠授信额度（万元）',
    '普惠授信额度',
    '主动授信额度（万）',
    '主动授信（万）',
    '授信额度（万）',
    '授信额度',
  ],
  corporateLimit: [
    '对公主动授信（万）',
    '对公主动授信(万)',
    '对公主动授信（万元）',
    '对公主动授信(万元)',
    '对公主动授信',
    '对公主动授信额度（万）',
    '对公主动授信额度(万)',
    '对公主动授信额度（万元）',
    '对公主动授信额度(万元)',
    '对公主动授信额度',
    '对公授信额度（万）',
    '对公授信额度（万元）',
    '对公授信额度',
    '对公授信（万）',
    '对公授信（万元）',
    '对公授信',
  ],
};

// 科技型企业评级表（企业名称 / 科技型企业“1+N”综合评级 / 科技型企业“1+N”综合评分）：
// 分层分类客户清单的「综合评级」「综合评分」两列直接取这张表，不做二次换算。
const TECH_RATING_ALIASES = {
  name: ['企业名称', '工商全称', '公司名称', '客户名称', '企业'],
  creditCode: ['统一社会信用代码', '信用代码', '统一社会信用代码证'],
  rating: [
    '科技型企业“1+N”综合评级',
    '科技型企业"1+N"综合评级',
    '科技型企业1+N综合评级',
    '“1+N”综合评级',
    '1+N综合评级',
    '科技型企业综合评级',
    '科技型企业评级',
    '综合评级',
  ],
  score: [
    '科技型企业“1+N”综合评分',
    '科技型企业"1+N"综合评分',
    '科技型企业1+N综合评分',
    '“1+N”综合评分',
    '1+N综合评分',
    '科技型企业综合评分',
    '科技型企业评分',
    '综合评分',
  ],
};

// 产业链骨架表（行业 / 序号 / 一级环节 / 二级环节）：只有环节清单，没有企业。
// 它决定一级、二级环节的展示顺序 —— 企业信息表里的环节顺序是按行出现顺序定的，
// 骨架表给了明确的 1、2、3、4，就按序号排。
const SKELETON_ALIASES = {
  industry: ['行业', '产业', '产业链', '行业名称'],
  order: ['序号', '顺序', '排序', '序', '编号'],
  chain: ['一级环节', '产业链环节', '一级节点', '环节名称', '环节'],
  sector: ['二级环节', '二级节点', '细分环节', '环节细分'],
  // 集成电路骨架表多一层「三级环节」：图谱按「二级分组 → 三级节点」展开。
  detail: ['三级环节', '三级节点', '三级链'],
};

// 营销状态列判定：是 / 有 / 已开户 等写法为真，否 / 无 / 未… / 空值为假。
const MARKETING_FALSE_PREFIXES = ['否', '未', '无', '不', '非', '没有', 'no', 'n', 'false', '0'];
const MARKETING_TRUE_VALUES = new Set([
  '是',
  '有',
  '已',
  '已营销',
  '已开户',
  '已存款',
  '已贷款',
  '存在',
  '达成',
  'yes',
  'y',
  'true',
  '1',
  '√',
  '✓',
]);

// 详情卡片长文本字段：不写入 localStorage（避免 5MB 配额），由 IndexedDB 补充。
// topShareholders：该企业前 10 大股东（关系表「股东/股权_股东」解析结果），
// 地图关系线不画股东数据，只在详情卡「股东信息」区块展示。
export const COMPANY_DETAIL_FIELDS = [
  'companyProfile',
  'mainBusiness',
  // 关键技术是短字段，但与企业简介 / 主营业务同属详情卡展示内容，走同一份归档口径，
  // 避免只保存在 localStorage 的企业对象里、刷新后被裁掉。
  'keyTechnology',
  'actualController',
  'executives',
  // 地图点位与地址一并归档，便于早期上传数据从原件补回坐标。
  'location',
  'address',
  'topShareholders',
];

/** 给每家企业附加前 10 大股东（供 IndexedDB 详情归档与详情卡使用）。
 *  关系表动辄数十万条，必须先建一次索引，逐企业扫描全量关系会让导入卡死。 */
export function attachTopShareholders(data) {
  if (!data?.companies?.length) return data || null;
  const index = buildShareholderIndex(data.relations);
  return {
    ...data,
    companies: data.companies.map((company) => ({
      ...company,
      topShareholders: shareholderEntriesFromIndex(company, index),
    })),
  };
}

/** 把 IndexedDB 中归档的详情字段合并回企业对象。 */
export function applyCompanyDetails(data, detailsMap) {
  if (!data || !detailsMap || !Object.keys(detailsMap).length) return data;
  return {
    ...data,
    companies: (data.companies || []).map((company) => {
      const details = detailsMap[company.id] || detailsMap[company.name] || {};
      const merged = { ...company };
      let changed = false;
      COMPANY_DETAIL_FIELDS.forEach((field) => {
        if (!merged[field] && details[field]) {
          merged[field] = details[field];
          changed = true;
        }
      });
      return changed ? merged : company;
    }),
  };
}

const RELATION_ALIASES = {
  anchor: ['企业名称', '公司', 'name', 'companyname'],
  customer: ['客户名称', '客户企业', '客户', 'customer'],
  supplier: ['供应商名称', '供应商企业', '供应商', 'supplier'],
  shareholder: ['股东名称', '股东', 'shareholder'],
  investee: ['被投企业', '被投资企业', '投资企业', 'investee'],
  amount: ['合作金额(万元)', '合作金额（万元）', '合作金额', '投资金额(万元)', '认缴出资额(万元)'],
  ratio: ['占比(%)', '占比（%）', '占比', '出资比例', '投资比例'],
  date: ['最后关联日期', '关联日期', '出资日期', '成立日期'],
  source: ['数据来源', '来源', 'source'],
  detail: ['说明', '备注', '项目/备注'],
};

// 「上市」列的口径：主表用「是 / 否」，其他行业表常见「上市公司 / A股 / 港股 / 科创板」
// 或「未上市 / 非上市 / 无」等写法，这里统一归一成布尔值。
const LISTED_TRUE = new Set(['上市', '是', 'yes', 'y', 'true', '1', 'a股', '上市公司', '已上市']);
const LISTED_FALSE_PREFIXES = [
  '否',
  '未上市',
  '非上市',
  '不上市',
  '无',
  'no',
  'n',
  'false',
  '0',
  '未挂牌',
];
const LISTED_TRUE_HINTS = [
  '上市',
  'a股',
  'h股',
  '港股',
  '美股',
  '科创板',
  '创业板',
  '北交所',
  '主板',
  '中小板',
];

function isListedValue(raw) {
  const key = normalizeCell(raw);
  if (!key) return false;
  if (LISTED_TRUE.has(key)) return true;
  if (LISTED_FALSE_PREFIXES.some((word) => key.startsWith(word))) return false;
  return LISTED_TRUE_HINTS.some((word) => key.includes(word));
}
// 分层口径：企业信息表里同一档常见多种写法（「腰部」「腰部企业」「腰部层级」），
// 统一归一为 leader / core / tail 三档；「未评级 / 待定 / 不评级」保持无分层。
const TIER_ALIASES = [
  ['leader', ['头部', '龙头', '龙一', '头部企业', '龙头企业']],
  ['core', ['骨干', '腰部', '中部', '核心', '骨干企业', '腰部企业', '中部企业']],
  ['tail', ['长尾', '尾部', '长尾企业', '尾部企业']],
];

function parseTier(raw) {
  const key = normalizeCell(raw);
  if (!key) return '';
  const hit = TIER_ALIASES.find(([, aliases]) => aliases.some((alias) => key.startsWith(alias)));
  return hit ? hit[0] : '';
}

// 回导出用：与地图标签条的三档名称保持一致（龙头 / 腰部 / 长尾）。
const TIER_EXPORT_LABELS = { leader: '龙头', core: '腰部', tail: '长尾' };

const PALETTE_COLORS = [
  '#1769e0',
  '#0b6e8a',
  '#4b79aa',
  '#bd8968',
  '#0f6e56',
  '#687db0',
  '#ba7517',
  '#4d9b8d',
  '#534ab7',
  '#7c8da0',
  '#2e7d8f',
  '#8a6a3d',
];

// 企业资质列（高新技术 / 科技型中小 / 专精特新小巨人 / 专精特新中小 /
// 国家技术创新示范 / 国家级制造业单项冠军 / 创新型中小）：表头带「（是/否）」，
// 由 QUALIFICATION_TAGS 统一维护列名，解析结果写到 company.qualifications。
const QUALIFICATION_TRUE_VALUES = new Set([
  '是',
  '有',
  '√',
  '✓',
  'true',
  'yes',
  'y',
  '1',
  '符合',
  '已认定',
  '认定',
]);
const QUALIFICATION_FALSE_PREFIXES = [
  '否',
  '无',
  '未',
  '不',
  '非',
  '没有',
  'no',
  'n',
  'false',
  '0',
];

// 资质列判定：是 / 有 / √ 为真；否 / 无 / 未… / 空为假。
function isQualificationYes(value) {
  const key = normalizeCell(value);
  if (!key) return false;
  if (QUALIFICATION_TRUE_VALUES.has(key)) return true;
  if (QUALIFICATION_FALSE_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix))) {
    return false;
  }
  // 「是（有效期至…）」这类带说明的写法：含「是 / 有」即按达成处理。
  return key.includes('是') || key.includes('有');
}

/**
 * 资质列挑列：表头常见「高新技术企业（是/否）」以及多打一个括号的
 * 「专精特新中小企业（是/否））」，归一后都是「…企业是否」。
 * 先按别名精确匹配，再按「列名以别名开头」兜底，避免表头后缀差异漏列。
 */
function pickQualificationColumn(header, aliases) {
  const exact = pickColumn(header, aliases);
  if (exact !== undefined) return exact;
  const cells = header.map((cell) => normalizeCell(cell));
  const keys = aliases
    .map((alias) => normalizeCell(alias))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const index = cells.findIndex((cell) => cell.startsWith(key));
    if (index >= 0) return index;
  }
  return undefined;
}

/** 按 QUALIFICATION_TAGS 挑出企业信息表里的资质列（下标），无任何资质列返回空对象。 */
function qualificationColumns(header) {
  const columns = {};
  QUALIFICATION_TAGS.forEach((tag) => {
    const index = pickQualificationColumn(header, tag.aliases);
    if (index !== undefined) columns[tag.key] = index;
  });
  return columns;
}

function parseQualifications(row, qualColumns) {
  if (!qualColumns || !Object.keys(qualColumns).length) return null;
  const result = {};
  Object.entries(qualColumns).forEach(([key, index]) => {
    if (isQualificationYes(cellValue(row, index))) result[key] = true;
  });
  return Object.keys(result).length ? result : null;
}

function fieldFor(header, aliases) {
  const key = normalizeCell(header);
  if (!key) return false;
  return aliases.some((alias) => normalizeCell(alias) === key);
}

/**
 * 按「别名的书写顺序」挑列，而不是按 Excel 的列顺序。
 * 企业信息表里可能同时存在「主要环节」「一级环节」「全部环节」「二级环节」，
 * 旧口径（主要环节/全部环节）列在前面但不能用作一级/二级环节：
 * 一级口径必须优先取「一级环节」，二级口径优先取「二级环节」。
 */
function pickColumn(header, aliases) {
  for (const alias of aliases) {
    const key = normalizeCell(alias);
    if (!key) continue;
    const index = header.findIndex((cell) => normalizeCell(cell) === key);
    if (index >= 0) return index;
  }
  return undefined;
}

function findHeaderRow(rows, aliases) {
  for (let index = 0; index < Math.min(rows.length, 12); index += 1) {
    const cells = list(rows[index]);
    const matched = cells.filter((cell) =>
      Object.values(aliases).some((group) => fieldFor(cell, group)),
    ).length;
    if (matched >= 2) return index;
  }
  return -1;
}

function cellValue(row, index) {
  if (index === undefined || index === null) return '';
  return String(row?.[index] ?? '').trim();
}

/**
 * 信用代码清洗：Excel 里常见「-」「/」「—」等占位符，若直接拼进企业 id
 * 会让占位符企业全部挤在同一个 id 上（营销统计按 id 去重后数量变少、
 * 详情与营销状态互相覆盖）。占位符视为无代码，回退到行号唯一 id。
 */
export function cleanCreditCode(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (/^[-—–_/\\.,，。;；:：\s]+$/.test(text)) return '';
  return text;
}

/** Excel 经纬度列：「经度,纬度」，兼容中英文逗号与空格分隔。 */
export function parseCoordinateCell(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const match = text.match(/^(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lng = Number(match[1]);
  const lat = Number(match[2]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return {
    lng,
    lat,
    coordinateSystem: 'Excel 原始坐标',
    precision: 'Excel 经纬度',
    source: '管理员上传 Excel',
  };
}

function splitSectors(value, options = {}) {
  // 权威环节列（一级 / 二级 / 三级环节）是单值列，且环节名本身可能带斜杠
  //（如「配套/外围环节」），这类列不把「/」当分隔符；只有「全部环节」这类
  // 多值列才按 / 拆分。
  const pattern = options.keepSlash ? /[;；、,，\n\r]/ : /[;；、,，\n\r/]/;
  return String(value || '')
    .split(pattern)
    .map((item) => item.trim())
    .filter(Boolean);
}

function companyColumns(header) {
  const columns = {};
  Object.entries(COLUMN_ALIASES).forEach(([field, aliases]) => {
    const index = pickColumn(header, aliases);
    if (index !== undefined) columns[field] = index;
  });
  const qualifications = qualificationColumns(header);
  if (Object.keys(qualifications).length) columns.qualifications = qualifications;
  return columns;
}

function toCompany(row, columns, index, industryLabel) {
  const name = cellValue(row, columns.name);
  if (!name) return null;
  const mainChain = cellValue(row, columns.mainChain);
  // 一级环节直接取表里的「一级环节」；老模板没有该列时回落到「主要环节」。
  const chain = cellValue(row, columns.chain) || mainChain || '待研判';
  const creditCode = cleanCreditCode(cellValue(row, columns.creditCode));
  const province = cellValue(row, columns.province);
  const city = cellValue(row, columns.city);
  const listed = isListedValue(cellValue(row, columns.listed));
  const tierRaw = cellValue(row, columns.tier);
  const tier = parseTier(tierRaw);
  const stockCode = cellValue(row, columns.stockCode);
  const status = cellValue(row, columns.status);
  const position = cellValue(row, columns.position);
  const point = parseCoordinateCell(cellValue(row, columns.coordinates));
  const address = cellValue(row, columns.address);
  const details = {};
  COMPANY_DETAIL_FIELDS.forEach((field) => {
    const value = cellValue(row, columns[field]);
    if (value) details[field] = value;
  });
  // 7 个资质列（是/否）：只保留为「是」的项，全部为否时不写字段，减小落库体积。
  const qualifications = parseQualifications(row, columns.qualifications);
  // 七维分数：以表内列为准。任一维有数字就带 tierScores；总分列优先，
  // 缺失时由评分模型按七维求和兜底（不用模型规则重算）。
  const tierScores = {};
  Object.entries(TIERING_SCORE_FIELDS).forEach(([key, field]) => {
    const score = parseScoreCell(cellValue(row, columns[field]));
    if (score != null) tierScores[key] = score;
  });
  const sheetTotal = parseScoreCell(cellValue(row, columns.scoreTotal));
  if (sheetTotal != null) tierScores.total = sheetTotal;
  // 只要表里存在分数列就带上 tierScores（可能为空对象）：空对象表示表里该行是「—」，
  // 页面应显示「—」而不是偷偷用模型重算出一个分数。
  const hasScoreColumns =
    columns.scoreTotal !== undefined ||
    Object.values(TIERING_SCORE_FIELDS).some((field) => columns[field] !== undefined);

  // 二级口径优先级：表里的「二级环节」→「全部环节」→「细分领域/主营定位」，
  // 最后回落到「主要环节」，保证新老模板都能解析出可用的二级环节。
  let sectors = splitSectors(cellValue(row, columns.sectorExact), { keepSlash: true });
  if (!sectors.length) sectors = splitSectors(cellValue(row, columns.sectorAll));
  if (!sectors.length) sectors = splitSectors(cellValue(row, columns.sector));
  if (!sectors.length) sectors = [mainChain || '细分环节待补齐'];
  // 三级口径（集成电路专有）：这三张表把环节拆成「一级 / 二级 / 三级」三层。
  // 归属以三级为准 —— 只有本行没填三级环节的企业，才挂到它的二级环节下。
  const tertiarySectors = splitSectors(cellValue(row, columns.sectorDetail), { keepSlash: true });
  const nodeSectors = tertiarySectors.length ? tertiarySectors : sectors;

  return {
    id: creditCode ? `cp-${creditCode}` : `xl-${index + 1}`,
    name,
    normalizedName: name,
    aliases: [name],
    creditCode,
    companyType: listed ? 'listed' : 'ordinary',
    tags: listed ? ['上市企业'] : [],
    primaryIndustry: industryLabel,
    industry: industryLabel,
    chain,
    level1: [chain],
    level2: sectors,
    // 三级环节原样保留：地图/详情卡要能同时展示「二级 + 三级」两层。
    ...(tertiarySectors.length ? { level3: tertiarySectors } : {}),
    secondaryIndustry: chain,
    // 归属节点：有三级环节的企业挂三级，没有的才挂二级。
    sector: nodeSectors[0],
    secondarySector: sectors[0],
    tertiarySector: tertiarySectors[0] || '',
    // 多环节企业保留多重归属，与平台既有 classifications 口径一致。
    // secondary 记二级环节，图谱据此把三级节点归到二级分组下。
    classifications: nodeSectors.map((sector, sectorIndex) => ({
      chain,
      sector,
      secondary: sectors[sectorIndex] || sectors[0] || '',
      ...(tertiarySectors.length ? { tertiary: sector } : {}),
      source: '管理员上传 Excel',
      confidence: 1,
    })),
    classificationStatus: 'mapped',
    classificationMethod: '管理员上传',
    classificationSource: '管理员上传 Excel',
    ...(tier ? { tier } : {}),
    ...(hasScoreColumns ? { tierScores, scoreSource: '管理员上传 Excel' } : {}),
    ...(qualifications ? { qualifications } : {}),
    ...(stockCode ? { stockCode } : {}),
    ...(status ? { businessStatus: status } : {}),
    ...(position ? { domestic: position } : {}),
    region: province || city ? { province, city, district: '' } : undefined,
    ...(point
      ? { location: point, locationStatus: 'verified', locationSource: '管理员上传 Excel' }
      : { location: undefined, locationStatus: '', locationSource: '' }),
    ...(address ? { address, addressSource: '管理员上传 Excel' } : {}),
    mapDisplay: true,
    source: '管理员上传 Excel',
    ...details,
  };
}

// 直接消费已转换好的二维数组：调用方已经为识别表头做了一次 sheet_to_json，
// 再重建工作簿转换一次会让大表（数十万行）的解析时间和内存翻倍。
function parseCompanyRows(rows, industryLabel, sheetName = '') {
  const headerIndex = findHeaderRow(rows, COLUMN_ALIASES);
  if (headerIndex < 0 || pickColumn(list(rows[headerIndex]), COLUMN_ALIASES.name) === undefined) {
    throw new Error('未找到「企业名称」表头，请使用模板或检查列名');
  }
  const columns = companyColumns(list(rows[headerIndex]));
  const seen = new Set();
  const companies = [];
  rows.slice(headerIndex + 1).forEach((row) => {
    const company = toCompany(row, columns, companies.length, industryLabel);
    if (!company || seen.has(company.name)) return;
    seen.add(company.name);
    companies.push(company);
  });
  if (!companies.length) throw new Error('Excel 中没有解析到任何企业，请检查「企业名称」列');
  return { companies, sheetName };
}

/** 表头是否属于「资本市场波动表」：必须有「资本波动类型」+ 企业全称两列。 */
function isCapitalSheet(header) {
  return (
    pickColumn(header, CAPITAL_ALIASES.type) !== undefined &&
    pickColumn(header, CAPITAL_ALIASES.name) !== undefined
  );
}

/** 表头是否属于「招投标信息表」：必须有「角色类型」+「项目名称」+ 企业全称三列。
 *  项目信息表也有「项目名称」，但没有「角色类型」，据此区分两者。 */
function isBidSheet(header) {
  return (
    pickColumn(header, BID_ALIASES.role) !== undefined &&
    pickColumn(header, BID_ALIASES.projectName) !== undefined &&
    pickColumn(header, BID_ALIASES.name) !== undefined
  );
}

/** 表头是否属于「债券信息表」：必须有「发行人」+「债券名称」两列。
 *  企业信息表用的是「工商全称 / 企业名称」，招投标表用的是「招标方 / 中标方」，
 *  都不会带「发行人」，因此不会被误判。 */
function isBondSheet(header) {
  return (
    pickColumn(header, BOND_ALIASES.name) !== undefined &&
    pickColumn(header, BOND_ALIASES.title) !== undefined
  );
}

/** 表头是否属于「项目信息表」：必须有「项目名称」+ 企业全称两列。
 *  企业信息表没有「项目名称」列，因此不会被误判；资本表用的是「资本波动类型」。 */
function isProjectSheet(header) {
  return (
    pickColumn(header, PROJECT_ALIASES.projectName) !== undefined &&
    pickColumn(header, PROJECT_ALIASES.name) !== undefined
  );
}

/** 拟融资金额：统一成「亿元」数值字符串，0 / 缺失返回空串（并购重组常无金额）。 */
function normalizeCapitalAmount(value) {
  const text = String(value ?? '')
    .replace(/[,，\s]/g, '')
    .trim();
  if (!text) return '';
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0) return '';
  return String(Math.round(number * 10000) / 10000);
}

/** 按别名表挑列（事件类表共用：资本表、项目表结构一致）。 */
function columnsFor(header, aliases) {
  const columns = {};
  Object.entries(aliases).forEach(([field, group]) => {
    const index = pickColumn(header, group);
    if (index !== undefined) columns[field] = index;
  });
  return columns;
}

/** 项目开始时间：Excel 日期序列（如 45309）转 YYYY-MM-DD，已经是文本的原样保留。 */
function isoDate(year, month, day) {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const pad = (value, size = 2) => String(value).padStart(size, '0');
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/**
 * 事件日期统一成 ISO（2024-01-17）。
 * 表格里三种写法都要吃下：文本日期（2024-01-17）、Excel 序列号（45309）、
 * 日期单元格（cellDates + raw:false 转出来是「1/17/24」这种本地化短日期）。
 * 认不出的原样返回，宁可显示原值也不瞎猜。
 */
function normalizeEventDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return isoDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }
  const text = String(value ?? '').trim();
  if (!text) return '';
  // 本地化短日期：1/17/24、01/17/2024
  const short = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (short) {
    const year = short[3].length === 2 ? 2000 + Number(short[3]) : Number(short[3]);
    const normalized = isoDate(year, Number(short[1]), Number(short[2]));
    if (normalized) return normalized;
  }
  if (!/^\d{5}(?:\.\d+)?$/.test(text)) return text;
  const serial = Number(text);
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return text;
  const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
  return date.toISOString().slice(0, 10);
}

/** 表头是否属于「普惠授信额度表」：企业名称 + 授信额度列（对公 / 普惠任一），且没有环节列。
 *  企业信息表带「一级环节 / 二级环节」，不会被误判；项目表用的是「申请授信」。 */
function isInclusiveLimitSheet(header) {
  if (pickColumn(header, INCLUSIVE_ALIASES.name) === undefined) return false;
  const hasLimit =
    pickColumn(header, INCLUSIVE_ALIASES.limit) !== undefined ||
    pickColumn(header, INCLUSIVE_ALIASES.corporateLimit) !== undefined;
  if (!hasLimit) return false;
  return pickColumn(header, COLUMN_ALIASES.chain) === undefined;
}

/** 表头是否属于「科技型企业评级表」：企业名称 + 评级 / 评分列，且没有环节列。 */
function isTechRatingSheet(header) {
  if (pickColumn(header, TECH_RATING_ALIASES.name) === undefined) return false;
  const hasRating = pickColumn(header, TECH_RATING_ALIASES.rating) !== undefined;
  const hasScore = pickColumn(header, TECH_RATING_ALIASES.score) !== undefined;
  return (hasRating || hasScore) && pickColumn(header, COLUMN_ALIASES.chain) === undefined;
}

/** 普惠授信额度（单位：万元）。支持单值（「5,000」「5000 万」「1 亿」）与
 *  区间（「0-6000」「5000-1亿」）：单值返回万元数值；区间两端折算为万元后
 *  返回「下限-上限」字符串；空值、占位符（—）与无法识别的写法返回 null。 */
export function parseLimitWan(value) {
  const text = String(value ?? '').replace(/[,，\s元]/g, '');
  if (!text) return null;
  const single = /^(\d+(?:\.\d+)?)(亿|万)?$/.exec(text);
  if (single) {
    let amount = Number(single[1]);
    if (single[2] === '亿') amount *= 10000;
    return Number.isFinite(amount) ? amount : null;
  }
  const range = /^(\d+(?:\.\d+)?)(亿|万)?[-~～—–至](\d+(?:\.\d+)?)(亿|万)?$/.exec(text);
  if (!range) return null;
  const scale = (unit) => (unit === '亿' ? 10000 : 1);
  const low = Number(range[1]) * scale(range[2]);
  const high = Number(range[3]) * scale(range[4]);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  const fmt = (amount) =>
    Number.isInteger(amount) ? String(amount) : String(Number(amount.toFixed(4)));
  return `${fmt(low)}-${fmt(high)}`;
}

function parseInclusiveLimitRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, INCLUSIVE_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), INCLUSIVE_ALIASES);
  const records = [];
  const indexByKey = new Map();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    if (!name) return;
    const limitWan = parseLimitWan(cellValue(row, columns.limit));
    const corporateLimitWan = parseLimitWan(cellValue(row, columns.corporateLimit));
    if (limitWan == null && corporateLimitWan == null) return;
    const record = {
      id: `limit-${sheetName || 'inclusive'}-${records.length + 1}`,
      name,
      creditCode: cleanCreditCode(cellValue(row, columns.creditCode)),
      ...(limitWan != null ? { limitWan } : {}),
      ...(corporateLimitWan != null ? { corporateLimitWan } : {}),
    };
    // 一家企业一行；同一企业重复出现时后一行覆盖前一行（以最新填报为准）。
    const key = techCreditKey(record);
    if (indexByKey.has(key)) {
      records[indexByKey.get(key)] = { ...record, id: records[indexByKey.get(key)].id };
      return;
    }
    indexByKey.set(key, records.length);
    records.push(record);
  });
  return records;
}

function parseTechRatingRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, TECH_RATING_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), TECH_RATING_ALIASES);
  const records = [];
  const indexByKey = new Map();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    if (!name) return;
    const rating = cellValue(row, columns.rating);
    const scoreText = String(cellValue(row, columns.score) || '').replace(/[,，\s分]/g, '');
    const score = /^-?\d+(?:\.\d+)?$/.test(scoreText) ? Number(scoreText) : null;
    if (!rating && score == null) return;
    const record = {
      id: `rating-${sheetName || 'tech'}-${records.length + 1}`,
      name,
      creditCode: cleanCreditCode(cellValue(row, columns.creditCode)),
      rating,
      score,
    };
    const key = techCreditKey(record);
    if (indexByKey.has(key)) {
      records[indexByKey.get(key)] = { ...record, id: records[indexByKey.get(key)].id };
      return;
    }
    indexByKey.set(key, records.length);
    records.push(record);
  });
  return records;
}

/** 评级 / 额度记录的去重键：信用代码优先，没有代码时退到工商全称（归一化后）。 */
function techCreditKey(record) {
  const code = String(record?.creditCode || '').trim();
  if (code) return `c:${code}`;
  return `n:${normalizeCell(record?.name)}`;
}

/**
 * 把「普惠授信额度」「科技型企业评级」两张表挂到企业对象上：
 * 对公主动授信（corporateLimit，单位万元）、普惠主动授信（inclusiveLimit，单位万元）、
 * 科技型企业“1+N”综合评级（techRating）与综合评分（techRatingScore）。
 * 表里没有的企业不加字段，页面显示「—」。
 */
export function attachTechCredit(companies, { inclusiveLimits = [], techRatings = [] } = {}) {
  if (!Array.isArray(companies) || !companies.length) return companies;
  const index = (records) => {
    const byCode = new Map();
    const byName = new Map();
    (Array.isArray(records) ? records : []).forEach((record) => {
      const code = String(record?.creditCode || '').trim();
      if (code) byCode.set(code, record);
      const name = normalizeCell(record?.name);
      if (name) byName.set(name, record);
    });
    return { byCode, byName };
  };
  const limits = index(inclusiveLimits);
  const ratings = index(techRatings);
  const lookup = (bucket, company) => {
    const code = String(company?.creditCode || '').trim();
    const name = normalizeCell(company?.name);
    return (code && bucket.byCode.get(code)) || (name && bucket.byName.get(name)) || null;
  };
  return companies.map((company) => {
    const limit = lookup(limits, company);
    const rating = lookup(ratings, company);
    if (!limit && !rating) return company;
    return {
      ...company,
      ...(limit && limit.limitWan != null ? { inclusiveLimit: limit.limitWan } : {}),
      ...(limit && limit.corporateLimitWan != null
        ? { corporateLimit: limit.corporateLimitWan }
        : {}),
      ...(rating
        ? {
            ...(rating.rating ? { techRating: rating.rating } : {}),
            ...(rating.score == null ? {} : { techRatingScore: rating.score }),
          }
        : {}),
    };
  });
}

/** 表头是否属于「企业营销信息表」：企业全称 + 至少两个营销状态列。
 *  企业信息表没有「已营销 / 已开户 / 已存款 / 已贷款 / 存在中收 / 有重点产品结算」这些列，
 *  不会误判。 */
function isMarketingSheet(header) {
  if (pickColumn(header, MARKETING_ALIASES.name) === undefined) return false;
  const statusFields = ['marketed', 'account', 'deposit', 'loan', 'fee', 'settlement'];
  const hits = statusFields.filter(
    (field) => pickColumn(header, MARKETING_ALIASES[field]) !== undefined,
  ).length;
  return hits >= 2;
}

/** 表头是否属于「产业链骨架表」：一级环节列 + 序号（或行业）列，且没有企业名称列。
 *  企业信息表同样带「一级环节」，但它有「企业名称」，不会被认成骨架表。 */
function isSkeletonSheet(header) {
  if (pickColumn(header, SKELETON_ALIASES.chain) === undefined) return false;
  if (pickColumn(header, COLUMN_ALIASES.name) !== undefined) return false;
  return (
    pickColumn(header, SKELETON_ALIASES.order) !== undefined ||
    pickColumn(header, SKELETON_ALIASES.industry) !== undefined
  );
}

/** 多张骨架表的「三级环节」结构合并：一级 / 二级同名合并，三级按出现顺序去重。 */
function mergeChainTertiary(target, source) {
  if (!source || typeof source !== 'object') return target;
  Object.entries(source).forEach(([chain, groups]) => {
    const chainId = chainKey(chain);
    if (!chainId || !groups || typeof groups !== 'object') return;
    const existingChain = Object.keys(target).find((name) => chainKey(name) === chainId) || chain;
    if (!target[existingChain]) target[existingChain] = {};
    const bucket = target[existingChain];
    Object.entries(groups).forEach(([parent, items]) => {
      const parentId = chainKey(parent);
      if (!parentId) return;
      const existingParent =
        Object.keys(bucket).find((name) => chainKey(name) === parentId) || parent;
      if (!bucket[existingParent]) bucket[existingParent] = [];
      (Array.isArray(items) ? items : []).forEach((item) => {
        const itemId = chainKey(item);
        if (!itemId) return;
        if (bucket[existingParent].some((value) => chainKey(value) === itemId)) return;
        bucket[existingParent].push(item);
      });
    });
  });
  return target;
}

/**
 * 骨架表 → 一级环节顺序 + 每个一级环节下的二级环节顺序 + 三级环节结构。
 * 行按「序号」升序；序号缺失时保持原行序。二级、三级环节跟着一级环节一起收集，
 * 同一环节内按行序去重，供图谱按骨架表的先后展开。
 */
function parseSkeletonRows(rows) {
  const headerIndex = findHeaderRow(rows, SKELETON_ALIASES);
  if (headerIndex < 0) return { chainOrder: [], chainSectors: {}, chainTertiary: {} };
  const columns = columnsFor(list(rows[headerIndex]), SKELETON_ALIASES);
  const entries = [];
  rows.slice(headerIndex + 1).forEach((row, index) => {
    const label = cellValue(row, columns.chain);
    if (!label) return;
    const rawOrder = Number(cellValue(row, columns.order));
    entries.push({
      label,
      sector: columns.sector === undefined ? '' : cellValue(row, columns.sector),
      detail: columns.detail === undefined ? '' : cellValue(row, columns.detail),
      // 序号不是数字（如「一」「二」或空）时排到有数字的后面，行内顺序兜底。
      order: Number.isFinite(rawOrder) ? rawOrder : Number.POSITIVE_INFINITY,
      index,
    });
  });
  entries.sort((a, b) => a.order - b.order || a.index - b.index);
  const seen = new Set();
  const chainOrder = [];
  const sectorMap = new Map();
  // 三级环节按「一级 → 二级 → 三级」保序收集；二级为空的行走 __none__ 桶。
  const tertiaryMap = new Map();
  entries.forEach((entry) => {
    const key = normalizeCell(entry.label);
    if (!key) return;
    if (!seen.has(key)) {
      seen.add(key);
      chainOrder.push(entry.label);
      sectorMap.set(key, { chain: entry.label, sectors: [], seen: new Set() });
    }
    if (!entry.sector) return;
    const bucket = sectorMap.get(key);
    const sectorKey = chainKey(entry.sector);
    if (!sectorKey || bucket.seen.has(sectorKey)) return;
    bucket.seen.add(sectorKey);
    bucket.sectors.push(entry.sector);
  });
  entries.forEach((entry) => {
    if (!entry.detail) return;
    const key = normalizeCell(entry.label);
    if (!key) return;
    if (!tertiaryMap.has(key)) tertiaryMap.set(key, { chain: entry.label, groups: new Map() });
    const bucket = tertiaryMap.get(key);
    const groupKey = chainKey(entry.sector) || '__none__';
    if (!bucket.groups.has(groupKey)) {
      bucket.groups.set(groupKey, {
        label: entry.sector || '',
        items: [],
        seen: new Set(),
      });
    }
    const group = bucket.groups.get(groupKey);
    const itemKey = chainKey(entry.detail);
    if (!itemKey || group.seen.has(itemKey)) return;
    group.seen.add(itemKey);
    group.items.push(entry.detail);
  });
  const chainSectors = {};
  sectorMap.forEach((bucket) => {
    if (bucket.sectors.length) chainSectors[bucket.chain] = bucket.sectors;
  });
  const chainTertiary = {};
  tertiaryMap.forEach((bucket) => {
    const groups = {};
    bucket.groups.forEach((group) => {
      if (group.label && group.items.length) groups[group.label] = group.items;
    });
    if (Object.keys(groups).length) chainTertiary[bucket.chain] = groups;
  });
  return { chainOrder, chainSectors, chainTertiary };
}

/** 骨架表收集到的二级环节按一级环节名对齐；名称差一两个字时用公共前缀兜底。 */
function skeletonSectorsFor(chain, chainSectors) {
  if (!chainSectors || typeof chainSectors !== 'object') return [];
  const key = chainKey(chain);
  if (!key) return [];
  const names = Object.keys(chainSectors);
  const exact = names.find((name) => chainKey(name) === key);
  if (exact) return chainSectors[exact] || [];
  let best;
  let bestShared = 0;
  names.forEach((name) => {
    const other = chainKey(name);
    let shared = 0;
    while (shared < key.length && shared < other.length && key[shared] === other[shared]) {
      shared += 1;
    }
    // 与一级环节排序同口径：至少 4 个字相同才算同一环节。
    if (shared >= 4 && shared > bestShared) {
      best = name;
      bestShared = shared;
    }
  });
  return best ? chainSectors[best] || [] : [];
}

/**
 * 骨架表里某个一级环节的「二级 → 三级」分组（保序）。
 * 骨架表没给三级时返回空对象，调用方回落到二级环节口径。
 */
function skeletonTertiaryGroupsFor(chain, chainTertiary) {
  if (!chainTertiary || typeof chainTertiary !== 'object') return {};
  const key = chainKey(chain);
  if (!key) return {};
  const names = Object.keys(chainTertiary);
  let target = names.find((name) => chainKey(name) === key);
  if (!target) {
    let bestShared = 0;
    names.forEach((name) => {
      const left = chainKey(name);
      let shared = 0;
      while (shared < left.length && shared < key.length && left[shared] === key[shared]) {
        shared += 1;
      }
      if (shared >= 4 && shared > bestShared) {
        target = name;
        bestShared = shared;
      }
    });
  }
  const groups = target ? chainTertiary[target] : null;
  return groups && typeof groups === 'object' ? groups : {};
}

/**
 * 骨架表里某个一级环节的三级环节清单（按二级分组顺序拉平）。
 * 图谱节点优先按三级展开，排序就用这里的先后。
 */
function skeletonTertiaryFor(chain, chainTertiary) {
  return Object.values(skeletonTertiaryGroupsFor(chain, chainTertiary))
    .flatMap((items) => (Array.isArray(items) ? items : []))
    .filter(Boolean);
}

/** 最长公共子序列长度：二级环节名称常有「载板 / 覆铜版」这类一字之差。 */
function commonSubsequenceLength(a, b) {
  const left = Array.from(a);
  const right = Array.from(b);
  let previous = new Array(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    const current = new Array(right.length + 1).fill(0);
    for (let j = 1; j <= right.length; j += 1) {
      current[j] =
        left[i - 1] === right[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[right.length];
}

function sectorSimilarity(a, b) {
  const left = chainKey(a);
  const right = chainKey(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const shorter = Math.min(left.length, right.length);
  const longer = Math.max(left.length, right.length);
  if (left.includes(right) || right.includes(left)) return shorter / longer;
  return commonSubsequenceLength(left, right) / longer;
}

/**
 * 按骨架表的二级环节顺序重排企业表里的二级环节。
 * 企业表的二级环节名称未必与骨架表逐字一致（如「电源与铜连接」对「电源与供配电」），
 * 用相似度找最接近的骨架项；匹配不上的排最后，保持企业表原有先后。
 */
function orderSectorsBySkeleton(sectors, order) {
  const items = Array.isArray(sectors) ? sectors : [];
  const refs = (Array.isArray(order) ? order : []).filter(Boolean);
  if (items.length < 2 || !refs.length) return items;
  const matched = items.map((sector, index) => {
    let rank = Number.POSITIVE_INFINITY;
    let score = 0;
    refs.forEach((ref, refIndex) => {
      const value = sectorSimilarity(sector, ref);
      if (value > score + 1e-9) {
        score = value;
        rank = refIndex;
      }
    });
    return { sector, index, rank: score >= 0.45 ? rank : Number.POSITIVE_INFINITY };
  });
  matched.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return matched.map((entry) => entry.sector);
}

/** 环节名归一：去空格与常见分隔符，用于骨架表与企业表的名称对齐。 */
function chainKey(label) {
  return normalizeCell(label).replace(/[\s·•・\-—_/、,，.。()（）]/g, '');
}

/**
 * 按骨架表的序号重排一级环节分组。
 * 名称完全一致优先；「算力芯片与核心器件」与「算力芯片与核心硬件」这类
 * 只差一两个字的写法，用最长公共前缀兜底，保证还是同一个环节。
 * 骨架表里没列到的环节排在最后，保持原有先后。
 */
function orderGroupsByChainOrder(groups, chainOrder) {
  const order = (Array.isArray(chainOrder) ? chainOrder : []).filter(Boolean);
  if (!order.length) return groups;
  const rankOf = (label) => {
    const key = chainKey(label);
    if (!key) return undefined;
    const exact = order.findIndex((item) => chainKey(item) === key);
    if (exact >= 0) return exact;
    let best;
    order.forEach((item, index) => {
      const other = chainKey(item);
      let shared = 0;
      while (shared < key.length && shared < other.length && key[shared] === other[shared]) {
        shared += 1;
      }
      // 至少 4 个字相同才算同一环节，避免「算力设备」和「算力服务」被串到一起。
      if (shared >= 4 && (best === undefined || index < best)) best = index;
    });
    return best;
  };
  return groups
    .map((group, index) => ({ group, index, rank: rankOf(group.chain) }))
    .sort((a, b) => {
      const rankA = a.rank === undefined ? Number.POSITIVE_INFINITY : a.rank;
      const rankB = b.rank === undefined ? Number.POSITIVE_INFINITY : b.rank;
      return rankA - rankB || a.index - b.index;
    })
    .map((entry) => entry.group);
}

/** 营销状态列取值 → 布尔：是/有/已开户… 为真；否/未…/无/空 为假。 */
function isMarketingYes(value) {
  const text = normalizeCell(value);
  if (!text) return false;
  if (MARKETING_TRUE_VALUES.has(text)) return true;
  if (MARKETING_FALSE_PREFIXES.some((prefix) => text === prefix || text.startsWith(prefix))) {
    return false;
  }
  // 「是（已开户）」这类带说明的写法：只要不是否定词，按达成处理。
  return text.includes('是') || text.includes('有');
}

/**
 * 重点产品结算列 → 布尔。
 * 该列有两种填报口径：一是「是 / 否」，二是直接写产品类型（如「云跨行」）。
 * 填了具体产品即视为已结算，「无 / 否 / 空」为未结算。
 */
function isSettlementYes(value) {
  const text = normalizeCell(value);
  if (!text) return false;
  if (MARKETING_FALSE_PREFIXES.some((prefix) => text === prefix || text.startsWith(prefix))) {
    return false;
  }
  return true;
}

/** 级别列（存款级别 / 贷款级别 / 中收级别）：只保留 A~D 这类短标记。 */
function normalizeMarketingLevel(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  // Excel 里偶尔是数字 1/2/3/4，按 A/B/C/D 对齐。
  if (/^[1-4]$/.test(text)) return 'ABCD'[Number(text) - 1];
  return text.slice(0, 12);
}

/** 营销日志：表里唯一的长文本列，保留换行（一行一条日志），去掉占位符。 */
function normalizeMarketingLog(value) {
  const text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!text) return '';
  // 「无 / 暂无 / - / / 」这类占位写法按空处理，避免详情卡出现一行「无」。
  if (/^(无|暂无|没有|空|[-—/／\\]+|n\/a)$/i.test(text)) return '';
  return text.slice(0, 2000);
}

function parseMarketingRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, MARKETING_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), MARKETING_ALIASES);
  const records = [];
  const indexByKey = new Map();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    if (!name) return;
    const creditCode = cleanCreditCode(cellValue(row, columns.creditCode));
    const record = {
      id: `mkt-${sheetName || 'marketing'}-${records.length + 1}`,
      name,
      creditCode,
      marketed: isMarketingYes(cellValue(row, columns.marketed)),
      account: isMarketingYes(cellValue(row, columns.account)),
      deposit: isMarketingYes(cellValue(row, columns.deposit)),
      depositLevel: normalizeMarketingLevel(cellValue(row, columns.depositLevel)),
      loan: isMarketingYes(cellValue(row, columns.loan)),
      loanLevel: normalizeMarketingLevel(cellValue(row, columns.loanLevel)),
      fee: isMarketingYes(cellValue(row, columns.fee)),
      feeLevel: normalizeMarketingLevel(cellValue(row, columns.feeLevel)),
      settlement: isSettlementYes(cellValue(row, columns.settlement)),
      settlementLevel: normalizeMarketingLevel(cellValue(row, columns.settlementLevel)),
      log: normalizeMarketingLog(cellValue(row, columns.log)),
    };
    // 一家企业一行；同一企业重复出现时后一行覆盖前一行（以最新填报为准）。
    const key = marketingRecordKey(record);
    if (indexByKey.has(key)) {
      records[indexByKey.get(key)] = { ...record, id: records[indexByKey.get(key)].id };
      return;
    }
    indexByKey.set(key, records.length);
    records.push(record);
  });
  return records;
}

/** 营销记录去重键：信用代码优先，没有代码时退到工商全称。 */
export function marketingRecordKey(record) {
  return String(record?.creditCode || '').trim() || String(record?.name || '').trim();
}

/** 营销记录 → company.marketing（地图标签条与详情卡直接读）。 */
export function attachMarketingStates(companies, records) {
  const rows = Array.isArray(records) ? records : [];
  if (!Array.isArray(companies) || !companies.length || !rows.length) return companies;
  const byCode = new Map();
  const byName = new Map();
  rows.forEach((record) => {
    const code = String(record?.creditCode || '').trim();
    if (code) byCode.set(code, record);
    const name = String(record?.name || '').trim();
    if (name) byName.set(name, record);
  });
  return companies.map((company) => {
    const code = String(company?.creditCode || '').trim();
    const matched =
      (code && byCode.get(code)) || byName.get(String(company?.name || '').trim()) || null;
    if (!matched) return company;
    return { ...company, marketing: buildMarketingState(matched) };
  });
}

function parseCapitalRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, CAPITAL_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), CAPITAL_ALIASES);
  const events = [];
  const seen = new Set();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    if (!name) return;
    const type = cellValue(row, columns.type) || '资本事件';
    const acceptedAt = normalizeEventDate(cellValue(row, columns.acceptedAt));
    const amount = normalizeCapitalAmount(cellValue(row, columns.amount));
    const key = `${name}::${type}::${acceptedAt}::${amount}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push({
      id: `cap-${sheetName || 'event'}-${events.length + 1}`,
      name,
      creditCode: cleanCreditCode(cellValue(row, columns.creditCode)),
      exchange: cellValue(row, columns.exchange),
      type,
      amount,
      acceptedAt,
      stockCode: cellValue(row, columns.stockCode),
      chain: cellValue(row, columns.chain),
      sector: cellValue(row, columns.sector),
      tierLabel: cellValue(row, columns.tier),
    });
  });
  return events;
}

function parseProjectRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, PROJECT_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), PROJECT_ALIASES);
  const events = [];
  const seen = new Set();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    if (!name) return;
    const projectName = cellValue(row, columns.projectName);
    if (!projectName) return;
    const type = cellValue(row, columns.type) || '项目';
    const startedAt = normalizeEventDate(cellValue(row, columns.startedAt));
    const key = `${name}::${projectName}::${startedAt}::${type}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push({
      id: `prj-${sheetName || 'project'}-${events.length + 1}`,
      name,
      creditCode: cleanCreditCode(cellValue(row, columns.creditCode)),
      type,
      projectName,
      startedAt,
      note: cellValue(row, columns.note),
    });
  });
  return events;
}

function parseBidRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, BID_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), BID_ALIASES);
  const events = [];
  const seen = new Set();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    if (!name) return;
    const projectName = cellValue(row, columns.projectName);
    if (!projectName) return;
    const role = cellValue(row, columns.role) || '中标方';
    const date = normalizeEventDate(cellValue(row, columns.date));
    const title = cellValue(row, columns.title);
    const key = `${name}::${role}::${projectName}::${date}::${title}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push({
      id: `bid-${sheetName || 'tender'}-${events.length + 1}`,
      name,
      creditCode: cleanCreditCode(cellValue(row, columns.creditCode)),
      role,
      originalName: cellValue(row, columns.originalName),
      date,
      noticeType: cellValue(row, columns.noticeType),
      title,
      projectName,
      province: cellValue(row, columns.province),
      city: cellValue(row, columns.city),
      procurement: cellValue(row, columns.procurement),
      budget: cellValue(row, columns.budget),
      amount: cellValue(row, columns.amount),
      tenderee: cellValue(row, columns.tenderee),
      winner: cellValue(row, columns.winner),
      source: cellValue(row, columns.source),
    });
  });
  return events;
}

export function bidEventKey(event) {
  return [
    String(event?.name || '').trim(),
    String(event?.role || '').trim(),
    String(event?.projectName || '').trim(),
    String(event?.date || '').trim(),
    String(event?.title || '').trim(),
  ].join('::');
}

/**
 * 发行规模：表格里的「50.00」是单元格格式带出来的两位小数，去掉无意义的尾零，
 * 统一显示成「50」「5.01」；非数字（空 / 「-」）原样返回空串。
 */
function normalizeBondScale(value) {
  const text = String(value ?? '')
    .replace(/[,，\s]/g, '')
    .trim();
  if (!text) return '';
  const number = Number(text);
  if (!Number.isFinite(number)) return text;
  return String(Math.round(number * 10000) / 10000);
}

/**
 * 债券信息表逐行转换：一行 = 一只债券的发行项目。
 * 只保留「发行人 + 债券名称」都有的行（深交所 / 交易商协会的分表没有发行人列，
 * 它们的记录已包含在汇总页里，缺发行人的行无法挂到企业上，直接跳过）。
 */
function parseBondRows(rows, sheetName = '') {
  const headerIndex = findHeaderRow(rows, BOND_ALIASES);
  if (headerIndex < 0) return [];
  const columns = columnsFor(list(rows[headerIndex]), BOND_ALIASES);
  const events = [];
  const seen = new Set();
  rows.slice(headerIndex + 1).forEach((row) => {
    const name = cellValue(row, columns.name);
    const title = cellValue(row, columns.title);
    if (!name || !title) return;
    const acceptedAt = normalizeEventDate(cellValue(row, columns.acceptedAt));
    const key = `${name}::${title}::${acceptedAt}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push({
      id: `bond-${sheetName || 'bond'}-${events.length + 1}`,
      name,
      creditCode: cleanCreditCode(cellValue(row, columns.creditCode)),
      title,
      variety: cellValue(row, columns.variety),
      category: cellValue(row, columns.category),
      scale: normalizeBondScale(cellValue(row, columns.scale)),
      status: cellValue(row, columns.status),
      acceptedAt,
      updatedAt: normalizeEventDate(cellValue(row, columns.updatedAt)),
      province: cellValue(row, columns.province),
      industry: cellValue(row, columns.industry),
      underwriter: cellValue(row, columns.underwriter),
      code: cellValue(row, columns.code),
      // 工作表名就是市场（上交所 / 深交所 / 北交所 / 交易商协会 / 汇总页）。
      market: sheetName,
    });
  });
  return events;
}

export function bondEventKey(event) {
  return [
    String(event?.name || '').trim(),
    String(event?.title || '').trim(),
    String(event?.acceptedAt || '').trim(),
  ].join('::');
}

export function capitalEventKey(event) {
  return [
    String(event?.name || '').trim(),
    String(event?.type || '').trim(),
    String(event?.acceptedAt || '').trim(),
    String(event?.amount || '').trim(),
  ].join('::');
}

export function projectEventKey(event) {
  return [
    String(event?.name || '').trim(),
    String(event?.projectName || '').trim(),
    String(event?.startedAt || '').trim(),
    String(event?.type || '').trim(),
  ].join('::');
}

/**
 * 把事件挂到对应企业：信用代码优先（更可靠），其次工商全称。
 * 一家企业可能有多条事件（如既有再融资又有多个项目），按日期倒序。
 */
function attachEvents(companies, events, field, dateField) {
  const rows = Array.isArray(events) ? events : [];
  if (!Array.isArray(companies) || !companies.length || !rows.length) return companies;
  const byCode = new Map();
  const byName = new Map();
  const push = (map, key, event) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(event);
  };
  rows.forEach((event) => {
    push(byCode, String(event?.creditCode || '').trim(), event);
    push(byName, String(event?.name || '').trim(), event);
  });
  return companies.map((company) => {
    const code = String(company?.creditCode || '').trim();
    const key = String(company?.name || '').trim();
    // 信用代码命中的事件与「仅有工商全称」的事件要合并：项目表 / 资本表里
    // 大量行没有信用代码，只按代码取会漏掉这些同企业事件。
    const matched = [];
    // 同一个事件对象可能同时进「代码」与「名称」两个桶，按对象引用去重。
    const seen = new Set();
    const collect = (rows) => {
      (rows || []).forEach((event) => {
        if (seen.has(event)) return;
        seen.add(event);
        matched.push(event);
      });
    };
    if (code) collect(byCode.get(code));
    collect(byName.get(key));
    if (!matched.length) return company;
    const sorted = [...matched].sort((a, b) =>
      String(b?.[dateField] || '').localeCompare(String(a?.[dateField] || '')),
    );
    return { ...company, [field]: sorted };
  });
}

/** 资本市场波动事件 → company.capitalEvents（按受理日期倒序）。 */
export function attachCapitalEvents(companies, events) {
  return attachEvents(companies, events, 'capitalEvents', 'acceptedAt');
}

/** 项目信息事件 → company.projectEvents（按项目开始时间倒序）。 */
export function attachProjectEvents(companies, events) {
  return attachEvents(companies, events, 'projectEvents', 'startedAt');
}

/** 招投标事件 → company.biddingEvents（按公告日期倒序）。 */
export function attachBidEvents(companies, events) {
  return attachEvents(companies, events, 'biddingEvents', 'date');
}

/** 债券发行事件 → company.bondEvents（按受理日期倒序）。 */
export function attachBondEvents(companies, events) {
  return attachEvents(companies, events, 'bondEvents', 'acceptedAt');
}

/**
 * 关系表按 sheet 语义还原「供应方 → 需求方」边：
 * - 客户表：锚点企业 → 客户名称（销售）
 * - 供应商表：供应商名称 → 锚点企业（采购）
 * - 股权_股东：股东名称 → 锚点企业（股东）
 * - 股权_对外投资：锚点企业 → 被投企业（对外投资）
 * sheets: [{ name: 工作表名, rows: 二维数组 }]
 */
function parseRelationSheets(sheets, companyNames, options = {}) {
  const { skipChainFilter = false } = options;
  const relations = [];
  const seenKeys = new Set();
  for (const { name: sheetName, rows } of sheets) {
    if (/汇总|口径|说明/.test(sheetName)) continue;
    const headerIndex = findHeaderRow(rows, RELATION_ALIASES);
    if (headerIndex < 0) continue;
    const header = list(rows[headerIndex]);
    const columns = {};
    Object.entries(RELATION_ALIASES).forEach(([field, aliases]) => {
      const index = pickColumn(header, aliases);
      if (index !== undefined) columns[field] = index;
    });

    const anchorCol = columns.anchor;
    if (anchorCol === undefined) continue;
    const pairDefs = [];
    if (columns.customer !== undefined) {
      pairDefs.push({ from: anchorCol, to: columns.customer, type: '客户' });
    }
    if (columns.supplier !== undefined) {
      pairDefs.push({ from: columns.supplier, to: anchorCol, type: '供应商' });
    }
    if (columns.shareholder !== undefined) {
      pairDefs.push({ from: columns.shareholder, to: anchorCol, type: '股东' });
    }
    if (columns.investee !== undefined) {
      pairDefs.push({ from: anchorCol, to: columns.investee, type: '对外投资' });
    }
    if (!pairDefs.length) continue;

    rows.slice(headerIndex + 1).forEach((row) => {
      pairDefs.forEach((definition) => {
        const from = cellValue(row, definition.from);
        const to = cellValue(row, definition.to);
        if (!from || !to || from === to) return;
        // 供销类（客户/供应商）：地图关系线两端都要有企业点位，要求两端在链。
        // 股东/对外投资：对端常是自然人、公众股、集团母公司等链外主体（恰恰是
        // 「最大股东」），只要求锚点企业在链，对端放行，供详情卡股东区块使用。
        const anchorInChain =
          skipChainFilter ||
          (definition.type === '股东'
            ? companyNames.has(to)
            : definition.type === '对外投资'
              ? companyNames.has(from)
              : companyNames.has(from) && companyNames.has(to));
        if (!anchorInChain) return;
        const key = `${from}::${to}::${definition.type}`;
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        relations.push({
          id: `xl-rel-${relations.length + 1}`,
          from,
          to,
          relationType: definition.type,
          relationLabel: definition.type,
          amount: columns.amount !== undefined ? cellValue(row, columns.amount) : '',
          sharePct: columns.ratio !== undefined ? cellValue(row, columns.ratio) : '',
          relDate: columns.date !== undefined ? cellValue(row, columns.date) : '',
          sourceTable: sheetName,
          source:
            columns.source !== undefined ? cellValue(row, columns.source) : '管理员上传 Excel',
          description: columns.detail !== undefined ? cellValue(row, columns.detail) : '',
          scope: 'in-chain',
        });
      });
    });
  }
  return relations;
}

// 环节卡片副标题：展示该环节包含的产品（二级环节），与默认图谱口径一致。
function noteFromSectors(sectors) {
  const items = (Array.isArray(sectors) ? sectors : []).filter(Boolean).map(String);
  if (!items.length) return '二级产业链';
  const MAX = 2;
  if (items.length <= MAX) return items.join('、');
  return `${items.slice(0, MAX).join('、')} 等 ${items.length} 项`;
}

function atlasPaletteFor(groups) {
  return groups.map((group, index) => {
    const note = noteFromSectors(group.sectors);
    // 三级环节（集成电路）：sectors 仍是二级环节，图谱节点用 tertiarySectors 展开，
    // sectorParents 记三级 → 二级，界面据此做「二级分组 → 三级节点」。
    const tertiarySectors = Array.isArray(group.tertiarySectors) ? group.tertiarySectors : [];
    const sectorParents =
      group.sectorParents && typeof group.sectorParents === 'object' ? group.sectorParents : {};
    const tertiary = tertiarySectors.length ? { tertiarySectors, sectorParents } : {};
    return {
      id: `upload-${index + 1}`,
      label: group.chain,
      legendLabel: group.chain,
      aliases: [group.chain],
      code: String(index + 1).padStart(2, '0'),
      color: PALETTE_COLORS[index % PALETTE_COLORS.length],
      side: index % 2 === 0 ? 'top' : 'bottom',
      note,
      sectors: group.sectors,
      ...tertiary,
      atlas: {
        code: String(index + 1).padStart(2, '0'),
        side: index % 2 === 0 ? 'top' : 'bottom',
        note,
        sectors: group.sectors,
        ...tertiary,
      },
    };
  });
}

function buildPayload(
  companies,
  relations,
  industryLabel,
  fileNames,
  capitalEvents = [],
  projectEvents = [],
  biddingEvents = [],
  bondEvents = [],
  marketingRecords = [],
  chainOrder = [],
  chainSectors = {},
  chainTertiary = {},
  inclusiveLimits = [],
  techRatings = [],
) {
  const groupMap = new Map();
  companies.forEach((company) => {
    if (!groupMap.has(company.chain)) {
      groupMap.set(company.chain, {
        sectors: new Set(),
        tertiary: new Set(),
        parents: new Map(),
      });
    }
    const bucket = groupMap.get(company.chain);
    (company.classifications || []).forEach((entry) => {
      // 二级环节：优先用 classification.secondary（三级企业的父环节），
      // 老数据没有该字段时用企业自己的 level2 兜底。
      const secondary =
        entry.secondary || (entry.tertiary ? (company.level2 || [])[0] : entry.sector) || '';
      if (secondary) bucket.sectors.add(secondary);
      if (entry.tertiary) {
        bucket.tertiary.add(entry.tertiary);
        if (secondary) bucket.parents.set(entry.tertiary, secondary);
      }
    });
  });
  // 一级环节顺序：骨架表给了序号就按序号排，没给就按企业表里出现的先后。
  const groups = orderGroupsByChainOrder(
    Array.from(groupMap, ([chain, bucket]) => {
      const tertiaryOrder = skeletonTertiaryFor(chain, chainTertiary);
      const skeletonGroups = skeletonTertiaryGroupsFor(chain, chainTertiary);
      const tertiarySectors = orderSectorsBySkeleton(Array.from(bucket.tertiary), tertiaryOrder);
      // 企业表没填二级时，用骨架表「三级 → 二级」补上父环节，分组才落得下去。
      tertiarySectors.forEach((item) => {
        if (bucket.parents.has(item)) return;
        const parent = Object.keys(skeletonGroups).find((label) =>
          (skeletonGroups[label] || []).some((value) => sectorSimilarity(value, item) >= 0.9),
        );
        if (parent) bucket.parents.set(item, parent);
      });
      return {
        chain,
        // 二级环节顺序同样听骨架表：它列了 1~17 的先后，企业表只提供名称。
        sectors: orderSectorsBySkeleton(
          Array.from(bucket.sectors),
          skeletonSectorsFor(chain, chainSectors),
        ),
        // 三级环节（集成电路）：图谱按二级分组展开的节点清单；其他产业为空。
        tertiarySectors,
        sectorParents: Object.fromEntries(bucket.parents),
      };
    }),
    chainOrder,
  );
  // 只上传了骨架表（还没有企业）时，也把一级环节清单带出来，
  // 后台文件列表和图谱的「N 个一级环节」才不会显示 0。
  const levelGroups = groups.length
    ? groups
    : (Array.isArray(chainOrder) ? chainOrder : []).filter(Boolean).map((label) => ({
        chain: label,
        sectors: skeletonSectorsFor(label, chainSectors),
        tertiarySectors: skeletonTertiaryFor(label, chainTertiary),
        sectorParents: Object.fromEntries(
          Object.entries(skeletonTertiaryGroupsFor(label, chainTertiary)).flatMap(
            ([parent, items]) => (items || []).map((item) => [item, parent]),
          ),
        ),
      }));
  const listed = companies.filter((company) => company.tags.includes('上市企业')).length;
  // 资质口径：逐个标签统计「值为是」的企业数，详情卡 / 管理员面板可直接展示。
  const qualificationCounts = {};
  QUALIFICATION_TAGS.forEach((tag) => {
    qualificationCounts[tag.key] = companies.filter(
      (company) => company.qualifications?.[tag.key],
    ).length;
  });
  const qualifiedCompanyCount = companies.filter((company) =>
    QUALIFICATION_TAGS.some((tag) => company.qualifications?.[tag.key]),
  ).length;
  const names = fileNames.filter(Boolean).join('、');
  // 关系统计与展示口径一致：只算供销类（客户/供应商）；股东/对外投资
  // 供详情卡股东区块使用，不进入地图关系线与关系计数。
  const supplyRelations = relations.filter((relation) => isSupplyRelation(relation));
  const events = Array.isArray(capitalEvents) ? capitalEvents : [];
  const projects = Array.isArray(projectEvents) ? projectEvents : [];
  const bids = Array.isArray(biddingEvents) ? biddingEvents : [];
  const bonds = Array.isArray(bondEvents) ? bondEvents : [];
  const marketing = Array.isArray(marketingRecords) ? marketingRecords : [];
  // 事件挂到企业对象上，前端地图筛选与详情卡直接读 company.capitalEvents / projectEvents /
  // biddingEvents / bondEvents；营销状态同样挂到 company.marketing，
  // 作为地图营销标签条与详情卡的唯一数据源。
  // 主动授信与科技型企业评级来自两张独立小表，按「信用代码 → 工商全称」挂到企业上，
  // 表里没有的企业不加字段（分层分类页面显示「—」，不再按分层基准自评估）。
  const companiesWithCredit = attachTechCredit(companies, { inclusiveLimits, techRatings });
  const companiesWithEvents = attachMarketingStates(
    attachBondEvents(
      attachBidEvents(
        attachProjectEvents(attachCapitalEvents(companiesWithCredit, events), projects),
        bids,
      ),
      bonds,
    ),
    marketing,
  );

  return {
    data: {
      schemaVersion: 3,
      generatedAt: new Date().toISOString().slice(0, 10),
      industry: industryLabel,
      industryCode: industryGroupFor(industryLabel),
      source: `管理员上传 Excel${names ? `：${names}` : ''}`,
      stats: { total: companies.length, listed },
      counts: {
        totalCompanies: companies.length,
        listed,
        ordinary: companies.length - listed,
        relationCount: supplyRelations.length,
        mapped: companies.filter((company) => company.location).length,
        capitalEventCount: events.length,
        capitalCompanyCount: new Set(events.map((event) => event.name)).size,
        projectEventCount: projects.length,
        projectCompanyCount: new Set(projects.map((event) => event.name)).size,
        biddingEventCount: bids.length,
        biddingCompanyCount: companiesWithEvents.filter(
          (company) => (company.biddingEvents || []).length > 0,
        ).length,
        marketingRecordCount: marketing.length,
        marketingCompanyCount: companiesWithEvents.filter((company) => company.marketing).length,
        bondEventCount: bonds.length,
        bondCompanyCount: companiesWithEvents.filter(
          (company) => (company.bondEvents || []).length > 0,
        ).length,
        techRatingCount: techRatings.length,
        techRatingCompanyCount: companiesWithEvents.filter(
          (company) => company.techRating || company.techRatingScore != null,
        ).length,
        inclusiveLimitCount: inclusiveLimits.length,
        inclusiveLimitCompanyCount: companiesWithEvents.filter(
          (company) => company.inclusiveLimit != null,
        ).length,
        corporateLimitCompanyCount: companiesWithEvents.filter(
          (company) => company.corporateLimit != null,
        ).length,
        qualificationCounts,
        qualifiedCompanyCount,
      },
      levels: levelGroups.map((group, index) => ({
        id: `upload-level-${index + 1}`,
        label: group.chain,
        count: companies.filter((company) => company.chain === group.chain).length,
      })),
      // 骨架表给出的一级环节顺序（原始名称），后端合并时据此重排其他文件的环节。
      chainOrder,
      // 骨架表给出的二级环节顺序：一级环节名 → 该环节下的二级环节（按序号）。
      chainSectors,
      // 骨架表给出的三级环节结构（集成电路）：一级环节 → { 二级环节: [三级环节] }。
      ...(Object.keys(chainTertiary || {}).length ? { chainTertiary } : {}),
      positions: [],
      companies: companiesWithEvents,
      relations,
      capitalEvents: events,
      projectEvents: projects,
      biddingEvents: bids,
      // 债券发行事件（几千条级别，按发行人挂到企业在 companies[].bondEvents 上）。
      bondEvents: bonds,
      marketingRecords: marketing,
      // 普惠授信额度 / 科技型企业评级原始记录：企业对象上已挂好，
      // 这里保留一份供合并、后台统计与审计对照。
      inclusiveLimits,
      techRatings,
      atlasPalette: atlasPaletteFor(levelGroups),
      warnings: [`数据源由管理员上传 Excel 覆盖：${names || '未命名文件'}`],
    },
    summary: {
      companyCount: companies.length,
      listedCount: listed,
      chainCount: groups.length,
      sectorCount: groups.reduce((total, group) => total + group.sectors.length, 0),
      relationCount: supplyRelations.length,
      capitalCount: events.length,
      projectCount: projects.length,
      biddingCount: bids.length,
      bondCount: bonds.length,
      marketingCount: marketing.length,
      inclusiveLimitCount: inclusiveLimits.length,
      techRatingCount: techRatings.length,
      qualificationCounts,
      qualifiedCompanyCount,
    },
  };
}

/**
 * 解析一个或多个上传文件。
 * files: [{ name: string, buffer: ArrayBuffer }]
 * 自动按表头区分「企业信息表」与「关系表」，两者可分开上传也可一起上传。
 * options.allowEmptyCompanies：单文件解析时允许「这一份里没有企业表」
 *   （纯关系表单独落后端），此时关系不再按本文件内的企业名过滤 —— 交由
 *   合并后的数据源统一裁剪两端企业是否存在。
 */
export function parseAtlasUploads(files, industryLabel = '集成电路', options = {}) {
  const companies = [];
  const companyNames = new Set();
  const recognized = [];

  // 第一轮：读工作簿 + 只探测表头（前 12 行）判定每个 sheet 的用途。
  // 关系表常含数十万行、解压后上百 MB，一次性把全部 sheet 转成二维数组会
  // 直接把内存吃满（页面表现为「正在解析文件…」卡死）。
  const plans = (files || []).map((file) => {
    const workbook = XLSX.read(file.buffer, { type: 'array', cellDates: true });
    const companySheets = [];
    const relationSheets = [];
    const capitalSheets = [];
    const projectSheets = [];
    const bidSheets = [];
    const bondSheets = [];
    const marketingSheets = [];
    const skeletonSheets = [];
    const techRatingSheets = [];
    const inclusiveLimitSheets = [];
    workbook.SheetNames.forEach((sheetName) => {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) return;
      const probe = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
        defval: '',
        raw: false,
        blankrows: false,
        sheetRows: 12,
      });
      const headerIndex = findHeaderRow(probe, {
        ...COLUMN_ALIASES,
        ...RELATION_ALIASES,
        ...CAPITAL_ALIASES,
        ...PROJECT_ALIASES,
        ...BID_ALIASES,
        ...BOND_ALIASES,
        ...MARKETING_ALIASES,
        ...SKELETON_ALIASES,
        ...INCLUSIVE_ALIASES,
        ...TECH_RATING_ALIASES,
      });
      if (headerIndex < 0) return;
      const header = list(probe[headerIndex]);
      // 科技型企业评级 / 普惠授信额度：两张表都只有「企业名称 + 一两个业务列」，
      // 必须先拦下 —— 否则「科技型企业评级」会被后面的「企业信息表」按名字吞掉。
      if (isTechRatingSheet(header)) {
        techRatingSheets.push(sheetName);
        return;
      }
      if (isInclusiveLimitSheet(header)) {
        inclusiveLimitSheets.push(sheetName);
        return;
      }
      // 企业营销信息表最优先：它只有「企业名称 + 营销状态列」，没有环节 / 分层，
      // 不先拦下会直接落到「不认识的表」里被静默跳过（表现为解析出 0 家企业）。
      if (isMarketingSheet(header)) {
        marketingSheets.push(sheetName);
        return;
      }
      // 招投标信息表次优先：它也有「项目名称」，但多了「角色类型」列，必须先于项目表判断。
      if (isBidSheet(header)) {
        bidSheets.push(sheetName);
        return;
      }
      // 债券信息表：「发行人 + 债券名称」，主体是债券发行项目。
      // 排在项目表之前：北交所分表的表头是「债券项目名称」，先判项目表会被整张吞掉。
      if (isBondSheet(header)) {
        bondSheets.push(sheetName);
        return;
      }
      // 项目信息表：「项目名称」+ 企业全称，但没有「角色类型」。
      if (isProjectSheet(header)) {
        projectSheets.push(sheetName);
        return;
      }
      // 资本市场波动表优先于企业表：它同样带「一级环节 / 二级环节 / 分层」列，
      // 若不先拦下会被当成企业信息表。
      if (isCapitalSheet(header)) {
        capitalSheets.push(sheetName);
        return;
      }
      // 产业链骨架表（行业 / 序号 / 一级环节）只有环节清单，没有企业。
      // 它必须排在营销 / 项目 / 资本三张表之后判断：资本市场波动表同样带
      // 「序号 + 一级环节」，差别是它有「资本波动类型」和企业全称，
      // 先判骨架会把资本表整张吞掉（表现为资本事件 0 条）。
      if (isSkeletonSheet(header)) {
        skeletonSheets.push(sheetName);
        return;
      }
      const hasName = pickColumn(header, COLUMN_ALIASES.name) !== undefined;
      // 「主要环节 / 全部环节 / 分层」是企业主表专属列；关系表的汇总 sheet
      // 只有「企业名称 + 统一社会信用代码」，必须靠这些列区分，否则会被误判。
      const hasChain =
        pickColumn(header, COLUMN_ALIASES.chain) !== undefined ||
        pickColumn(header, COLUMN_ALIASES.sectorAll) !== undefined ||
        pickColumn(header, COLUMN_ALIASES.tier) !== undefined;
      const peerFields = [
        RELATION_ALIASES.customer,
        RELATION_ALIASES.supplier,
        RELATION_ALIASES.shareholder,
        RELATION_ALIASES.investee,
      ];
      const hasRelationPeer = peerFields.some(
        (aliases) => pickColumn(header, aliases) !== undefined,
      );
      if (!hasName || (!hasChain && !hasRelationPeer)) return;
      if (hasChain) companySheets.push(sheetName);
      else relationSheets.push(sheetName);
    });
    return {
      workbook,
      companySheets,
      relationSheets,
      capitalSheets,
      projectSheets,
      bidSheets,
      bondSheets,
      marketingSheets,
      skeletonSheets,
      techRatingSheets,
      inclusiveLimitSheets,
    };
  });

  // 骨架表：收集一级环节顺序、二级环节顺序与三级环节结构
  //（多张表按上传顺序拼接，重复名称只留第一次）。
  const chainOrder = [];
  const seenChains = new Set();
  const sectorBuckets = new Map();
  const chainTertiary = {};
  plans.forEach((plan) => {
    plan.skeletonSheets.forEach((sheetName) => {
      const skeleton = parseSkeletonRows(sheetToRows(plan.workbook.Sheets[sheetName]));
      skeleton.chainOrder.forEach((label) => {
        const key = chainKey(label);
        if (!key || seenChains.has(key)) return;
        seenChains.add(key);
        chainOrder.push(label);
      });
      Object.entries(skeleton.chainSectors).forEach(([chain, sectors]) => {
        const key = chainKey(chain);
        if (!key) return;
        if (!sectorBuckets.has(key)) {
          sectorBuckets.set(key, { chain, sectors: [], seen: new Set() });
        }
        const bucket = sectorBuckets.get(key);
        (Array.isArray(sectors) ? sectors : []).forEach((sector) => {
          const sectorKey = chainKey(sector);
          if (!sectorKey || bucket.seen.has(sectorKey)) return;
          bucket.seen.add(sectorKey);
          bucket.sectors.push(sector);
        });
      });
      mergeChainTertiary(chainTertiary, skeleton.chainTertiary);
    });
  });
  const chainSectors = {};
  sectorBuckets.forEach((bucket) => {
    if (bucket.sectors.length) chainSectors[bucket.chain] = bucket.sectors;
  });

  // 第二轮：先解析全部企业表 —— 关系需要企业名单才能做链内裁剪。
  plans.forEach((plan) => {
    plan.companySheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      const parsed = parseCompanyRows(rows, industryLabel, sheetName);
      parsed.companies.forEach((company) => {
        if (companyNames.has(company.name)) return;
        companyNames.add(company.name);
        companies.push(company);
      });
    });
  });

  if (!companies.length && !options.allowEmptyCompanies) {
    throw new Error('未从上传文件中找到含「企业名称 + 主要环节」的企业信息表，请先上传企业信息表');
  }
  // 纯关系表批次：文件里没有企业名单可对照，先全部保留，避免关系被整批丢掉。
  const relationOnlyBatch = !companies.length;
  const relations = [];
  // 第三轮：关系表逐张转换 → 解析 → 立即释放该页二维数组，内存峰值只留一页。
  // 注意不能用 push(...batch)：关系表可达数十万条，展开成实参会直接调用栈溢出
  // （Chrome 上限约 12 万，表现为「Maximum call stack size exceeded」）。
  plans.forEach((plan) => {
    plan.relationSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      const batch = parseRelationSheets([{ name: sheetName, rows }], companyNames, {
        skipChainFilter: relationOnlyBatch,
      });
      for (let index = 0; index < batch.length; index += 1) relations.push(batch[index]);
    });
  });

  plans.forEach((plan, index) => {
    const parts = [];
    if (plan.companySheets.length) parts.push(`企业信息表 ${plan.companySheets.length} 张`);
    if (plan.relationSheets.length) parts.push(`关系表 ${plan.relationSheets.length} 张`);
    if (plan.capitalSheets.length) parts.push(`资本市场波动表 ${plan.capitalSheets.length} 张`);
    if (plan.projectSheets.length) parts.push(`项目信息表 ${plan.projectSheets.length} 张`);
    if (plan.bidSheets.length) parts.push(`招投标信息表 ${plan.bidSheets.length} 张`);
    if (plan.bondSheets.length) parts.push(`债券信息表 ${plan.bondSheets.length} 张`);
    if (plan.marketingSheets.length) parts.push(`企业营销信息表 ${plan.marketingSheets.length} 张`);
    if (plan.skeletonSheets.length) parts.push(`产业链骨架 ${plan.skeletonSheets.length} 张`);
    if (plan.techRatingSheets.length)
      parts.push(`科技型企业评级 ${plan.techRatingSheets.length} 张`);
    if (plan.inclusiveLimitSheets.length)
      parts.push(`普惠授信额度 ${plan.inclusiveLimitSheets.length} 张`);
    recognized.push(`${files[index]?.name || ''}${parts.length ? `（${parts.join(' + ')}）` : ''}`);
  });

  // 第四轮：资本 / 项目 / 招投标 / 债券 / 营销事件表（与轮次无关，直接整表转换）。
  const capitalEvents = [];
  const seenCapital = new Set();
  const projectEvents = [];
  const seenProject = new Set();
  const biddingEvents = [];
  const seenBidding = new Set();
  const bondEvents = [];
  const seenBond = new Set();
  const marketingRecords = [];
  const seenMarketing = new Set();
  const inclusiveLimits = [];
  const seenLimits = new Set();
  const techRatings = [];
  const seenRatings = new Set();
  plans.forEach((plan) => {
    plan.inclusiveLimitSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseInclusiveLimitRows(rows, sheetName).forEach((record) => {
        const key = techCreditKey(record);
        if (!key || seenLimits.has(key)) return;
        seenLimits.add(key);
        inclusiveLimits.push(record);
      });
    });
    plan.techRatingSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseTechRatingRows(rows, sheetName).forEach((record) => {
        const key = techCreditKey(record);
        if (!key || seenRatings.has(key)) return;
        seenRatings.add(key);
        techRatings.push(record);
      });
    });
    plan.capitalSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseCapitalRows(rows, sheetName).forEach((event) => {
        const key = capitalEventKey(event);
        if (seenCapital.has(key)) return;
        seenCapital.add(key);
        capitalEvents.push(event);
      });
    });
    plan.projectSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseProjectRows(rows, sheetName).forEach((event) => {
        const key = projectEventKey(event);
        if (seenProject.has(key)) return;
        seenProject.add(key);
        projectEvents.push(event);
      });
    });
    plan.bidSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseBidRows(rows, sheetName).forEach((event) => {
        const key = bidEventKey(event);
        if (seenBidding.has(key)) return;
        seenBidding.add(key);
        biddingEvents.push(event);
      });
    });
    plan.bondSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseBondRows(rows, sheetName).forEach((event) => {
        const key = bondEventKey(event);
        if (seenBond.has(key)) return;
        seenBond.add(key);
        bondEvents.push(event);
      });
    });
    plan.marketingSheets.forEach((sheetName) => {
      const rows = sheetToRows(plan.workbook.Sheets[sheetName]);
      parseMarketingRows(rows, sheetName).forEach((record) => {
        const key = marketingRecordKey(record);
        if (!key || seenMarketing.has(key)) return;
        seenMarketing.add(key);
        marketingRecords.push(record);
      });
    });
  });

  const result = buildPayload(
    companies,
    relations,
    industryLabel,
    recognized,
    capitalEvents,
    projectEvents,
    biddingEvents,
    bondEvents,
    marketingRecords,
    chainOrder,
    chainSectors,
    chainTertiary,
    inclusiveLimits,
    techRatings,
  );
  return {
    ...result,
    chainOrder,
    chainSectors,
    chainTertiary,
    inclusiveLimits,
    techRatings,
    companies,
    relations,
    capitalEvents,
    projectEvents,
    biddingEvents,
    bondEvents,
    marketingRecords,
    recognized,
  };
}

/** 整表转二维数组（统一口径，避免各处参数不一致）。 */
function sheetToRows(sheet) {
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, blankrows: false });
}

/**
 * 合并多个单文件解析结果（每个文件已各自解析过，避免再整表解析一次）。
 * 口径与 parseAtlasUploads 一致：企业按名称去重；关系去重后按链内企业裁剪
 * —— 供销关系要求两端在链，股东 / 对外投资只要求锚点在链。
 * 若合并结果里没有任何企业（只上传了关系表），关系先全部保留，等企业表补齐。
 */
export function mergeAtlasPayloads(parts, industryLabel, recognized = [], options = {}) {
  // keepAllRelations：落库时保留全部关系（含对端不在链的供销关系），
  // 后端按展示口径裁剪、链外对端由 /api/atlas/offchain-relations 按需取。
  // 本地缓存必须裁剪（localStorage 5MB 装不下十万条关系）。
  const keepAllRelations = Boolean(options.keepAllRelations);
  const companies = [];
  const companyNames = new Set();
  const relations = [];
  const seenRelations = new Set();
  const capitalEvents = [];
  const seenCapital = new Set();
  const projectEvents = [];
  const seenProject = new Set();
  const biddingEvents = [];
  const seenBidding = new Set();
  const bondEvents = [];
  const seenBond = new Set();
  const marketingRecords = [];
  const seenMarketing = new Set();
  const inclusiveLimits = [];
  const seenLimits = new Set();
  const techRatings = [];
  const seenRatings = new Set();

  (parts || []).forEach((part) => {
    (part?.inclusiveLimits || part?.data?.inclusiveLimits || []).forEach((record) => {
      const key = techCreditKey(record);
      if (!key || seenLimits.has(key)) return;
      seenLimits.add(key);
      inclusiveLimits.push(record);
    });
  });

  (parts || []).forEach((part) => {
    (part?.techRatings || part?.data?.techRatings || []).forEach((record) => {
      const key = techCreditKey(record);
      if (!key || seenRatings.has(key)) return;
      seenRatings.add(key);
      techRatings.push(record);
    });
  });

  (parts || []).forEach((part) => {
    (part?.biddingEvents || part?.data?.biddingEvents || []).forEach((event) => {
      const key = bidEventKey(event);
      if (seenBidding.has(key)) return;
      seenBidding.add(key);
      biddingEvents.push(event);
    });
  });

  (parts || []).forEach((part) => {
    (part?.bondEvents || part?.data?.bondEvents || []).forEach((event) => {
      const key = bondEventKey(event);
      if (seenBond.has(key)) return;
      seenBond.add(key);
      bondEvents.push(event);
    });
  });

  (parts || []).forEach((part) => {
    (part?.capitalEvents || part?.data?.capitalEvents || []).forEach((event) => {
      const key = capitalEventKey(event);
      if (seenCapital.has(key)) return;
      seenCapital.add(key);
      capitalEvents.push(event);
    });
  });

  (parts || []).forEach((part) => {
    (part?.projectEvents || part?.data?.projectEvents || []).forEach((event) => {
      const key = projectEventKey(event);
      if (seenProject.has(key)) return;
      seenProject.add(key);
      projectEvents.push(event);
    });
  });

  (parts || []).forEach((part) => {
    (part?.marketingRecords || part?.data?.marketingRecords || []).forEach((record) => {
      const key = marketingRecordKey(record);
      if (!key || seenMarketing.has(key)) return;
      seenMarketing.add(key);
      marketingRecords.push(record);
    });
  });

  (parts || []).forEach((part) => {
    (part?.companies || part?.data?.companies || []).forEach((company) => {
      const name = String(company?.name || '').trim();
      if (!name || companyNames.has(name)) return;
      companyNames.add(name);
      companies.push(company);
    });
  });

  const relationOnly = !companies.length;
  (parts || []).forEach((part) => {
    (part?.relations || part?.data?.relations || []).forEach((relation) => {
      const from = String(relation?.from || '').trim();
      const to = String(relation?.to || '').trim();
      if (!from || !to || from === to) return;
      if (!relationOnly && !keepAllRelations) {
        const type = String(relation?.relationType || '');
        const inChain =
          type === '股东'
            ? companyNames.has(to)
            : type === '对外投资'
              ? companyNames.has(from)
              : companyNames.has(from) && companyNames.has(to);
        if (!inChain) return;
      }
      const key = `${from}::${to}::${relation?.relationType || ''}`;
      if (seenRelations.has(key)) return;
      seenRelations.add(key);
      relations.push({ ...relation, id: `xl-rel-${relations.length + 1}` });
    });
  });

  // 一级环节顺序：各文件的骨架表（chainOrder）按上传顺序拼接，重复名称只留第一次。
  const chainOrder = [];
  const seenChains = new Set();
  (parts || []).forEach((part) => {
    const labels = part?.chainOrder || part?.data?.chainOrder || [];
    (Array.isArray(labels) ? labels : []).forEach((label) => {
      const key = chainKey(label);
      if (!key || seenChains.has(key)) return;
      seenChains.add(key);
      chainOrder.push(label);
    });
  });

  // 二级环节顺序：同样按上传顺序拼接，同名环节内重复的二级环节只留第一次。
  const sectorBuckets = new Map();
  (parts || []).forEach((part) => {
    const source = part?.chainSectors || part?.data?.chainSectors || {};
    Object.entries(source).forEach(([chain, sectors]) => {
      const key = chainKey(chain);
      if (!key) return;
      if (!sectorBuckets.has(key)) {
        sectorBuckets.set(key, { chain, sectors: [], seen: new Set() });
      }
      const bucket = sectorBuckets.get(key);
      (Array.isArray(sectors) ? sectors : []).forEach((sector) => {
        const sectorKey = chainKey(sector);
        if (!sectorKey || bucket.seen.has(sectorKey)) return;
        bucket.seen.add(sectorKey);
        bucket.sectors.push(sector);
      });
    });
  });
  const chainSectors = {};
  sectorBuckets.forEach((bucket) => {
    if (bucket.sectors.length) chainSectors[bucket.chain] = bucket.sectors;
  });

  // 三级环节结构：各文件的骨架表按上传顺序合并（同名一级 / 二级合并，三级去重）。
  const chainTertiary = {};
  (parts || []).forEach((part) => {
    mergeChainTertiary(chainTertiary, part?.chainTertiary || part?.data?.chainTertiary || {});
  });

  const result = buildPayload(
    companies,
    relations,
    industryLabel,
    recognized,
    capitalEvents,
    projectEvents,
    biddingEvents,
    bondEvents,
    marketingRecords,
    chainOrder,
    chainSectors,
    chainTertiary,
    inclusiveLimits,
    techRatings,
  );
  return {
    ...result,
    chainOrder,
    chainSectors,
    chainTertiary,
    inclusiveLimits,
    techRatings,
    companies: result.data.companies,
    relations,
    capitalEvents,
    projectEvents,
    biddingEvents,
    bondEvents,
    marketingRecords,
    recognized,
  };
}

/**
 * 单文件解析（保留兼容）：自动识别企业信息表或关系表。
 */
export function parseAtlasWorkbook(buffer, industryLabel = '集成电路', fileName = '') {
  return parseAtlasUploads([{ name: fileName, buffer }], industryLabel);
}

/**
 * 生成上传模板：字段直接参照储能产业链真实表头。
 */
export function buildTemplateWorkbook(industryLabel = '集成电路') {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      [
        '企业名称',
        '统一社会信用代码',
        '主要环节',
        '全部环节',
        '省',
        '市',
        '上市',
        '证券代码',
        '分层',
        '主营/技术定位',
        '营业状态',
        '境内/境外',
        '公司概况/公司简介',
        '主要业务',
        '实际控制人',
        '高管任职/主要人员',
        '经纬度',
        '注册地址',
        '高新技术企业（是/否）',
        '科技型中小企业（是/否）',
        '专精特新小巨人企业（是/否）',
        '专精特新中小企业（是/否）',
        '国家技术创新示范企业（是/否）',
        '国家级制造业单项冠军企业（是/否）',
        '创新型中小企业（是/否）',
      ],
      [
        '示例科技有限公司',
        '91310000MA1FL12345',
        '矿产资源与化工原料',
        '矿产资源与化工原料;储能电池本体',
        '江苏省',
        '苏州市',
        '是',
        '600096',
        '头部',
        '磷矿/磷酸',
        '在营（开业）',
        '境内',
        '示例科技有限公司是一家专注于磷化工全产业链运营的企业。',
        '磷矿采选、化肥生产与新能源材料业务。',
        '示例市国有资产监督管理委员会',
        '张某（董事长）；李某（总经理）',
        '120.585038,31.301285',
        '江苏省苏州市示例路 1 号',
        '是',
        '否',
        '是',
        '否',
        '否',
        '否',
        '否',
      ],
      [
        '示例制造有限公司',
        '91440300MA5FL67890',
        '储能电池本体',
        '储能电池本体',
        '广东省',
        '深圳市',
        '否',
        '',
        '腰部',
        '电芯/模组',
        '在营（开业）',
        '境内',
        '示例制造有限公司主营储能电芯与模组研发制造。',
        '电芯、模组及储能系统集成。',
        '王某',
        '王某（董事长）；赵某（财务负责人）',
        '114.057868,22.543099',
        '广东省深圳市示例区示例路 2 号',
        '否',
        '是',
        '否',
        '是',
        '否',
        '否',
        '是',
      ],
    ]),
    `${industryLabel}企业信息表`,
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '客户名称', '合作金额(万元)', '占比(%)', '最后关联日期', '数据来源'],
      ['示例科技有限公司', '示例制造有限公司', '8088.47', '', '2026-03-24', '公开披露'],
    ]),
    '客户',
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['企业名称', '供应商名称', '合作金额(万元)', '占比(%)', '最后关联日期', '数据来源'],
      ['示例制造有限公司', '示例科技有限公司', '0', '', '2026-11-18', '招投标'],
    ]),
    '供应商',
  );
  return workbook;
}

export function workbookToArrayBuffer(workbook) {
  return XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
}

/**
 * 从当前已解析的数据源回导出 Excel，供早期未保存原件的上传记录下载。
 * 字段口径与上传模板一致，保证导出文件仍可作为数据源再次上传。
 */
export function buildDataSourceWorkbook(data, industryLabel = '产业') {
  const workbook = XLSX.utils.book_new();
  const companies = list(data?.companies);
  const relations = list(data?.relations);

  const companyRows = companies.map((company, index) => ({
    序号: index + 1,
    企业名称: company.name || '',
    统一社会信用代码: company.creditCode || '',
    主要环节: company.chain || '',
    全部环节: list(company.level2).join(';'),
    省: company.region?.province || '',
    市: company.region?.city || '',
    上市: company.tags?.includes('上市企业') ? '是' : '否',
    证券代码: company.stockCode || '',
    分层: TIER_EXPORT_LABELS[company.tier] || '',
    '主营/技术定位': list(company.level2).join(';'),
    营业状态: company.businessStatus || '',
    '境内/境外': company.domestic || '',
    '公司概况/公司简介': company.companyProfile || '',
    主要业务: company.mainBusiness || '',
    关键技术: company.keyTechnology || '',
    实际控制人: company.actualController || '',
    '高管任职/主要人员': company.executives || '',
    经纬度:
      company.location && Number.isFinite(company.location.lng)
        ? `${company.location.lng},${company.location.lat}`
        : '',
    注册地址: company.address || '',
    '高新技术企业（是/否）': company.qualifications?.highTech ? '是' : '否',
    '科技型中小企业（是/否）': company.qualifications?.techSme ? '是' : '否',
    '专精特新小巨人企业（是/否）': company.qualifications?.littleGiant ? '是' : '否',
    '专精特新中小企业（是/否）': company.qualifications?.srdiSme ? '是' : '否',
    '国家技术创新示范企业（是/否）': company.qualifications?.techInnovationDemo ? '是' : '否',
    '国家级制造业单项冠军企业（是/否）': company.qualifications?.manufacturingChampion
      ? '是'
      : '否',
    '创新型中小企业（是/否）': company.qualifications?.innovativeSme ? '是' : '否',
  }));
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet(companyRows.length ? companyRows : [{ 提示: '暂无企业数据' }]),
    `${industryLabel}企业信息表`.slice(0, 28),
  );

  const relationTypes = Array.from(
    new Set(relations.map((relation) => relation.relationType).filter(Boolean)),
  );
  const typeToSheet = {
    客户: '客户',
    供应商: '供应商',
    股东: '股权_股东',
    对外投资: '股权_对外投资',
  };
  const sheetGroups = new Map();
  relationTypes.forEach((type) => {
    const sheetName = typeToSheet[type] || String(type).slice(0, 28);
    if (!sheetGroups.has(sheetName)) sheetGroups.set(sheetName, []);
    sheetGroups
      .get(sheetName)
      .push(...relations.filter((relation) => relation.relationType === type));
  });
  if (!sheetGroups.size) {
    sheetGroups.set('客户', []);
    sheetGroups.set('供应商', []);
  }
  sheetGroups.forEach((rows, sheetName) => {
    const sheetRows = rows.map((relation, index) => ({
      序号: index + 1,
      企业名称: relation.from || '',
      关联方名称: relation.to || '',
      关系类型: relation.relationType || '',
      合作金额: relation.amount || '',
      日期: relation.relDate || '',
      数据来源: relation.source || '',
      来源表: relation.sourceTable || '',
      说明: relation.description || '',
    }));
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(
        sheetRows.length
          ? sheetRows
          : [{ 提示: `暂无${relationTypes.length ? sheetName : '关系'}数据` }],
      ),
      sheetName.slice(0, 28),
    );
  });
  return workbook;
}
