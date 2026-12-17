// 客户营销点亮 · 营销状态模型（纯函数，无副作用）。
//
// 设计口径：
//   1) 营销状态由有效营销事件驱动计算，而非人工直接改字段；
//   2) 状态只升不降（高阶段事件覆盖低阶段），历史事件永不删除；
//   3) 状态五档对应银行营销漏斗：已营销 → 已开户 → 已存款 → 已贷款 → 中收；
//      地图上用不同颜色的旗子（插旗）表示企业当前所处阶段；
//   4) 商机暂停/流失/重新待跟进是修正标记，不改变既有状态的层级计算，
//      仅在展示层标注（保留历史、不覆盖）；
//   5) 全部统计按统一企业 ID（cp-<统一社会信用代码>）去重，绝不按名称关联。

export const MARKETING_STATUSES = {
  none: { key: 'none', label: '未营销', color: '#9aa7b2', rank: 0 },
  marketing: { key: 'marketing', label: '已营销', color: '#3b82c4', rank: 1 },
  account: { key: 'account', label: '已开户', color: '#2f9e6e', rank: 2 },
  deposit: { key: 'deposit', label: '已存款', color: '#e08a2f', rank: 3 },
  loan: { key: 'loan', label: '已贷款', color: '#d64545', rank: 4 },
  // 中收（中间业务收入）：手续费 / 佣金类业务落地，与存贷款并列的一项达成。
  fee: { key: 'fee', label: '中收', color: '#7b5bc7', rank: 5 },
  // 重点产品结算：重点产品（结算类）落地。企业营销信息表里对应的「有重点产品结算」列，
  // 目前表里普遍还没有这一列，前端照常列进「营销进度」下拉（计数 0 时置灰），
  // 后续上传的表补上该列即自动生效，不需要改代码。
  settlement: { key: 'settlement', label: '重点产品结算', color: '#c2478a', rank: 6 },
};

// 地图上不插旗的状态：「营销中」只作为营销动作阶段的记录，地图从「已开户」起才插旗，
// 避免大量刚接触的企业把点位铺满。筛选、统计与详情卡仍照常按该状态计算。
export const MARKETING_STATUS_WITHOUT_FLAG = new Set(['marketing']);

/** 地图插旗用的状态列表：去掉不插旗的档位，其余保持原顺序（层级从高到低）。 */
export function flagStatusesFor(statuses = []) {
  return (statuses || []).filter((key) => key && !MARKETING_STATUS_WITHOUT_FLAG.has(key));
}

export const MARKETING_STATUS_ORDER = [
  'none',
  'marketing',
  'account',
  'deposit',
  'loan',
  'fee',
  'settlement',
];

// 上传的企业营销信息表 → 营销状态（不依赖事件，直接按表里的「是/否」列判定）。
// 一行企业同时可能达成多个阶段（已开户 + 已存款 + 中收），state.statuses 保留全部，
// state.status 取最高档用于图例 / 统计 / 单旗展示。
export const MARKETING_STATE_RECORD_FIELDS = [
  ['marketed', 'marketing'],
  ['account', 'account'],
  ['deposit', 'deposit'],
  ['loan', 'loan'],
  ['fee', 'fee'],
  ['settlement', 'settlement'],
];

export function buildMarketingState(record = {}) {
  const reached = MARKETING_STATE_RECORD_FIELDS.filter(([field]) => Boolean(record[field])).map(
    ([, status]) => status,
  );
  const statuses = MARKETING_STATUS_ORDER.filter((key) => reached.includes(key)).reverse();
  return {
    status: statuses[0] || 'none',
    statuses,
    marketed: Boolean(record.marketed),
    account: Boolean(record.account),
    deposit: Boolean(record.deposit),
    loan: Boolean(record.loan),
    fee: Boolean(record.fee),
    settlement: Boolean(record.settlement),
    depositLevel: String(record.depositLevel || ''),
    loanLevel: String(record.loanLevel || ''),
    feeLevel: String(record.feeLevel || ''),
    settlementLevel: String(record.settlementLevel || ''),
    // 营销日志：表里的自由文本（「2022年7月拜访、10月开户…」），详情卡原样展示，
    // 不再拆成结构化事件 —— 表里没有独立的营销时间 / 方式 / 结果列。
    log: String(record.log || '').trim(),
    source: '企业营销信息表',
  };
}

