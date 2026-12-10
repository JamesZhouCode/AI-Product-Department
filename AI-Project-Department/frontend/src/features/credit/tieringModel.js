/**
 * 通用分层分类模型（《通用分层分类模型_20261201》）的前端落地实现。
 *
 * 骨架：一票否决（第 0 层）→ 七维加权打分（满分 100，权重按产业配置）→ 分层映射。
 * 分层映射以企业信息表「分层」列为锚（龙头 → 头部、骨干 → 腰部、长尾 → 尾部），
 * 保证与管理员上传的 Excel 逐户、逐档一致；表内缺「分层」列的企业才用分数阈值兜底。
 *
 * 行业专属参数（榜单、环节枚举、环节价值分层、七维权重）集中在 INDUSTRY_PROFILES，
 * 换行业只补一份参数，不改打分逻辑。三个产业权重不同：
 * 储能偏规模与份额、算力偏客户与环节、集成电路偏技术。
 *
 * 外部榜单尚未接入：七个维度一律走「未入榜」路径，并在判定依据里写明，
 * 不虚构榜单名次与市占率，避免把演示分当成外部核实结果。
 */

export const MODEL_NAME = '通用分层分类模型';
export const MODEL_VERSION = 'V20261201';
export const MODEL_UPDATED_AT = '2026-12-01';

// ④ 分层：以表内「分层」列为准；下面这对阈值只用于表内未标注分层的企业兜底，
//    实际取值由 buildTieringModel 按表内龙头 / 骨干的最低分动态校准。
export const TIER_THRESHOLDS = { head: 75, waist: 55 };

export const TIER_META = {
  head: {
    key: 'head',
    label: '头部',
    range: '表内龙头',
    note: '优先客户 / 重点经营对象',
    color: '#168d69',
  },
  waist: {
    key: 'waist',
    label: '腰部',
    range: '表内骨干',
    note: '常规经营 / 培育对象',
    color: '#ed861d',
  },
  tail: {
    key: 'tail',
    label: '尾部',
    range: '表内长尾',
    note: '禁入 / 观察名单',
    color: '#c23b37',
  },
  veto: {
    key: 'veto',
    label: '尾部（禁入）',
    range: '一票否决',
    note: '不参与打分',
    color: '#8f2f2b',
  },
};

// ③ 维度打分：七维权重合计 = 100。
// 这里的 weight 是「通用口径」基准权重，同时也是各维度原始分的满分档；
// 每个产业在 INDUSTRY_PROFILES[industry].weights 里另有一套权重（同样合计 100），
// 打分时把原始档位按比例折算到本行业权重，保证不同产业的侧重点不同而满分恒为 100。
export const TIERING_DIMENSIONS = [
  {
    key: 'position',
    name: '行业地位',
    weight: 18,
    tone: '#1769e0',
    basis: '榜单排名 / 细分龙头',
    listedRule:
      '按【权威榜单】名次分档：全球龙头 18 · 全球一线 16 · 环节龙头 15 · 环节一线 13 · 全球二线 12 · 环节二线 10',
    unlistedRule: '未入榜按【企业地位清单】：龙头 14 · 骨干 9 · 长尾 5',
    source: '联网【权威榜单】+ 表内企业地位',
  },
  {
    key: 'tech',
    name: '技术壁垒',
    weight: 18,
    tone: '#0b9b90',
    basis: '专利 / 研发 / 核心技术自研',
    listedRule: '按【技术榜单】名次及核心技术自研程度分档给分',
    unlistedRule: '未入榜按【环节技术档】（核心 9 · 关键配套 7 · 辅助 5 · 边缘 3）+ 地位加成',
    source: '联网【技术榜单】+ 环节映射',
  },
  {
    key: 'share',
    name: '市场份额',
    weight: 15,
    tone: '#ed861d',
    basis: '市占率 / 出货份额',
    listedRule:
      '按【市占率区间】由高到低给分：≥30% 15 · 15-30% 13 · 8-15% 11 · 3-8% 9 · 1-3% 7 · <1% 5',
    unlistedRule: '未入榜按【企业地位】：龙头 9 · 骨干 7 · 长尾 3',
    source: '联网市占率数据',
  },
  {
    key: 'scale',
    name: '规模盈利',
    weight: 14,
    tone: '#168d69',
    basis: '营收 / 注册资本 / 上市',
    listedRule: '入榜企业按榜单名次给分：前三 14 · 前七 13 · 其余 12',
    unlistedRule:
      '未入榜按【注册资本档位】：≥10 亿 12 · ≥1 亿 10 · ≥5,000 万 8 · ≥1,000 万 6 · <1,000 万 4，再按上市（+1）、成立年限（+1）加成',
    source: '表内注册资本 / 成立日期 / 上市',
  },
  {
    key: 'customer',
    name: '客户结构',
    weight: 13,
    tone: '#775bd6',
    basis: '绑定头部客户 / 中标活跃',
    listedRule: '绑定【头部客户名单】或入榜企业给高分：绑定 13 · 入榜 11',
    unlistedRule:
      '未入榜按上市 9 / 非上市 4，再按地位加成（龙头 +1.5 · 骨干 +0.5）；中标次数接入后改为 9 / 8 / 6 / 4',
    source: '联网客户绑定 + 招投标中标',
  },
  {
    key: 'linkValue',
    name: '环节价值',
    weight: 12,
    tone: '#2f7fd0',
    basis: '企业在产业链环节中的价值',
    listedRule: '按环节价值四档：核心 12 · 关键配套 9 · 辅助 6 · 边缘 4',
    unlistedRule: '同上；无榜单时直接按表内环节映射给分',
    source: '表内环节映射 +【环节价值分层】',
  },
  {
    key: 'purity',
    name: '主业纯度',
    weight: 10,
    tone: '#c2575b',
    basis: '【目标业务】专注度',
    listedRule: '入榜且以【目标业务】为主业者给满分 10',
    unlistedRule: '未入榜按经营环节数 1 / 2 / 3 / 4 / ≥5 递减：9 / 8 / 7 / 6 / 4',
    source: '表内环节数 + 联网定位',
  },
];

