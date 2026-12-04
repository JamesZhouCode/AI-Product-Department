import { normalize } from '../../shared/text.js';
import { isSupplyRelation, relationPeer, relationRoleFor } from '../map/mapFeatures.js';

/**
 * 客户信息卡「供销关系」的对端口径。
 *
 * 一条关系记录对应一个对端企业，同一家企业的多条记录合并成一行；合并后按
 * 「链上在前、链外在后」排序 —— 链上企业对端有坐标、点得开信息卡，优先看。
 * 链外对端没有经纬度（来自 /api/atlas/offchain-relations），只展示不跳转。
 *
 * 客户 / 供应商分开成两组：一条记录可能来自对端企业的表（A 的「客户表」里写着 B），
 * 只看记录类型会把上游供应商写成客户，所以按「本企业在这场交易里是供货方还是采购方」
 * 判定（relationRoleFor，与地图关系线的箭头/配色同一口径）。一家企业既买又卖时，
 * 两组里各出现一次，各自只带自己那个方向的关系。
 */

// 默认折叠时每组展示的对端家数，超过后出「更多」入口。
export const RELATION_PEER_LIMIT = 10;

export const RELATION_SIDES = [
  { key: 'customer', title: '客户', hint: '本企业 → 客户（下游）' },
  { key: 'supplier', title: '供应商', hint: '供应商 → 本企业（上游）' },
];

const ROLE_LABEL = { customer: '客户', supplier: '供应商' };
const ROLE_ORDER = { customer: 0, supplier: 1 };

export function relationRoleLabel(role) {
  return ROLE_LABEL[role] || '';
}

// 与地图关系线同一口径：先按「本企业在这场交易里是供货方还是采购方」判定，
// 兜底再按记录类型归类（历史脏数据可能两端都不是本企业）。
function roleFor(relation, entityName) {
  return (
    relationRoleFor(relation, entityName) ||
    (['客户', '经销'].includes(relation.relationType) ? 'customer' : 'supplier')
  );
}

function pushValue(list, value) {
  if (value === undefined || value === null || value === '') return;
  if (!list.includes(value)) list.push(value);
}

/**
 * @param {object} input
 * @param {Array} input.relations        链上关系（首屏 trim 包里的，两端都在链上）
 * @param {Array} input.offChainRelations 链外关系（对端不在链上、没有坐标）
 * @param {string} input.entityName      当前企业名（判定客户 / 供应商方向）
 * @param {string} [input.role]          'customer' / 'supplier'：只汇总该方向的关系
 * @returns {{peers: Array, onChainCount: number, offChainCount: number, totalRelations: number}}
 */
export function buildRelationPeers({
  relations = [],
  offChainRelations = [],
  entityName = '',
  role = '',
} = {}) {
  const peers = new Map();
  const matchesRole = (relation) => !role || roleFor(relation, entityName) === role;

  const add = (relation, onChain) => {
    if (!isSupplyRelation(relation) || !matchesRole(relation)) return;
    const name = relation.peer || relationPeer(relation, entityName);
    if (!name) return;
    const key = normalize(name);
    if (!key) return;
    let peer = peers.get(key);
    if (!peer) {
      peer = {
        key,
        peer: String(name).trim(),
        onChain,
        relations: [],
        roles: [],
        depths: [],
        sources: [],
      };
      peers.set(key, peer);
    }
    // 同名对端同时出现在两张清单里时以「链上」为准（链上端有坐标、可跳转）。
    if (onChain) peer.onChain = true;
    peer.relations.push(relation);
    pushValue(peer.roles, roleFor(relation, entityName));
    pushValue(peer.depths, relation.depth);
    pushValue(peer.sources, relation.source);
  };

  for (const relation of relations || []) add(relation, true);
  for (const relation of offChainRelations || []) add(relation, false);

  const list = Array.from(peers.values()).map((peer) => ({
    ...peer,
    roles: peer.roles.sort((a, b) => (ROLE_ORDER[a] ?? 9) - (ROLE_ORDER[b] ?? 9)),
    depths: peer.depths.slice().sort((a, b) => a - b),
  }));

  list.sort(
    (a, b) =>
      // 1. 链上企业优先
      Number(b.onChain) - Number(a.onChain) ||
      // 2. 客户方向在前（与地图「本企业 → 客户」的箭头方向一致）
      (ROLE_ORDER[a.roles[0]] ?? 9) - (ROLE_ORDER[b.roles[0]] ?? 9) ||
      // 3. 关系条数多的在前
      b.relations.length - a.relations.length ||
      a.peer.localeCompare(b.peer, 'zh-CN'),
  );

  return {
    peers: list,
    onChainCount: list.filter((peer) => peer.onChain).length,
    offChainCount: list.filter((peer) => !peer.onChain).length,
    totalRelations: list.reduce((total, peer) => total + peer.relations.length, 0),
  };
}

/**
 * 客户 / 供应商两组分别汇总；summary 按「去重后的对端」统计，供区块标题使用
 * （一家企业既买又卖时，两组计数相加会把它算两遍）。
 */
export function buildSupplyRelationGroups({
  relations = [],
  offChainRelations = [],
  entityName = '',
} = {}) {
  const all = buildRelationPeers({ relations, offChainRelations, entityName });
  const groups = RELATION_SIDES.map((side) => ({
    ...side,
    ...buildRelationPeers({ relations, offChainRelations, entityName, role: side.key }),
  }));
  return {
    groups,
    summary: {
      peerCount: all.peers.length,
      onChainCount: all.onChainCount,
      offChainCount: all.offChainCount,
      totalRelations: all.totalRelations,
    },
  };
}
