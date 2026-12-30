import { CHAIN_PALETTES } from '../../chainPalette.js';
import { hasQualification, QUALIFICATION_TAGS } from '../../shared/qualifications.js';

export const LISTED_COMPANY_TAG = '上市企业';

const REFERENCE_TAG_DEFINITIONS = [
  { id: 'listed-company', label: LISTED_COMPANY_TAG, sourceTags: [LISTED_COMPANY_TAG] },
  // 新三板挂牌企业：独立于「上市企业」（A股/港股）口径，仅作筛选与展示。
  { id: 'neeq-listed', label: '新三板', sourceTags: ['新三板'] },
  { id: 'industry-leader', label: '行业领袖', sourceTags: ['龙头企业'] },
  { id: 'revenue-top-100', label: '营收百强', sourceTags: ['营收百强'] },
  { id: 'manufacturing-top-100', label: '制造业百强', sourceTags: ['制造业百强'] },
  {
    id: 'single-champion',
    label: '单项冠军',
    sourceTags: ['国家级制造业单项冠军', '单项冠军'],
  },
  { id: 'unicorn', label: '独角兽', sourceTags: ['独角兽'] },
  {
    id: 'import-export-top-500',
    label: '进出口500强',
    sourceTags: ['进出口五百强', '进出口500强'],
  },
  {
    id: 'credit-planning',
    label: '信贷规划',
    sourceTags: ['信贷规划-七大产业客群', '信贷规划'],
  },
  { id: 'gazelle', label: '瞪羚', sourceTags: ['瞪羚企业', '瞪羚'] },
  { id: 'technology-company', label: '科技型', sourceTags: ['科技型企业', '科技型'] },
];

export const MAP_TAG_DEFINITIONS = REFERENCE_TAG_DEFINITIONS;

// 行业分层（企业信息表 Excel 的「分层」列）：解析入链时归一为 leader / core / tail，
// 一家企业只会落在一档，因此同组标签互斥（见 toggleTagSelection）。
export const TIER_TAGS = {
  leader: { label: '行业龙头' },
  core: { label: '行业腰部' },
  tail: { label: '行业长尾' },
};

const TIER_ALIASES = new Map([
  ['leader', 'leader'],
  ['龙头', 'leader'],
  ['头部', 'leader'],
  ['龙头企业', 'leader'],
  ['core', 'core'],
  ['骨干', 'core'],
  ['腰部', 'core'],
  ['中部', 'core'],
  ['tail', 'tail'],
  ['长尾', 'tail'],
  ['尾部', 'tail'],
]);

// 企业分层归一：优先取 tier 代码，取不到再退回 tierLabel 中文标签。
// 「未评级 / 待定 / 不评级」等非三档口径一律返回空串，不落入任何分层标签。
export function companyTier(company) {
  if (!company) return '';
  const byCode = TIER_ALIASES.get(String(company.tier || '').trim());
  if (byCode) return byCode;
  return TIER_ALIASES.get(String(company.tierLabel || '').trim()) || '';
}

function tierTag(tier) {
  return {
    id: `tag-tier-${tier}`,
    label: TIER_TAGS[tier].label,
    group: 'tier',
    hint: `按企业信息表「分层」筛选${TIER_TAGS[tier].label}`,
    matcher: (company) => companyTier(company) === tier,
  };
}

// 参与重大项目：数据来自管理员上传的「项目信息表」（国家级 / 省级 / 专项项目），
// 解析时已按信用代码/工商全称挂到 company.projectEvents。
export function hasMajorProject(company) {
  return Array.isArray(company?.projectEvents) && company.projectEvents.length > 0;
}

// 发行债券：数据来自管理员上传的「债券信息表」（交易所 / 交易商协会受理的债券
// 发行项目），解析时已按发行人名称挂到 company.bondEvents。
export function hasBondIssue(company) {
  return Array.isArray(company?.bondEvents) && company.bondEvents.length > 0;
}