// ② 一票否决（第 0 层）：通用三类，命中即尾部（禁入），不参与打分。
export const VETO_RULES = [
  {
    key: 'status',
    label: '主体状态异常',
    rule: '主体状态包含【注销 / 吊销 / 停业 / 清算】等异常标记',
    action: '命中即判「尾部（禁入）」，不参与打分',
    source: '表内主体状态 / 企业画像文本',
    available: true,
  },
  {
    key: 'qualification',
    label: '主体资格不符',
    rule: '命中【准入口径编码】（如 P5 不入池 · 主体资格不符）',
    action: '命中即判「尾部（禁入）」，不参与打分',
    source: '表内准入路径',
    available: false,
  },
  {
    key: 'scope',
    label: '统计口径不符',
    rule: '命中【转口径标记】（如 P6 转口径），主体应归入其他统计口径',
    action: '转其他口径，不参与本口径打分',
    source: '表内准入路径',
    available: false,
  },
];

// ⑤ 数据来源配置：联网核实 + 表内数据。
export const DATA_SOURCES = [
  { type: '联网核实', name: '【权威榜单】', usage: '行业地位、市场份额等外部判定' },
  { type: '联网核实', name: '【技术榜单】', usage: '技术壁垒名次与自研程度判定' },
  { type: '联网核实', name: '行业白皮书 / 研究报告', usage: '行业口径、规模与趋势佐证' },
  { type: '联网核实', name: '上市公司公开财报', usage: '规模盈利、客户绑定核验' },
  { type: '联网核实', name: '招投标公告', usage: '中标次数、客户结构判定' },
  { type: '表内数据', name: '【企业清单】', usage: '主体资格、一票否决、企业地位' },
  { type: '表内数据', name: '基本情况表', usage: '注册资本 / 成立日期 / 上市 → 规模盈利' },
  { type: '表内数据', name: '业务明细', usage: '经营环节数 / 中标次数 → 主业纯度、客户结构' },
];

const VALUE_TIER_SCORE = { 核心: 12, 关键配套: 9, 辅助: 6, 边缘: 4 };
const TECH_TIER_SCORE = { 核心: 9, 关键配套: 7, 辅助: 5, 边缘: 3 };
const VALUE_TIER_ORDER = ['核心', '关键配套', '辅助', '边缘'];

const TIER_LABEL = { leader: '龙头', core: '骨干', tail: '长尾' };
const TIER_POSITION_SCORE = { leader: 14, core: 9, tail: 5 };
const TIER_SHARE_SCORE = { leader: 9, core: 7, tail: 3 };
const TIER_TECH_BONUS = { leader: 1.5, core: 0.5, tail: 0 };
const TIER_CUSTOMER_BONUS = { leader: 1.5, core: 0.5, tail: 0 };

const DEFAULT_PARAMS = {
  权威榜单: '【待接入】行业公认的综合排名 / 出货榜',
  技术榜单: '【待接入】行业专业技术榜单',
  企业地位清单: '表内「分层」列：龙头 / 骨干 / 长尾',
  环节枚举: '按产业链骨架表的一级 / 二级环节',
  环节价值分层: '按一级环节归入核心 / 关键配套 / 辅助 / 边缘',
  环节技术档: '核心 9 · 关键配套 7 · 辅助 5 · 边缘 3',
  头部客户名单: '【待接入】行业头部客户名单',
  目标业务: '本行业主业',
  准入口径编码: 'P5（不入池 · 主体资格）、P6（转口径）',
  市占率区间: '≥30% / 15-30% / 8-15% / 3-8% / 1-3% / <1%',
  注册资本档位: '≥10 亿 / ≥1 亿 / ≥5,000 万 / ≥1,000 万 / <1,000 万',
  分层阈值:
    '分层取表内「分层」列（龙头 / 骨干 / 长尾 → 头部 / 腰部 / 尾部）；未标注企业按表内最低分校准的阈值兜底',
};

