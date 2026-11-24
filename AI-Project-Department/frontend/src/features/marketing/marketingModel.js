// 客户营销点亮 · 营销状态模型（纯函数，无副作用）。
//
// 设计口径（对应《客户营销点亮功能开发需求》第二节）：
//   1) 营销状态由有效营销事件驱动计算，而非人工直接改字段；
//   2) 状态只升不降（高阶段事件覆盖低阶段），历史事件永不删除；
//   3) 商机暂停/流失/重新待跟进是修正标记，不改变既有状态的层级计算，
//      仅在展示层标注（保留历史、不覆盖）；
//   4) 全部统计按统一企业 ID（cp-<统一社会信用代码>）去重，绝不按名称关联。

export const MARKETING_STATUSES = {
  none: { key: 'none', label: '未营销', color: '#9aa7b2', rank: 0 },
  touched: { key: 'touched', label: '已触达', color: '#3b82c4', rank: 1 },
  engaged: { key: 'engaged', label: '有效营销', color: '#2f9e6e', rank: 2 },
  opportunity: { key: 'opportunity', label: '商机跟进', color: '#e08a2f', rank: 3 },
  partner: { key: 'partner', label: '已合作', color: '#7b5bc7', rank: 4 },
};

export const MARKETING_STATUS_ORDER = ['none', 'touched', 'engaged', 'opportunity', 'partner'];

// 有效营销事件类型 → 至少进入的营销状态。
// pause/lost/resume 为商机修正类事件，不参与状态升降。
export const MARKETING_EVENT_TYPES = {
  phone_call: { key: 'phone_call', label: '电话联系', minStatus: 'touched' },
  visit: { key: 'visit', label: '上门拜访', minStatus: 'touched' },
  product_intro: { key: 'product_intro', label: '产品推介', minStatus: 'engaged' },
  demand_comm: { key: 'demand_comm', label: '需求沟通', minStatus: 'engaged' },
  opportunity: { key: 'opportunity', label: '商机确认', minStatus: 'opportunity' },
  cooperation: { key: 'cooperation', label: '业务合作落地', minStatus: 'partner' },
  credit: { key: 'credit', label: '授信落地', minStatus: 'partner' },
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
    return { status: 'none', events: [], firstTime: '', lastTime: '', branches: [], managers: [], products: [], paused: false, lost: false };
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
    events: [...sorted].reverse(), // 时间轴倒序（最近在前）
    firstTime: sorted[0]?.eventTime || '',
    lastTime: sorted[sorted.length - 1]?.eventTime || '',
    branches: uniq(sorted.map((event) => event.branchName)),
    managers,
    products: uniq(sorted.map((event) => event.marketingProduct)),
    paused: flagOf('pause'),
    lost: flagOf('lost'),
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

// 事件分组 → { 企业ID: 状态key } 状态表。
export function statusMapFromEvents(eventsById) {
  const statuses = new Map();
  for (const [companyId, events] of eventsById.entries()) {
    statuses.set(companyId, marketingStatusFor(events));
  }
  return statuses;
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
  const eventTypeKey = draft.eventType && MARKETING_EVENT_TYPES[draft.eventType] ? draft.eventType : '';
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
