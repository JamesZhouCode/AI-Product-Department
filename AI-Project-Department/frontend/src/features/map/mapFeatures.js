import { chainGroupFor } from '../../chainPalette.js';
import { BANK_RELATION_LABELS } from '../company/bankRelations.js';
import { normalize } from '../../shared/text.js';
import { hasMarketingOpportunity, isListedCompany } from './mapTags.js';
import { RELATION_LINE_COLOR, relationLineColor } from '../../shared/relationTypes.js';

// 坐标工具（pointKey / 同坐标错开 staggeredCoordinates）在 mapCoordinates.js，
// 此处转发导出保持既有调用点不变。
export { offChainRingOffsets, pointKey, staggeredCoordinates } from './mapCoordinates.js';

// 链外供销对端汇总：关系表里同一对端可能有多条记录（不同项目 / 不同日期），
// 地图上按「对端企业」合并成一个点位，条数挂在 count 上（tooltip 与线宽可用）。
export function summarizeOffChainPeers(relations, focusName) {
  const groups = new Map();
  for (const relation of relations || []) {
    const peer = relation.peer || relationPeer(relation, focusName);
    if (!peer) continue;
    const key = normalize(peer);
    if (!groups.has(key)) groups.set(key, { name: peer, count: 0, relations: [] });
    const group = groups.get(key);
    group.count += 1;
    group.relations.push(relation);
  }
  return Array.from(groups.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'),
  );
}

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
      // 营销契机（IPO / 并购重组 / 再融资 / 招投标 / 发行债券 / 重大项目）：
      // 地图点位左上角挂小灯泡标志。
      hasOpportunity: hasMarketingOpportunity(company),
      selected: false,
    },
  };
}

// 关系线的「语义起点 / 终点」：地图上的箭头按这个顺序绘制（虚线本身看不出方向）。
//
// 上传表的两种类型已统一成「供应方 → 需求方」：客户表是 锚点企业 → 客户，供应商表是
// 供应商 → 锚点企业；早期内部口径「供应」把企业放在 from、供应商放在 to，需要反过来。
//
// 但同一个选中企业同时会拿到别人表里的记录：A 的「客户表」里写着 B，这条对 B 来说
// 其实是「B 的供应商」。所以带上 focusName（当前选中的企业）时，方向与配色按「选中企业
// 的角色」判定，而不是按记录的类型：
//   选中企业是需求方 → 供应商 → 企业（蓝，箭头指向选中企业）
//   选中企业是供应方 → 企业 → 客户/经销商（橙，箭头背离选中企业）
// 这样蓝色永远指向选中企业、橙色永远戳向经销商，与图例文案严格一致。
function isReversedRelation(relation) {
  return relation?.relationType === '供应';
}

export function relationEndpoints(from, to, relation, focusName) {
  if (!from?.location || !to?.location) return null;
  const reversed = isReversedRelation(relation);
  const supplier = reversed ? to : from;
  const buyer = reversed ? from : to;
  const focus = normalize(focusName || '');
  if (focus && normalize(buyer?.name ?? '') === focus) {
    // 选中企业是需求方：箭头由供应商指向选中企业。
    return { start: supplier, end: buyer, direction: 'in', color: RELATION_LINE_COLOR['供应商'] };
  }
  if (focus && normalize(supplier?.name ?? '') === focus) {
    // 选中企业是供应方：箭头由选中企业指向客户 / 经销商。
    return { start: supplier, end: buyer, direction: 'out', color: RELATION_LINE_COLOR['客户'] };
  }
  // 没有聚焦企业（单测 / 其他调用点）：按记录自带的供应方 → 需求方方向画。
  return {
    start: supplier,
    end: buyer,
    direction: 'flow',
    color: relationLineColor(relation?.relationType),
  };
}

export function relationFeature(from, to, relation, focusName) {
  const endpoints = relationEndpoints(from, to, relation, focusName);
  if (!endpoints) return null;
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [endpoints.start.location.lng, endpoints.start.location.lat],
        [endpoints.end.location.lng, endpoints.end.location.lat],
      ],
    },
    properties: {
      id: relation.id,
      from: relation.from,
      to: relation.to,
      // 地图文案（关系说明卡）按「选中企业视角」的类型展示：蓝线读作供应、橙线读作经销，
      // 原始记录类型（客户 / 供应商）留在 sourceRelationType 里备查。
      relationType:
        endpoints.direction === 'in'
          ? '供应商'
          : endpoints.direction === 'out'
            ? '客户'
            : relation.relationType,
      sourceRelationType: relation.relationType,
      // 线色随要素下发：与图例共用 shared/relationTypes 的同一份配色，避免两边走岔。
      // 选中企业视角下按角色取色（蓝=上游供应商、橙=下游客户），与箭头方向同源。
      lineColor: endpoints.color,
      direction: endpoints.direction,
      depth: relation.depth,
      source: relation.source || '来源待补',
    },
  };
}

// 选中企业在这条关系里的角色：customer = 本企业供货给对端（对端是客户），
// supplier = 对端供货给本企业（对端是供应商）。与地图箭头/配色同一口径：
// 记录可能来自对端企业的表（A 的客户表里写着 B），所以不看记录类型，看供应方是谁。
export function relationRoleFor(relation, entityName) {
  const focus = normalize(entityName || '');
  if (!focus || !relation) return null;
  const reversed = isReversedRelation(relation);
  const supplier = reversed ? relation.to : relation.from;
  const buyer = reversed ? relation.from : relation.to;
  if (normalize(supplier || '') === focus) return 'customer';
  if (normalize(buyer || '') === focus) return 'supplier';
  return null;
}

export function relationPeer(relation, entityName) {
  return normalize(relation.from) === normalize(entityName) ? relation.to : relation.from;
}

// 供销类关系口径在 shared/relationTypes.js（无内部依赖，便于单测），此处转发导出。
export {
  RELATION_LINE_COLOR,
  SUPPLY_RELATION_TYPES,
  isSupplyRelation,
  relationLineColor,
} from '../../shared/relationTypes.js';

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