// 招投标：首屏地图点位接口只下发 biddingCount（招投标明细走按视野详情接口），
// 完整数据包里保留 biddingEvents 数组；两种口径统一在这里判断。
export function companyHasBidding(company) {
  if (!company) return false;
  if (Array.isArray(company.biddingEvents) && company.biddingEvents.length > 0) return true;
  return Number(company.biddingCount) > 0;
}

// 「营销契机」：资本市场波动表（交易所受理的 IPO / 再融资 / 并购重组）按事件类型细分，
// 常见写法（首发、定向增发、重大资产重组…）一并兼容。
const CAPITAL_TYPE_ALIASES = {
  ipo: ['ipo', '首次公开发行', '首发', '上市'],
  refinance: ['再融资', '定向增发', '增发', '配股', '可转债'],
  merger: ['并购重组', '重大资产重组', '并购', '重组'],
};

export function hasCapitalEventType(company, key) {
  const aliases = CAPITAL_TYPE_ALIASES[key] || [];
  if (!aliases.length) return false;
  return (company?.capitalEvents || []).some((event) => {
    const type = String(event?.type || '')
      .toLowerCase()
      .replace(/[\s（）()·、，,]/g, '');
    return aliases.some((alias) => type.includes(alias));
  });
}

// 「营销契机」整体口径（地图红色营销契机标记）：命中任一资本事件（IPO / 并购重组 /
// 再融资）、有招投标参与记录，或参与重大项目即为有契机。资本事件与招投标同属顶部
// 「营销契机」下拉，重大项目已独立成组（见 PROJECT_TAG_OPTIONS），但标记仍是
// 「有契机」的统一标记。
export const OPPORTUNITY_CAPITAL_KINDS = ['ipo', 'merger', 'refinance'];

export function hasMarketingOpportunity(company) {
  if (!company) return false;
  if (hasMajorProject(company)) return true;
  if (companyHasBidding(company)) return true;
  if (hasBondIssue(company)) return true;
  return OPPORTUNITY_CAPITAL_KINDS.some((key) => hasCapitalEventType(company, key));
}

// 「企业资质」：第一项是「上市企业」（企业信息表「上市」列），其后是企业信息表
// 7 个「（是 / 否）」资质列。与「分层分类」一样同属一个筛选组 —— 组内多选取并集
// （任一条件命中即可），与其他筛选组之间取交集。
const LISTED_TAG_OPTION = {
  id: 'tag-qual-listed',
  label: LISTED_COMPANY_TAG,
  group: 'qualification',
  hint: '按企业信息表「上市」列筛选（A 股 / 港股上市企业）',
  matcher: (company) => isListedCompany(company),
};

const QUALIFICATION_TAG_OPTIONS = QUALIFICATION_TAGS.map((tag) => ({
  id: `tag-qual-${tag.key}`,
  label: tag.label,
  fullLabel: tag.fullLabel,
  qualificationKey: tag.key,
  group: 'qualification',
  hint: `按企业信息表「${tag.fullLabel}」列筛选（值为「是」的企业）`,
  matcher: (company) => hasQualification(company, tag.key),
}));

// 下拉选项顺序：上市企业置顶，其余资质沿用企业信息表的列顺序。
const COMPANY_QUALIFICATION_TAGS = [LISTED_TAG_OPTION, ...QUALIFICATION_TAG_OPTIONS];

// 营销契机：招投标 + 发行债券 + 资本市场波动（IPO / 并购重组 / 再融资）三类事件。
// 招投标置顶：它是当前唯一有大规模真实数据的来源（算力 1,000+ 家），
// 资本事件只有几十家，放最后会把它埋在列表底部、不容易被发现；
// 「发行债券」紧跟招投标（同为公告 / 受理类事件，数据量介于两者之间）。
// 「重大项目」来自另一张表，已独立成组（见 PROJECT_TAG_OPTIONS），不再混在这里。
const OPPORTUNITY_TAG_OPTIONS = [
  {
    id: 'tag-opportunity-bidding',
    label: '招投标',
    hint: '按招投标信息表筛选参与招标 / 中标的企业',
    matcher: (company) => companyHasBidding(company),
  },
  {
    id: 'tag-opportunity-bond',
    label: '发行债券',
    hint: '按债券信息表筛选在交易所 / 交易商协会申报发行债券的企业',
    matcher: (company) => (company?.bondEvents || []).length > 0,
  },
  {
    id: 'tag-opportunity-ipo',
    label: 'IPO',
    hint: '按资本市场波动表筛选「IPO」企业',
    matcher: (company) => hasCapitalEventType(company, 'ipo'),
  },
  {
    id: 'tag-opportunity-merger',
    label: '并购重组',
    hint: '按资本市场波动表筛选「并购重组」企业',
    matcher: (company) => hasCapitalEventType(company, 'merger'),
  },
  {
    id: 'tag-opportunity-refinance',
    label: '再融资',
    hint: '按资本市场波动表筛选「再融资」企业',
    matcher: (company) => hasCapitalEventType(company, 'refinance'),
  },
].map((tag) => ({ group: 'opportunity', ...tag }));