const GENERIC_WEIGHTS = {
  position: 18,
  tech: 18,
  share: 15,
  scale: 14,
  customer: 13,
  linkValue: 12,
  purity: 10,
};

const GENERIC_PROFILE = {
  key: 'generic',
  label: '通用行业',
  chainTiers: {},
  sectorTiers: {},
  weights: GENERIC_WEIGHTS,
  weightNote: '通用口径：七维均衡，未做行业倾斜。',
  params: DEFAULT_PARAMS,
};

export const INDUSTRY_PROFILES = {
  compute: {
    key: 'compute',
    label: '算力产业',
    chainTiers: {
      算力芯片与核心硬件: '核心',
      算力设备与网络: '关键配套',
      算力基础设施: '辅助',
      算力服务与运营: '边缘',
    },
    headCustomers: [
      '中国移动',
      '中国电信',
      '中国联通',
      '华为',
      '中兴',
      '浪潮',
      '新华三',
      '锐捷',
      '联想',
      '工业富联',
      '富士康',
      '阿里',
      '腾讯',
      '字节',
      '百度',
      '中科曙光',
      '寒武纪',
      '海光',
    ],
    sectorTiers: {
      光纤光缆: '辅助',
      机房建设与系统集成: '辅助',
      IDC与智算中心: '边缘',
      算力租赁与运营: '边缘',
      云计算与算力调度: '边缘',
      运营商算力网络: '边缘',
    },
    // 算力：客户集中度高（运营商 / 互联网大厂集采），客户结构与环节价值给更高权重。
    weights: {
      position: 14,
      tech: 18,
      share: 14,
      scale: 12,
      customer: 20,
      linkValue: 14,
      purity: 8,
    },
    weightNote:
      '算力偏「客户 + 环节」：客户结构 20（运营商 / 互联网大厂集采）、技术壁垒 18，规模盈利与主业纯度权重下调。',
    params: {
      ...DEFAULT_PARAMS,
      权威榜单:
        'IDC 中国加速计算服务器市场跟踪、TrendForce 全球 AI 服务器 / HBM 出货榜、Omdia 光模块出货榜（首版未接入）',
      技术榜单: 'MLPerf 训练 / 推理榜单、中国算力大会「算力中国」榜（首版未接入）',
      环节枚举:
        '一级：算力芯片与核心硬件 / 算力设备与网络 / 算力基础设施 / 算力服务与运营；二级：AI 芯片与加速卡、先进封装与测试、AI 服务器整机、交换机与网络设备、液冷温控、IDC 与智算中心等',
      环节价值分层:
        '核心：算力芯片与核心硬件；关键配套：算力设备与网络；辅助：算力基础设施（含光纤光缆、机房建设）；边缘：算力服务与运营（IDC、算力租赁、云调度、运营商网络）',
      头部客户名单: '运营商集采、互联网大厂、国资智算中心（首版未接入明细）',
      目标业务: '算力主业（芯片 / 整机 / 网络 / 智算运营）',
      维度权重:
        '行业地位 14 · 技术壁垒 18 · 市场份额 14 · 规模盈利 12 · 客户结构 20 · 环节价值 14 · 主业纯度 8',
    },
  },
  storage: {
    key: 'storage',
    label: '储能产业',
    chainTiers: {
      电池与核心部件: '核心',
      核心电子器件: '关键配套',
      资源与材料: '关键配套',
      系统集成与工程建设: '辅助',
      核心装备: '辅助',
      检测认证与标准: '辅助',
      应用与运营: '边缘',
    },
    headCustomers: [
      '宁德时代',
      '比亚迪',
      '阳光电源',
      '国家电网',
      '南方电网',
      '中创新航',
      '亿纬锂能',
      '海博思创',
      '特斯拉',
    ],
    sectorTiers: {
      集采链主: '核心',
      智能制造装备: '辅助',
      回收与循环利用: '边缘',
      电源侧应用: '边缘',
      电网侧应用: '边缘',
      用户侧应用: '边缘',
      运营服务与电力市场: '边缘',
      新场景与跨业态: '边缘',
    },
    // 储能：重资产、拼产能与出货规模，规模盈利与市场份额权重最高。
    weights: {
      position: 16,
      tech: 16,
      share: 18,
      scale: 20,
      customer: 12,
      linkValue: 12,
      purity: 6,
    },
    weightNote:
      '储能偏「规模 + 份额」：规模盈利 20、市场份额 18，技术壁垒与行业地位 16，主业纯度权重下调。',
    params: {
      ...DEFAULT_PARAMS,
      权威榜单: 'SNE Research 储能电池出货榜、CNESA《储能产业研究白皮书》、GGII 榜单',
      技术榜单: 'GGII / 中关村储能产业技术联盟 PCS 与 BMS 榜',
      环节枚举:
        '电芯、PCS、集成、BMS、主材、温控、消防、EMS、PACK、矿产、辅材、检测、装备、EPC、应用、回收',
      环节价值分层:
        '核心：电池与核心部件；关键配套：核心电子器件、资源与材料；辅助：系统集成与工程建设、核心装备、检测认证；边缘：应用与运营',
      头部客户名单: '宁德时代、比亚迪、阳光电源、国网',
      目标业务: '储能主业',
      维度权重:
        '行业地位 16 · 技术壁垒 16 · 市场份额 18 · 规模盈利 20 · 客户结构 12 · 环节价值 12 · 主业纯度 6',
    },
  },
  'integrated-circuit': {
    key: 'integrated-circuit',
    label: '集成电路',
    chainTiers: {
      集成电路设计: '核心',
      集成电路制造: '核心',
      集成电路封测: '关键配套',
      集成电路材料: '关键配套',
      集成电路装备: '关键配套',
      集成电路配套: '边缘',
    },
    headCustomers: [
      '华为海思',
      '中芯国际',
      '长电科技',
      '通富微电',
      '华虹',
      '长江存储',
      '长鑫存储',
      '韦尔股份',
      '兆易创新',
      '北方华创',
      '中微公司',
    ],
    sectorTiers: {
      传统PCB: '辅助',
      '元器件/芯片分销': '边缘',
      配套服务: '辅助',
      军工与通信系统: '边缘',
      汽车电子系统: '边缘',
      算力与服务器系统: '边缘',
      IP授权: '辅助',
    },
    // 集成电路：技术密集型，技术壁垒与环节价值权重最高。
    weights: {
      position: 15,
      tech: 26,
      share: 16,
      scale: 10,
      customer: 10,
      linkValue: 15,
      purity: 8,
    },
    weightNote:
      '集成电路偏「技术 + 环节」：技术壁垒 26、环节价值 15，规模盈利、客户结构各 10（尚未接入市占率与客户绑定明细）。',
    params: {
      ...DEFAULT_PARAMS,
      权威榜单: 'TrendForce 全球晶圆代工 / 封测营收榜、中国半导体行业协会榜单（首版未接入）',
      技术榜单: 'ISSCC 论文榜、中国集成电路创新榜（首版未接入）',
      环节枚举:
        '一级：集成电路设计 / 制造 / 封测 / 材料 / 装备 / 配套；二级按骨架表 26 个二级环节名称展开（同名二级在不同一级环节下分别归属）',
      环节价值分层:
        '核心：集成电路设计、集成电路制造；关键配套：封测、材料、装备；边缘：配套（分销、系统集成）',
      头部客户名单: '华为海思、中芯国际、长电科技、通富微电（首版未接入明细）',
      目标业务: '集成电路主业（设计 / 制造 / 封测）',
      维度权重:
        '行业地位 15 · 技术壁垒 26 · 市场份额 16 · 规模盈利 10 · 客户结构 10 · 环节价值 15 · 主业纯度 8',
    },
  },
};