/** 表驱动的营销档案：与 marketingProfileFor 同构，额外带 statuses / levels。 */
export function marketingProfileFromState(state) {
  const statuses = Array.isArray(state?.statuses) ? state.statuses : [];
  return {
    status: state?.status || statuses[0] || 'none',
    statuses,
    events: [],
    firstTime: '',
    lastTime: '',
    branches: [],
    managers: [],
    products: [],
    paused: false,
    lost: false,
    fromTable: true,
    // 营销日志（企业营销信息表的自由文本），详情卡「营销状态」区块直接展示。
    log: String(state?.log || '').trim(),
    levels: {
      deposit: state?.depositLevel || '',
      loan: state?.loanLevel || '',
      fee: state?.feeLevel || '',
      settlement: state?.settlementLevel || '',
    },
  };
}

/** 上传数据集没有专属营销模拟事件：按企业 ID 复用算力事件模板，界面与算力拓客一致。 */
export function remapMockEvents(events, companies) {
  const ids = (companies || []).map((company) => company?.id).filter(Boolean);
  if (!ids.length) return [];
  return events.map((event, index) => ({
    ...event,
    eventId: `mk-upload-${index}-${event.eventId || ''}`,
    enterpriseId: ids[index % ids.length],
  }));
}

// 有效营销事件类型 → 至少进入的营销状态。
// 营销动作类事件（电话/拜访/推介/需求沟通）进入「营销中」；
// 开户 / 存款 / 贷款是里程碑事件，对应后三档。
// pause/lost/resume 为商机修正类事件，不参与状态升降。
export const MARKETING_EVENT_TYPES = {
  phone_call: { key: 'phone_call', label: '电话联系', minStatus: 'marketing' },
  visit: { key: 'visit', label: '上门拜访', minStatus: 'marketing' },
  product_intro: { key: 'product_intro', label: '产品推介', minStatus: 'marketing' },
  demand_comm: { key: 'demand_comm', label: '需求沟通', minStatus: 'marketing' },
  account_open: { key: 'account_open', label: '开户落地', minStatus: 'account' },
  deposit: { key: 'deposit', label: '存款落地', minStatus: 'deposit' },
  loan: { key: 'loan', label: '贷款落地', minStatus: 'loan' },
  pause: { key: 'pause', label: '商机暂停', minStatus: null },
  lost: { key: 'lost', label: '商机流失', minStatus: null },
  resume: { key: 'resume', label: '重新待跟进', minStatus: null },
};

const eventType = (key) => MARKETING_EVENT_TYPES[key] || null;

const byEventTimeAsc = (a, b) =>
  String(a.eventTime || a.createdAt || '').localeCompare(String(b.eventTime || b.createdAt || ''));

// 单企业营销状态：取全部事件中「至少进入状态」的最高档；lower events don't demote.
export function marketingStatusFor(events = []) {
  let current = MARKETING_STATUSES.none;
  for (const event of events) {
    const type = eventType(event.eventType);
    if (!type?.minStatus) continue;
    const target = MARKETING_STATUSES[type.minStatus];
    if (target.rank > current.rank) current = target;
  }
  return current.key;
}

// 单企业营销档案：状态 + 首次/最近营销时间 + 归口机构/客户经理/产品 + 商机修正标记。
export function marketingProfileFor(events = []) {
  if (!Array.isArray(events) || !events.length) {
    return {
      status: 'none',
      statuses: [],
      events: [],
      firstTime: '',
      lastTime: '',
      branches: [],
      managers: [],
      products: [],
      paused: false,
      lost: false,
      log: '',
    };
  }
  const sorted = [...events].sort(byEventTimeAsc);
  const flagOf = (key) => {
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const type = sorted[i].eventType;
      if (type === 'pause' || type === 'lost' || type === 'resume') return type === key;
      if (MARKETING_EVENT_TYPES[type]?.minStatus) return false; // 正向事件覆盖旧标记
    }
    return false;
  };
  const uniq = (values) => Array.from(new Set(values.filter(Boolean)));
  const managerCount = new Map();
  for (const event of sorted) {
    const manager = String(event.managerName || '').trim();
    if (manager) managerCount.set(manager, (managerCount.get(manager) || 0) + 1);
  }
  const managers = Array.from(managerCount.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);
  return {
    status: marketingStatusFor(sorted),
    statuses: achievedStatusesFor(sorted),
    events: [...sorted].reverse(), // 时间轴倒序（最近在前）
    firstTime: sorted[0]?.eventTime || '',
    lastTime: sorted[sorted.length - 1]?.eventTime || '',
    branches: uniq(sorted.map((event) => event.branchName)),
    managers,
    products: uniq(sorted.map((event) => event.marketingProduct)),
    paused: flagOf('pause'),
    lost: flagOf('lost'),
    log: '',
  };
}