// 重大项目：独立分组，与营销契机并列。数据来自「项目信息表」的「项目类型」列，
// 与资本市场波动表不是同一份上传表，所以单独一个下拉、单独置灰提示。
// 三档都按类型原文匹配（国家级 / 省级 / 分行上报），不做二次归并：
// 市级、企业级这类原文不单独成档；「分行上报」是固定保留的一档，当前项目表里
// 还没有这个类型值时匹配 0 家，选项置灰（而不是消失）。
function isNationalProject(company) {
  return (company?.projectEvents || []).some((event) =>
    String(event?.type || '').includes('国家级'),
  );
}

function isProvincialProject(company) {
  return (company?.projectEvents || []).some((event) => String(event?.type || '').includes('省级'));
}

function isBranchReportedProject(company) {
  return (company?.projectEvents || []).some((event) =>
    String(event?.type || '').includes('分行上报'),
  );
}

const PROJECT_TAG_OPTIONS = [
  {
    id: 'tag-project-national',
    label: '国家级',
    hint: '按项目信息表「项目类型」筛选国家级项目',
    matcher: isNationalProject,
  },
  {
    id: 'tag-project-provincial',
    label: '省级',
    hint: '按项目信息表「项目类型」筛选省级项目',
    matcher: isProvincialProject,
  },
  {
    id: 'tag-project-branch',
    label: '分行上报',
    hint: '按项目信息表「项目类型」筛选分行上报项目',
    matcher: isBranchReportedProject,
  },
].map((tag) => ({ group: 'project', ...tag }));

/**
 * 地图拓客的五个下拉筛选分组（与界面一一对应）：
 *   企业资质 / 分层分类 / 重大项目 / 营销契机（资本事件 + 招投标）/ 营销进度（营销状态表，见 MapStage）。
 * 组内多选取并集，组与组之间取交集。
 */
export const MAP_FILTER_GROUPS = [
  {
    id: 'qualification',
    label: '企业资质',
    tags: COMPANY_QUALIFICATION_TAGS,
    // 资质字段来自企业信息表；万一当前数据里没有（后端数据没取到、或该产业没上传过
    // 企业信息表），这个下拉也保留显示，选项置灰并给出提示，不能让入口凭空消失。
    keepWhenEmpty: true,
    emptyHint: '当前数据没有企业资质字段，请先在后台导入「企业信息表」',
  },
  {
    id: 'tier',
    label: '分层分类',
    tags: [tierTag('leader'), tierTag('core'), tierTag('tail')],
  },
  {
    id: 'project',
    label: '重大项目',
    tags: PROJECT_TAG_OPTIONS,
    // 项目来自项目信息表；没上传该表的产业也保留这个入口（置灰 + 提示），
    // 各产业的筛选项数量保持一致。三档固定全列：某档当前 0 家时置灰，不隐藏，
    // 这样各产业的下拉结构一致，也便于看出「表里还没有这个类型的项目」。
    keepWhenEmpty: true,
    emptyHint: '当前产业还没有上传「项目信息表」，上传后可按重大项目筛选',
  },
  {
    id: 'opportunity',
    label: '营销契机',
    tags: OPPORTUNITY_TAG_OPTIONS,
    // 契机来自资本市场波动表、招投标信息表与债券信息表；没上传的产业（如集成电路）
    // 也保留这个入口，选项置灰 + 提示，各产业的筛选下拉保持一致。
    keepWhenEmpty: true,
    emptyHint: '当前产业还没有上传「招投标信息表 / 债券信息表 / 资本市场波动表」',
  },
];