const PROFILE_ALIASES = {
  算力产业: 'compute',
  算力: 'compute',
  compute: 'compute',
  储能产业: 'storage',
  储能: 'storage',
  storage: 'storage',
  集成电路: 'integrated-circuit',
  'integrated-circuit': 'integrated-circuit',
  ic: 'integrated-circuit',
};

export function profileFor(industry) {
  const key = PROFILE_ALIASES[String(industry || '').trim()];
  return INDUSTRY_PROFILES[key] || GENERIC_PROFILE;
}

/** 本行业的七维权重（缺省回落到通用口径）。 */
export function weightsFor(profile) {
  const weights = profile?.weights || GENERIC_WEIGHTS;
  const normalized = {};
  TIERING_DIMENSIONS.forEach((dim) => {
    normalized[dim.key] = weights[dim.key] ?? dim.weight;
  });
  return normalized;
}

/** 维度定义 + 本行业权重，供页面、规则弹窗、详情抽屉统一渲染。 */
export function dimensionsFor(profile) {
  const weights = weightsFor(profile);
  return TIERING_DIMENSIONS.map((dim) => ({
    ...dim,
    baseWeight: dim.weight,
    weight: weights[dim.key],
  }));
}

/** 三个已接入产业的权重对照，规则弹窗直接展示「不同行业权重不同」。 */
export function weightComparisonTable() {
  return Object.values(INDUSTRY_PROFILES).map((profile) => ({
    key: profile.key,
    label: profile.label,
    note: profile.weightNote,
    weights: weightsFor(profile),
  }));
}

/** 表内「分层」列 → 模型档位；未标注返回 null（走分数阈值的兜底路径）。 */
export function tierFromLabel(tier) {
  if (tier === 'leader') return 'head';
  if (tier === 'core') return 'waist';
  if (tier === 'tail') return 'tail';
  return null;
}

const round1 = (value) => Math.round(value * 10) / 10;

