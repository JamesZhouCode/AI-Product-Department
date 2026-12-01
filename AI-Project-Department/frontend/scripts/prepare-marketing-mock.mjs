// 生成算力产业「客户营销点亮」模拟数据：public/data/marketing/compute-marketing-mock.json
// 用法：node scripts/prepare-marketing-mock.mjs
// 规则：
//   - 从 companies-compute.json 抽样（固定种子，可重跑复现），约 28% 企业有营销事件；
//   - 事件类型分布决定营销状态分布（营销中/已开户/已存款/已贷款 四档齐全）；
//   - 事件字段与需求 7.2 营销事件明细表一致，关联键 enterpriseId = company.id；
//   - 不会写入 companies-compute.json，纯旁路文件。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceFile = path.join(root, 'public/data/industries/companies-compute.json');
const outputFile = path.join(root, 'public/data/marketing/compute-marketing-mock.json');

// mulberry32 固定种子伪随机，保证可复现。
function mulberry32(seed) {
  return function next() {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261119);
const pick = (list) => list[Math.floor(rand() * list.length)];
const pickN = (list, n) => {
  const pool = [...list];
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  return out;
};

const BRANCHES = ['北京分行', '上海分行', '深圳分行', '杭州分行', '成都分行', '西安分行', '武汉分行', '南京分行'];
const MANAGERS = ['王磊', '李婷', '张远航', '陈曦', '刘倩', '赵鹏', '孙雨薇', '周子墨', '吴敏', '郑浩', '高翔', '林芳'];
const PRODUCTS = ['流动资金贷款', '科技型企业贷', '项目贷款', '供应链融资', '银行承压汇票贴现', '并购贷款', '债券承销', '现金管理', '代发工资'];
const CONTENT_BY_TYPE = {
  phone_call: [
    '电话沟通企业近况，介绍我行科技金融产品体系',
    '电话回访，了解企业年内融资安排与资金缺口',
    '电话联系财务负责人，预约上门拜访时间',
  ],
  visit: [
    '上门拜访，实地考察生产基地与研发中心',
    '上门对接财务部，交换企业授信需求材料',
    '走访企业，调研扩产项目进度与用款节奏',
  ],
  product_intro: [
    '推介科技型企业贷与知识产权质押方案',
    '介绍供应链融资方案，覆盖上游芯片采购场景',
    '推介项目贷款与绿色金融组合方案',
  ],
  demand_comm: [
    '沟通扩产项目融资需求，明确金额与期限意向',
    '对接流动资金缺口，讨论担保结构与定价',
    '沟通发债与贷款组合方案，企业反馈积极',
  ],
  account_open: [
    '客户在我行开立基本户，完成账户激活',
    '开立结算账户并签约代发工资服务',
    '完成开户面签，账户进入正常使用',
  ],
  deposit: [
    '客户首笔沉淀资金到账，启动存款合作',
    '闲置资金转入我行结构性存款 3000 万元',
    '募投资金归集至我行账户，日均留存稳定',
  ],
  loan: [
    '流动资金贷款 5000 万元放款到账',
    '科技型企业贷授信落地 1.2 亿元并首笔提款',
    '项目贷款批复后按建设进度分期提款',
  ],
};
const RESULT_BY_TYPE = {
  phone_call: ['已触达', '约定后续拜访', '待进一步跟进'],
  visit: ['已完成拜访', '获得对接人信息', '需二次拜访'],
  product_intro: ['产品获得认可', '客户有兴趣，需报价', '暂无需求，保持联系'],
  demand_comm: ['需求明确', '需求待内部确认', '规模与期限初步锁定'],
  account_open: ['开户完成', '账户激活', '结算关系建立'],
  deposit: ['首笔存款到账', '存款合作启动', '资金持续留存'],
  loan: ['贷款放款完成', '首笔提款完成', '授信落地'],
};
const NEXT_PLANS = [
  '一周内跟进反馈',
  '两周内提交方案',
  '推进尽调清单',
  '跟踪提款进度',
  '季度回访',
  '',
];

const TYPE_WEIGHTS = [
  ['phone_call', 16],
  ['visit', 12],
  ['product_intro', 14],
  ['demand_comm', 14],
  ['account_open', 16],
  ['deposit', 14],
  ['loan', 14],
];
const TYPE_POOL = TYPE_WEIGHTS.flatMap(([type, weight]) => Array.from({ length: weight }, () => type));

// 营销状态分布目标（有事件企业内部）：营销中 22% / 已开户 26% / 已存款 26% / 已贷款 26%。
const STATUS_TYPE_PLAN = {
  marketing: ['phone_call', 'visit', 'product_intro', 'demand_comm'],
  account: ['demand_comm', 'account_open', 'account_open'],
  deposit: ['account_open', 'deposit', 'deposit'],
  loan: ['deposit', 'loan', 'loan'],
};
const STATUS_WEIGHTS = [
  ['marketing', 22],
  ['account', 26],
  ['deposit', 26],
  ['loan', 26],
];
const STATUS_POOL = STATUS_WEIGHTS.flatMap(([status, weight]) => Array.from({ length: weight }, () => status));

const MARKETED_RATIO = 0.28;

function isoDate(monthsAgo) {
  const date = new Date();
  date.setMonth(date.getMonth() - monthsAgo);
  date.setDate(1 + Math.floor(rand() * 27));
  return date.toISOString().slice(0, 10);
}

function eventFor(company, index, statusIntent) {
  const types = STATUS_TYPE_PLAN[statusIntent];
  // 最后一条事件决定状态档，前面的历史事件从更早阶段里取。
  const ladder = ['phone_call', 'visit', 'product_intro', 'demand_comm', 'account_open', 'deposit', 'loan'];
  const lastType = pick(types);
  const lastRank = ladder.indexOf(lastType);
  const historyTypes = [];
  const historyCount = rand() < 0.55 ? Math.floor(rand() * 2) : 0;
  for (let i = 0; i < historyCount; i += 1) {
    const candidates = ladder.slice(0, Math.max(1, lastRank));
    historyTypes.push(pick(candidates.length ? candidates : ['phone_call']));
  }
  const typesForEvents = [...historyTypes, lastType];
  const branch = pick(BRANCHES);
  const manager = pick(MANAGERS);
  const months = [...typesForEvents.keys()].map(() => Math.floor(rand() * 12)).sort((a, b) => a - b);
  return typesForEvents.map((type, i) => ({
    eventId: `mk-${company.id.slice(3)}-${index}${i}`.toLowerCase(),
    enterpriseId: company.id,
    eventType: type,
    eventTime: isoDate(months[i] ?? 0),
    managerName: rand() < 0.75 ? manager : pick(MANAGERS),
    branchName: branch,
    marketingProduct: pick(PRODUCTS),
    marketingContent: pick(CONTENT_BY_TYPE[type]),
    marketingResult: pick(RESULT_BY_TYPE[type]),
    nextPlan: pick(NEXT_PLANS),
    createdAt: isoDate(months[i] ?? 0),
  }));
}

const payload = JSON.parse(readFileSync(sourceFile, 'utf8'));
const companies = Array.isArray(payload.companies) ? payload.companies : [];
console.log(`source companies: ${companies.length}`);

// 关键演示企业：寒武纪固定为「已贷款」叙事。
const featuredIds = new Set(['cp-91110108MA0044ED5J']);

const events = [];
let eventSeq = 0;
for (const company of companies) {
  const featured = featuredIds.has(company.id);
  const willMarket = featured || rand() < MARKETED_RATIO;
  if (!willMarket) continue;
  const statusIntent = featured ? 'loan' : pick(STATUS_POOL);
  events.push(...eventFor(company, eventSeq, statusIntent));
  eventSeq += 1;
}

// 统计状态分布（按最高档）。
const EVENT_STATUS_RANK = {
  phone_call: 1,
  visit: 1,
  product_intro: 1,
  demand_comm: 1,
  account_open: 2,
  deposit: 3,
  loan: 4,
};
const statusCount = {};
const byCompany = new Map();
for (const event of events) {
  const list = byCompany.get(event.enterpriseId) || [];
  list.push(event);
  byCompany.set(event.enterpriseId, list);
}
for (const list of byCompany.values()) {
  const top = Math.max(...list.map((event) => EVENT_STATUS_RANK[event.eventType]));
  const key = { 1: 'marketing', 2: 'account', 3: 'deposit', 4: 'loan' }[top];
  statusCount[key] = (statusCount[key] || 0) + 1;
}

const output = {
  generatedAt: new Date().toISOString(),
  schemaVersion: 1,
  industry: '算力产业',
  industryCode: 'CP',
  note: '模拟营销事件数据，关联键 enterpriseId=company.id（cp-<统一社会信用代码>），仅供前端点亮功能演示，接入行内 CRM 后由 API 替换。',
  counts: {
    companies: companies.length,
    marketedCompanies: byCompany.size,
    events: events.length,
    statusDistribution: statusCount,
  },
  events: events.sort((a, b) => a.eventTime.localeCompare(b.eventTime)),
};

mkdirSync(path.dirname(outputFile), { recursive: true });
writeFileSync(outputFile, `${JSON.stringify(output, null, 1)}\n`, 'utf8');
console.log(`events: ${events.length}, marketed companies: ${byCompany.size}`);
console.log('status distribution:', statusCount);
console.log(`written: ${outputFile}`);