export const MAP_FILTER_TAGS = MAP_FILTER_GROUPS.flatMap((group) => group.tags);

export const OPPORTUNITY_TAGS = OPPORTUNITY_TAG_OPTIONS;

const SECONDARY_CHAIN_TAGS = new Set(
  Object.values(CHAIN_PALETTES).flatMap((palette) =>
    palette.flatMap((group) => [group.label, group.legendLabel, ...group.aliases]),
  ),
);
const REMOVED_SYSTEM_TAGS = new Set([...SECONDARY_CHAIN_TAGS, '重点企业', '普通企业']);

export const MAP_TAG_BY_ID = new Map(
  [...MAP_TAG_DEFINITIONS, ...MAP_FILTER_TAGS].map((tag) => [tag.id, tag]),
);

export function tagValueFor(definition) {
  return definition?.sourceTags?.[0] || definition?.label || '';
}

export function stripSystemTags(tags) {
  return Array.from(
    new Set((Array.isArray(tags) ? tags : []).filter((tag) => !REMOVED_SYSTEM_TAGS.has(tag))),
  );
}

// 是否上市公司：以上传的企业信息表「上市」列解析结果为准（解析时写入 tags=['上市企业']
// 与 companyType='listed'）。静态数据里可能只有 companyType / listed 字段，一并兼容。
export function isListedCompany(company) {
  if (!company) return false;
  if (Array.isArray(company.tags) && company.tags.includes(LISTED_COMPANY_TAG)) return true;
  if (company.companyType) return String(company.companyType).trim().toLowerCase() === 'listed';
  return company.listed === true;
}

export function tagLabelFor(value) {
  const definition = MAP_TAG_DEFINITIONS.find(
    (tag) => tag.label === value || tag.sourceTags?.includes(value),
  );
  return definition?.label || value;
}

function definitionMatches(company, definition) {
  if (!definition) return false;
  if ((definition.sourceTags || []).some((tag) => company.tags?.includes(tag))) return true;
  if (definition.matcher) return definition.matcher(company);
  return company.tags?.includes(definition.label);
}

// 同组标签之间是「或」（如分层三档，一家企业只可能落一档），不同组之间是「与」
// ——因此分层标签可以和区域、上市等筛选条件叠加，互不抵消。
export function mapTagMatches(company, tagIds) {
  const selectedTags = Array.isArray(tagIds) ? tagIds : tagIds ? [tagIds] : [];
  if (!selectedTags.length) return true;
  const groups = new Map();
  for (const tagId of selectedTags) {
    const definition = MAP_TAG_BY_ID.get(tagId);
    if (!definition) return false;
    const key = definition.group || tagId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(definition);
  }
  return Array.from(groups.values()).every((definitions) =>
    definitions.some((definition) => definitionMatches(company, definition)),
  );
}

// 下拉框勾选：点一次加入、再点一次取消。分组内的多选取并集（见 mapTagMatches），
// 因此不再「同组替换」——分层三档同时勾选表示「龙头或腰部」。
export function toggleTagSelection(tagIds, tagId) {
  const current = Array.isArray(tagIds) ? tagIds : [];
  if (current.includes(tagId)) return current.filter((item) => item !== tagId);
  return [...current, tagId];
}

/**
 * 从全局已选标签中挑出属于当前分组选项的 id。
 * activeTag 是所有分组共用的一份列表，各下拉的徽标 / 勾选状态必须按组过滤，
 * 否则在「科技资质」勾一项会让「分层分类」「营销契机」也显示已选 1 项。
 */
export function selectedTagIdsInGroup(activeTag, options) {
  const current = Array.isArray(activeTag) ? activeTag : [];
  const ids = new Set((options || []).map((option) => option.id));
  return current.filter((id) => ids.has(id));
}
