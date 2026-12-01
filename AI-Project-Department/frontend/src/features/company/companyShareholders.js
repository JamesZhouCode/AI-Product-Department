// 企业详情卡「股东信息」：从关系数据中取该企业的股东记录，
// 按持股比例 → 出资额降序取前 10 条。地图关系线不画股东数据（只画供销）。
import { normalize } from '../../shared/text.js';

export const SHAREHOLDER_LIMIT = 10;

function shareNumber(value) {
  const text = String(value ?? '').replace(/[%％\s]/g, '');
  const num = Number(text);
  return Number.isFinite(num) ? num : -1;
}

function amountNumber(value) {
  const num = Number(String(value ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(num) ? num : -1;
}

/**
 * 批量建索引：一次遍历全部关系，按「企业端（to）名称」归集股东/股权类关系。
 * 上传的企业表 + 关系表规模可达「数千家企业 × 数十万条关系」，逐企业扫全量
 * 关系的 O(企业 × 关系) 开销会让导入卡在解析阶段数分钟，这里改成一次遍历后
 * 每家企业只处理自己的那一小撮关系。
 */
export function buildShareholderIndex(relations = []) {
  const index = new Map();
  for (const relation of relations || []) {
    const type = String(relation?.relationType || '');
    if (type !== '股东' && type !== '股权') continue;
    const key = normalize(relation?.to || '');
    if (!key) continue;
    const bucket = index.get(key);
    if (bucket) bucket.push(relation);
    else index.set(key, [relation]);
  }
  return index;
}

/** 从预建索引取股东列表，结果与 shareholderEntriesFor 一致。 */
export function shareholderEntriesFromIndex(entity, index, limit = SHAREHOLDER_LIMIT) {
  const name = normalize(entity?.name || '');
  if (!name || !index) return [];
  return toEntries(entity, name, index.get(name) || [], limit);
}

/**
 * 取某家企业的股东列表（最多 SHAREHOLDER_LIMIT 条大股东）。
 * 兼容两种关系口径：
 * - 上传 Excel（股东表）：from=股东名称, to=锚点企业, relationType='股东'
 * - 默认分片数据（十大股东明细）：from=股东, to=企业, relationType='股权'
 * 两者企业端都在 to。对外投资（企业 → 被投企业）不属于本企业股东，不取。
 */
export function shareholderEntriesFor(entity, relations = [], limit = SHAREHOLDER_LIMIT) {
  const name = normalize(entity?.name || '');
  if (!name) return [];
  return toEntries(entity, name, relations || [], limit);
}

function toEntries(entity, name, relations, limit) {
  const rows = [];
  const seen = new Set();
  for (const relation of relations) {
    const type = String(relation?.relationType || '');
    if (type !== '股东' && type !== '股权') continue;
    if (normalize(relation?.to) !== name) continue;
    const holder = String(relation?.from || '').trim();
    if (!holder || holder === entity.name) continue;
    const key = normalize(holder);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      name: holder,
      sharePct: relation.sharePct ?? '',
      amount: relation.amount ?? '',
      relDate: relation.relDate || relation.relYear || '',
      sourceTable: relation.sourceTable || '',
      basis: relation.basis || relation.description || '',
    });
  }
  // 最大股东在前：先按持股比例，再按出资额，均为空保持原顺序。
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const pctDiff = shareNumber(b.row.sharePct) - shareNumber(a.row.sharePct);
      if (pctDiff !== 0) return pctDiff;
      const amountDiff = amountNumber(b.row.amount) - amountNumber(a.row.amount);
      if (amountDiff !== 0) return amountDiff;
      return a.index - b.index;
    })
    .slice(0, limit)
    .map(({ row }) => row);
}