/* ---------------- 主动授信（参考值，不构成授信审批结论） ----------------
   口径：按参考分层给基准额度，再按七维得分在 ±20% 内调节。
     基准：头部 5,000 万 / 腰部 2,000 万 / 尾部 500 万；
     系数：60 分 → 0.8、80 分 → 1.0、100 分 → 1.2，超出区间钳制；
           表内分数为「—」时按 1.0（基准额度）；
     封顶 1 亿，向下取整到 10 万；命中一票否决返回 0（禁入，不建议新增授信）。 */
export const SUGGESTED_LIMIT_BASE = { head: 5e7, waist: 2e7, tail: 5e6 };
export const SUGGESTED_LIMIT_CAP = 1e8;
const SUGGESTED_LIMIT_STEP = 1e5;

export function suggestedLimitFor({ tier, score, vetoFlag }) {
  const baseTier = ['head', 'waist', 'tail'].includes(tier) ? tier : 'tail';
  const base = SUGGESTED_LIMIT_BASE[baseTier];
  if (vetoFlag) return { amount: 0, base, coef: 0, capped: false, veto: true };
  const coef = score == null ? 1 : Math.min(1.2, Math.max(0.8, 0.8 + ((score - 60) / 40) * 0.4));
  const raw = base * coef;
  return {
    amount: Math.min(
      SUGGESTED_LIMIT_CAP,
      Math.floor(raw / SUGGESTED_LIMIT_STEP) * SUGGESTED_LIMIT_STEP,
    ),
    base,
    coef: Math.round(coef * 100) / 100,
    capped: raw > SUGGESTED_LIMIT_CAP,
    veto: false,
  };
}

/** 额度展示：≥1 亿按亿、其余按万；禁入额度为 0。 */
export function formatSuggestedLimit(limit) {
  const amount = limit?.amount || 0;
  if (amount >= 1e8) return `${round1(amount / 1e8)} 亿元`;
  return `${Math.round(amount / 1e4).toLocaleString('zh-CN')} 万元`;
}

function valueTierFor(company, profile) {
  const sector = company.sector || (Array.isArray(company.level2) ? company.level2[0] : '');
  if (sector && profile.sectorTiers[sector]) return profile.sectorTiers[sector];
  const chain = company.chain || (Array.isArray(company.level1) ? company.level1[0] : '');
  if (chain && profile.chainTiers[chain]) return profile.chainTiers[chain];
  return '辅助';
}

function isListed(company) {
  if (company.companyType === 'listed' || company.listed === true) return true;
  if (company.stockCode) return true;
  return (company.tags || []).some((tag) => String(tag).includes('上市'));
}

/** 从企业画像文本里取注册资本（元）。上传表没有独立列，画像里有「注册资本约 47.84 亿元」。 */
export function parseRegisteredCapital(profile) {
  const match = /注册资本约?\s*([\d.]+)\s*(亿元|万元|元)/.exec(String(profile || ''));
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  if (match[2] === '亿元') return value * 1e8;
  if (match[2] === '万元') return value * 1e4;
  return value;
}

export function parseFoundedYear(profile) {
  const match = /成立于\s*(\d{4})\s*年/.exec(String(profile || ''));
  return match ? Number(match[1]) : null;
}

const CAPITAL_BANDS = [
  { min: 1e9, score: 12, label: '≥10 亿' },
  { min: 1e8, score: 10, label: '≥1 亿' },
  { min: 5e7, score: 8, label: '≥5,000 万' },
  { min: 1e7, score: 6, label: '≥1,000 万' },
  { min: 0, score: 4, label: '<1,000 万' },
];

function capitalBand(capital) {
  return (
    CAPITAL_BANDS.find((band) => capital >= band.min) || CAPITAL_BANDS[CAPITAL_BANDS.length - 1]
  );
}

function formatCapital(capital) {
  if (capital == null) return '—';
  if (capital >= 1e8) return `${round1(capital / 1e8)} 亿元`;
  return `${Math.round(capital / 1e4).toLocaleString('zh-CN')} 万元`;
}

/** 一票否决：主体状态异常（注销 / 吊销 / 停业 / 清算）。 */
export function detectVeto(company) {
  const text = `${company.name || ''} ${company.companyProfile || ''}`;
  const match = /(?:^|[^未])(吊销|注销|停业|歇业|清算)/.exec(text);
  if (!match) return null;
  const index = match.index;
  // 证据取完整句子，避免从半个词开始截断；句子过长时再收窄到关键词附近。
  const start = Math.max(
    text.lastIndexOf('。', index - 1) + 1,
    text.lastIndexOf('；', index - 1) + 1,
    0,
  );
  const sentenceEnd = text.indexOf('。', index);
  const end = sentenceEnd === -1 ? Math.min(text.length, index + 40) : sentenceEnd + 1;
  let evidence = text.slice(start, end).trim().replace(/\s+/g, ' ');
  if (evidence.length > 90) {
    evidence = `…${text.slice(Math.max(start, index - 26), Math.min(text.length, index + 38)).trim()}`;
  }
  return {
    key: 'status',
    label: '主体状态异常',
    keyword: match[1],
    evidence,
  };
}

