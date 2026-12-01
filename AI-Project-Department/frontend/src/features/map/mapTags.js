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

// 「公司资质」：企业信息表 7 个「（是/否）」列。
// 与「分层分类」一样同属一个筛选组 —— 组内多选取并集（任一资质命中即可），
// 与其他筛选组之间取交集。
const QUALIFICATION_TAG_OPTIONS = QUALIFICATION_TAGS.map((tag) => ({
  id: `tag-qual-${tag.key}`,
  label: tag.label,
  fullLabel: tag.fullLabel,
  qualificationKey: tag.key,
  group: 'qualification',
  hint: `按企业信息表「${tag.fullLabel}」列筛选（值为「是」的企业）`,
  matcher: (company) => hasQualification(company, tag.key),
}));

// 营销契机：资本市场波动（IPO / 再融资 / 并购重组）+ 参与重大项目。
const OPPORTUNITY_TAG_OPTIONS = [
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
  {
    id: 'tag-opportunity-project',
    label: '重大项目',
    hint: '按项目信息表筛选（国家级 / 省级 / 专项项目）',
    matcher: hasMajorProject,
  },
].map((tag) => ({ group: 'opportunity', ...tag }));

/**
 * 地图拓客的四个下拉筛选分组（与界面一一对应）：
 *   公司资质 / 分层分类 / 营销契机（资本事件）/ 营销进度（营销状态表，见 MapStage）。
 * 组内多选取并集，组与组之间取交集。
 */
export const MAP_FILTER_GROUPS = [
  { id: 'qualification', label: '公司资质', tags: QUALIFICATION_TAG_OPTIONS },
  {
    id: 'tier',
    label: '分层分类',
    tags: [tierTag('leader'), tierTag('core'), tierTag('tail')],
  },
  { id: 'opportunity', label: '营销契机', tags: OPPORTUNITY_TAG_OPTIONS },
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
 * 否则在「公司资质」勾一项会让「分层分类」「营销契机」也显示已选 1 项。
 */
export function selectedTagIdsInGroup(activeTag, options) {
  const current = Array.isArray(activeTag) ? activeTag : [];
  const ids = new Set((options || []).map((option) => option.id));
  return current.filter((id) => ids.has(id));
}