// 事件列表 → { 企业ID: 事件[] } 分组；按 enterpriseId 关联，同企业多经理/多机构允许。
export function groupEventsByCompany(events = []) {
  const grouped = new Map();
  for (const event of events) {
    const key = String(event.enterpriseId || '').trim();
    if (!key) continue;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(event);
  }
  return grouped;
}

// 单企业已达成的营销状态集合（多旗插旗用）：每个正向事件至少进入一个状态，
// 全部去重后按状态层级从高到低返回（如 ['deposit','account']）。
// 地图上一个企业可同时插多面旗：最高档旗插在企业点位上，低档旗向右侧依次展开。
export function achievedStatusesFor(events = []) {
  const reached = new Set();
  for (const event of events || []) {
    const type = eventType(event?.eventType);
    if (type?.minStatus) reached.add(type.minStatus);
  }
  return MARKETING_STATUS_ORDER.filter((key) => reached.has(key)).reverse();
}

// 事件分组 → { 企业ID: 状态key } 状态表。
export function statusMapFromEvents(eventsById) {
  const statuses = new Map();
  for (const [companyId, events] of eventsById.entries()) {
    statuses.set(companyId, marketingStatusFor(events));
  }
  return statuses;
}

// 事件分组 → { 企业ID: 状态key[] } 多旗状态表（按层级从高到低）。
export function statusListMapFromEvents(eventsById) {
  const lists = new Map();
  for (const [companyId, events] of eventsById.entries()) {
    const list = achievedStatusesFor(events);
    if (list.length) lists.set(companyId, list);
  }
  return lists;
}

// 营销概览统计：按统一企业 ID 去重。
// companies 为当前筛选后的图谱企业（含未定位企业）；
// coverage = 已营销去重数 / 图谱企业去重总数。
export function marketingSummary(companies = [], statusById = new Map()) {
  const ids = new Set();
  let marketed = 0;
  for (const company of companies) {
    const id = String(company?.id || '').trim();
    if (!id || ids.has(id)) continue;
    ids.add(id);
    if ((statusById.get(id) || 'none') !== 'none') marketed += 1;
  }
  const total = ids.size;
  const unmarketed = total - marketed;
  return {
    total,
    marketed,
    unmarketed,
    coverage: total ? marketed / total : 0,
  };
}

// 新增营销事件的字段校验与归一化（对应需求 6.3：方式/时间/结果/内容必填，计划可选）。
export function normalizeMarketingDraft(draft = {}) {
  const eventTypeKey =
    draft.eventType && MARKETING_EVENT_TYPES[draft.eventType] ? draft.eventType : '';
  const eventTime = String(draft.eventTime || '').trim();
  const marketingResult = String(draft.marketingResult || '').trim();
  const marketingContent = String(draft.marketingContent || '').trim();
  if (!eventTypeKey) return { ok: false, error: '请选择营销方式' };
  if (!eventTime) return { ok: false, error: '请填写营销时间' };
  if (!marketingResult) return { ok: false, error: '请填写营销结果' };
  if (!marketingContent) return { ok: false, error: '请填写营销内容' };
  return {
    ok: true,
    event: {
      eventId: `mk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      eventType: eventTypeKey,
      eventTime,
      managerName: String(draft.managerName || '').trim() || '当前用户',
      branchName: String(draft.branchName || '').trim() || '本行',
      marketingProduct: String(draft.marketingProduct || '').trim(),
      marketingContent,
      marketingResult,
      nextPlan: String(draft.nextPlan || '').trim(),
      createdAt: new Date().toISOString(),
      source: 'manual',
    },
  };
}