function sectorCountOf(company) {
  const list = Array.isArray(company.level2) ? company.level2.filter(Boolean) : [];
  if (list.length) return new Set(list).size;
  return company.sector ? 1 : 0;
}

/** 企业名称 / 证券简称命中【头部客户名单】时返回命中的关键词。 */
export function matchHeadCustomer(company, profile) {
  const list = profile?.headCustomers || [];
  if (!list.length) return '';
  const text = `${company.name || ''} ${company.stockShort || ''}`;
  return list.find((keyword) => text.includes(keyword)) || '';
}

/**
 * 单个企业打分。返回每个维度的得分与判定依据，便于详情抽屉逐条解释。
 *
 * - 原始分档位沿用通用口径（满分 18/18/15/14/13/12/10），再按本行业权重折算，
 *   因此换行业后各维度的绝对分值会变，但总分仍恒为 100 分制。
 * - 分层以表内「分层」列为准（龙头 → 头部 / 骨干 → 腰部 / 长尾 → 尾部），
 *   与上传 Excel 逐户一致；只有未标注分层的企业才按阈值兜底。
 */
export function evaluateCompany(company, profile = GENERIC_PROFILE, options = {}) {
  const thresholds = options.thresholds || TIER_THRESHOLDS;
  const dimsMeta = dimensionsFor(profile);

  const tierKey = ['leader', 'core', 'tail'].includes(company.tier) ? company.tier : null;
  const tierLabel = tierKey ? TIER_LABEL[tierKey] : '未分级';
  const valueTier = valueTierFor(company, profile);
  const listed = isListed(company);
  const capital = parseRegisteredCapital(company.companyProfile);
  const foundedYear = parseFoundedYear(company.companyProfile);
  const age = foundedYear ? 2026 - foundedYear : null;
  const sectorCount = sectorCountOf(company);
  const veto = detectVeto(company);

  // 表内分数优先：企业信息表带「行业地位 / 市场份额 / … / 总分」列时（解析层写入
  // tierScores + scoreSource），分数一律取表内值，不再用规则重算、也不按行业权重折算。
  // 表内分数是通用口径原始分，七维满分合计正好 100（18/18/15/14/13/12/10）。
  // 只有没有分数列的历史数据才回落到下面的规则测算。
  const tableScores =
    company.scoreSource === '管理员上传 Excel' &&
    company.tierScores &&
    typeof company.tierScores === 'object'
      ? company.tierScores
      : null;
  const hasAnyTableScore =
    tableScores && Object.values(tableScores).some((value) => Number.isFinite(value));

  const dims = [];
  // raw 是通用口径下的原始分，baseMax 是它的满分档；两者相除得到占比，
  // 再乘本行业权重，得到该维度的实际得分。
  const push = (key, raw, baseMax, reason) => {
    const meta = dimsMeta.find((dim) => dim.key === key);
    if (tableScores) {
      const value = tableScores[key];
      const numeric = Number.isFinite(value);
      dims.push({
        key,
        name: meta.name,
        // 表内分数用通用基准满分，与 Excel「总分 = 七维之和」口径一致。
        weight: meta.baseWeight,
        baseWeight: meta.baseWeight,
        tone: meta.tone,
        score: numeric ? value : null,
        max: meta.baseWeight,
        raw: numeric ? value : null,
        baseMax: meta.baseWeight,
        reason: numeric
          ? `取自上传企业信息表「${meta.name}」列：${value} 分（满分 ${meta.baseWeight}），以表格为准，未重新测算`
          : `上传表格中「${meta.name}」为「—」，该维度无分数`,
        scoreSource: 'table',
      });
      return;
    }
    const ratio = baseMax > 0 ? Math.min(1, Math.max(0, raw / baseMax)) : 0;
    const score = round1(ratio * meta.weight);
    dims.push({
      key,
      name: meta.name,
      weight: meta.weight,
      baseWeight: meta.baseWeight,
      tone: meta.tone,
      score,
      max: meta.weight,
      raw: round1(raw),
      baseMax,
      reason: `${reason}；按本行业权重 ${meta.weight} 折算 ${score} 分`,
    });
  };

  // ① 行业地位：外部榜单未接入，走未入榜（企业地位清单）。
  const positionScore = tierKey ? TIER_POSITION_SCORE[tierKey] : 3;
  push(
    'position',
    positionScore,
    18,
    tierKey
      ? `未进入外部权威榜单，按表内企业地位「${tierLabel}」取未入榜档 ${positionScore}/18`
      : '表内没有分层标记，按最低档 3/18 计，需补齐企业地位清单',
  );

  // ② 技术壁垒：环节技术档 + 地位加成。
  const techBase = TECH_TIER_SCORE[valueTier];
  const techBonus = tierKey ? TIER_TECH_BONUS[tierKey] : 0;
  const techRaw = Math.min(18, techBase + techBonus);
  push(
    'tech',
    techRaw,
    18,
    `环节「${company.sector || company.chain || '未归类'}」属${valueTier}档，技术档 ${techBase} 分${
      techBonus ? ` + 地位加成 ${techBonus}` : ''
    }`,
  );

  // ③ 市场份额：无市占率数据，按企业地位。
  const shareScore = tierKey ? TIER_SHARE_SCORE[tierKey] : 3;
  push(
    'share',
    shareScore,
    15,
    tierKey
      ? `市占率 / 出货份额未接入，按企业地位「${tierLabel}」取未入榜档 ${shareScore}/15`
      : '无市占率数据且缺企业地位，按最低档 3/15 计',
  );

  // ④ 规模盈利：注册资本档位 + 上市 + 成立年限。
  let scaleScore;
  let scaleReason;
  if (capital == null) {
    scaleScore = 5;
    scaleReason = '企业画像里没有注册资本，按中性档 5/14 计，需补基本情况表';
  } else {
    const band = capitalBand(capital);
    const listedBonus = listed ? 1 : 0;
    const ageBonus = age != null && age >= 10 ? 1 : 0;
    scaleScore = Math.min(14, band.score + listedBonus + ageBonus);
    scaleReason = `注册资本 ${formatCapital(capital)}（${band.label}）${band.score} 分${
      listedBonus ? ' + 上市 1' : ''
    }${ageBonus ? ` + 成立 ${age} 年 1` : ''}`;
  }
  push('scale', scaleScore, 14, scaleReason);

  // ⑤ 客户结构：绑定头部客户名单 13 分；否则按上市状态 + 地位加成（中标次数未接入）。
  const headCustomer = matchHeadCustomer(company, profile);
  const customerBonus = tierKey ? TIER_CUSTOMER_BONUS[tierKey] : 0;
  const customerBase = headCustomer ? 13 : listed ? 9 : 4;
  const customerScore = Math.min(13, customerBase + (headCustomer ? 0 : customerBonus));
  push(
    'customer',
    customerScore,
    13,
    headCustomer
      ? `命中【头部客户名单】「${headCustomer}」，计 13/13`
      : `${listed ? '上市企业' : '非上市企业'}按 ${customerBase} 分${
          customerBonus ? ` + 地位加成 ${customerBonus}` : ''
        }；未命中头部客户名单、中标次数未接入`,
  );

  // ⑥ 环节价值：表内环节映射。
  const linkScore = VALUE_TIER_SCORE[valueTier];
  push(
    'linkValue',
    linkScore,
    12,
    `「${company.chain || '未归类'} · ${company.sector || '未归类'}」归入${valueTier}环节，计 ${linkScore}/12`,
  );

  // ⑦ 主业纯度：经营环节数递减。
  const purityScore =
    sectorCount <= 1
      ? 9
      : sectorCount === 2
        ? 8
        : sectorCount === 3
          ? 7
          : sectorCount === 4
            ? 6
            : 4;
  push(
    'purity',
    purityScore,
    10,
    sectorCount
      ? `经营 ${sectorCount} 个二级环节，按 1/2/3/4/≥5 递减计 ${purityScore}/10`
      : '没有环节归属，按最低档 4/10 计',
  );

  // 表内总分直接用；总分列缺失但七维有分时按七维求和；表里全是「—」则留空显示「—」。
  // 注意不能用模型的重算结果补位，否则又回到「以模型为准」。
  const total = tableScores
    ? hasAnyTableScore
      ? round1(
          Number.isFinite(tableScores.total)
            ? tableScores.total
            : dims.reduce((sum, dim) => sum + (dim.score || 0), 0),
        )
      : null
    : round1(dims.reduce((sum, dim) => sum + dim.score, 0));
  const labelTier = tierFromLabel(tierKey);
  // 档位（头部 / 腰部 / 尾部）：表内分层优先，缺标注才按分数线兜底。
  // 一票否决不再单独占一档，而是叠加的「禁入」标记 —— 它本来就是尾部的一种，
  // 这样头部 + 腰部 + 尾部恒等于表内 龙头 + 骨干 + 长尾，逐户也一一对应。
  const tier =
    labelTier ||
    (total != null && total >= thresholds.head
      ? 'head'
      : total != null && total >= thresholds.waist
        ? 'waist'
        : 'tail');
  const badgeTier = veto ? 'veto' : tier;

  const signals = [tierKey, capital, foundedYear, listed, company.sector];
  const known = signals.filter((value) => value != null && value !== '' && value !== false).length;
  // 表格口径：禁入企业照常展示表内分数；只有走模型兜底时才按原规则不参与打分。
  const finalScore = veto && !tableScores ? null : total;

  return {
    // 表格口径：禁入企业照常展示表内分数、保留禁入徽标，不再由模型置空；
    // 只有走模型兜底时才按原规则让禁入企业不参与打分。
    score: finalScore,
    // 得分来源：table = 直接取上传表格；model = 无分数列时按规则测算。
    scoreSource: tableScores ? 'table' : 'model',
    tier,
    tierLabel: TIER_META[tier].label,
    // 徽标档位：命中一票否决显示「尾部（禁入）」，但计数仍归入尾部。
    badgeTier,
    // 主动授信：按档位基准 + 七维得分调节，禁入为 0；参考值，不构成授信结论。
    suggestedLimit: suggestedLimitFor({ tier, score: finalScore, vetoFlag: Boolean(veto) }),
    // label：档位取表内「分层」列；score：表内未标注，按校准阈值兜底。
    tierSource: labelTier ? 'label' : 'score',
    thresholds,
    veto,
    vetoFlag: Boolean(veto),
    valueTier,
    valueTierScore: linkScore,
    dims,
    completeness: Math.round((known / signals.length) * 100),
    missing: [
      tierKey ? null : '企业分层',
      capital == null ? '注册资本' : null,
      foundedYear == null ? '成立年份' : null,
      company.sector ? null : '环节归属',
    ].filter(Boolean),
    facts: { capital, foundedYear, age, listed, sectorCount, tierLabel },
  };
}

/**
 * 用表内「分层」列校准阈值：头部阈值 = 龙头企业的最低分，腰部阈值 = 骨干企业的最低分。
 * 这两档只用于「表内未标注分层」的企业兜底，已标注的企业一律以表内分层为准，
 * 因此分层数量与上传 Excel 的龙头 / 骨干 / 长尾完全一致。
 */
export function calibrateThresholds(entries) {
  const scoresOf = (tier) =>
    entries
      .filter((entry) => !entry.evaluation.veto && entry.company.tier === tier)
      .map((entry) => entry.evaluation.score)
      .filter((score) => score != null);

  const leaderScores = scoresOf('leader');
  const coreScores = scoresOf('core');
  const head = leaderScores.length ? Math.floor(Math.min(...leaderScores) * 10) / 10 : null;
  const waist = coreScores.length ? Math.floor(Math.min(...coreScores) * 10) / 10 : null;
  const usable = head != null && waist != null && head > waist;
  return {
    head: usable ? head : TIER_THRESHOLDS.head,
    waist: usable ? waist : TIER_THRESHOLDS.waist,
    calibrated: usable,
    labelCounts: { leader: leaderScores.length, core: coreScores.length },
  };
}

/** 任意企业条目集合 → 分层统计；页面按筛选结果实时汇总，不保留七维均分。 */
export function summarizeTieringEntries(entries) {
  const tierCounts = { head: 0, waist: 0, tail: 0 };
  const positionCounts = { leader: 0, core: 0, tail: 0, unknown: 0 };
  const valueTiers = { 核心: 0, 关键配套: 0, 辅助: 0, 边缘: 0 };
  const regions = new Map();
  let vetoCount = 0;
  let evaluatedCount = 0;

  (entries || []).forEach(({ company, evaluation }) => {
    tierCounts[evaluation.tier] += 1;
    if (evaluation.vetoFlag) vetoCount += 1;
    if (
      evaluation.score != null &&
      (evaluation.scoreSource === 'table' || !evaluation.vetoFlag)
    ) {
      evaluatedCount += 1;
    }
    const province = company.region?.province || '未知';
    regions.set(province, (regions.get(province) || 0) + 1);
    if (valueTiers[evaluation.valueTier] != null) valueTiers[evaluation.valueTier] += 1;
    positionCounts[['leader', 'core', 'tail'].includes(company.tier) ? company.tier : 'unknown'] +=
      1;
  });

  return {
    totalCompanies: (entries || []).length,
    evaluatedCount,
    tierCounts,
    vetoCount,
    positionCounts,
    valueTiers,
    regions: Array.from(regions, ([province, count]) => ({ province, count })).sort(
      (a, b) => b.count - a.count,
    ),
  };
}

/** 全量企业 → 概览（分层统计 + 筛选项）。 */
export function buildTieringModel(companies, industry) {
  const profile = profileFor(industry);
  const entries = (companies || []).map((company) => ({
    company,
    evaluation: evaluateCompany(company, profile),
  }));

  // 先按表内分层算出分数线，再用它给「没标分层」的企业兜底。
  const thresholds = calibrateThresholds(entries);
  entries.forEach((entry) => {
    if (entry.evaluation.tierSource !== 'score') return;
    entry.evaluation = evaluateCompany(entry.company, profile, { thresholds });
  });

  const summary = summarizeTieringEntries(entries);
  const chains = new Map();
  entries.forEach(({ company }) => {
    if (company.chain) chains.set(company.chain, (chains.get(company.chain) || 0) + 1);
  });

  return {
    profile,
    industry: profile.label,
    entries,
    ...summary,
    thresholds,
    dimensions: dimensionsFor(profile),
    chains: Array.from(chains, ([chain, count]) => ({ chain, count })),
  };
}

export const VALUE_TIER_NAMES = VALUE_TIER_ORDER;
