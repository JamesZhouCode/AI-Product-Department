/**
 * 数据源兜底：把上传表解析出来的企业 / 关系补成前端各页面假定的形状。
 *
 * 上传的 Excel 是外部输入，字段缺失、类型错乱（分数写成字符串、tags 写成单个
 * 字符串、经纬度存成文本）都会出现。页面里大量直接访问 company.region.province、
 * tags.includes、tierScores.position 这类嵌套字段，一处不对就整页渲染抛错、
 * 白屏且没有任何提示。这里在数据进入视图前统一整形：
 *
 * - 列表字段一律数组（tags / level1 / level2 / classifications / 各类事件）
 * - 对象字段一律对象（region / qualifications / tierScores / marketing）
 * - 经纬度必须是有限数字，否则置 null（地图按「无坐标」跳过，而不是画到 0,0）
 *
 * 不改变业务字段语义，也不丢原始值：只在类型不对时替换为安全默认值，并把
 * 修正条数返回给调用方用于提示。
 */

const asString = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
};

const asStringArray = (value) => {
  if (Array.isArray(value)) return value.map(asString).filter(Boolean);
  // 单个字符串（tags: "上市企业"）当成一元数组，避免 .includes 报错。
  const single = asString(value).trim();
  return single ? [single] : [];
};

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

const asNumber = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = asString(value).trim();
  if (!text) return null;
  const num = Number(text.replace(/[%\s]/g, ''));
  return Number.isFinite(num) ? num : null;
};

const asList = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);

const LIST_FIELDS = [
  'tags',
  'aliases',
  'level1',
  'level2',
  'level3',
  'classifications',
  'biddingEvents',
  'projectEvents',
  'capitalEvents',
  'bondEvents',
  'topShareholders',
  'products',
];

const EVENT_LIST_FIELDS = ['biddingEvents', 'projectEvents', 'capitalEvents', 'bondEvents'];

const SCORE_FIELDS = [
  'position',
  'tech',
  'share',
  'scale',
  'customer',
  'growth',
  'risk',
  'total',
];

function normalizeLocation(value) {
  const raw = asObject(value);
  const lng = asNumber(raw.lng ?? raw.longitude);
  const lat = asNumber(raw.lat ?? raw.latitude);
  if (lng === null || lat === null) return null;
  // 0,0 与越界坐标几乎都是表格里的空值/错值，当作无坐标处理。
  if (lng === 0 && lat === 0) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return { ...raw, lng, lat };
}

function normalizeCompany(raw, index, industryFallback) {
  const company = asObject(raw);
  const name = asString(company.name).trim();
  const id = asString(company.id).trim() || (name ? `cp-up-${name}` : `cp-raw-${index}`);
  const next = { ...company, id, name };

  LIST_FIELDS.forEach((field) => {
    next[field] = EVENT_LIST_FIELDS.includes(field)
      ? asList(company[field])
      : asStringArray(company[field]);
  });

  next.region = {
    province: asString(asObject(company.region).province),
    city: asString(asObject(company.region).city),
    district: asString(asObject(company.region).district),
  };
  next.location = normalizeLocation(company.location);

  const scores = asObject(company.tierScores);
  next.tierScores = SCORE_FIELDS.reduce((acc, field) => {
    if (scores[field] !== undefined) acc[field] = asNumber(scores[field]);
    return acc;
  }, {});

  next.qualifications = asObject(company.qualifications);
  next.marketing = asObject(company.marketing);
  next.tier = asString(company.tier);
  // chain / industry 是页面按一级链分组的口径，缺失时用整形后的 level1 兜底。
  next.chain = asString(company.chain) || next.level1[0] || '';
  next.industry =
    asString(company.industry) || asString(company.primaryIndustry) || industryFallback;
  next.primaryIndustry = asString(company.primaryIndustry) || next.industry;
  return next;
}

function normalizeRelation(raw) {
  const relation = asObject(raw);
  const from = asString(relation.from).trim();
  const to = asString(relation.to).trim();
  // 缺两端的边画不出来，也无法参与统计，直接丢弃（保留会造成地图上零散报错）。
  if (!from || !to) return null;
  return { ...relation, from, to };
}

/**
 * 整形整个数据源对象。返回 { data, repaired, dropped }：
 * repaired 为被修正的企业数，dropped 为被丢弃的脏关系数。
 */
export function normalizeDataSource(source, options = {}) {
  const data = asObject(source);
  const industryFallback = asString(options.industry);
  const companies = Array.isArray(data.companies) ? data.companies : [];
  const relations = Array.isArray(data.relations) ? data.relations : [];

  let repaired = 0;
  const seen = new Set();
  const normalizedCompanies = [];

  companies.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') {
      repaired += 1;
      return;
    }
    const name = asString(raw.name).trim();
    if (!name) {
      // 没有企业名的行无法在列表 / 地图上标识，丢弃并计入修正数。
      repaired += 1;
      return;
    }
    const company = normalizeCompany(raw, index, industryFallback);
    // 同一份表里重复出现的企业只留第一条：重复 id 会让 React 列表 key 冲突。
    const key = company.id || company.name;
    if (seen.has(key)) {
      repaired += 1;
      return;
    }
    seen.add(key);
    if (
      !Array.isArray(raw.tags) ||
      !Array.isArray(raw.level1) ||
      !Array.isArray(raw.level2) ||
      !raw.region ||
      typeof raw.region !== 'object'
    ) {
      repaired += 1;
    }
    normalizedCompanies.push(company);
  });

  const normalizedRelations = [];
  let dropped = 0;
  relations.forEach((raw) => {
    const relation = normalizeRelation(raw);
    if (relation) normalizedRelations.push(relation);
    else dropped += 1;
  });

  return {
    data: {
      ...data,
      companies: normalizedCompanies,
      relations: normalizedRelations,
      counts: asObject(data.counts),
    },
    repaired,
    dropped,
  };
}

/** 只做统计、不改数据：给「数据体检」之类的提示文案用。 */
export function inspectDataSource(source) {
  const data = asObject(source);
  const companies = Array.isArray(data.companies) ? data.companies : [];
  const noName = companies.filter((item) => !asString(item?.name).trim()).length;
  const noLocation = companies.filter((item) => !normalizeLocation(item?.location)).length;
  const noChain = companies.filter(
    (item) => !asStringArray(item?.level1).length && !asString(item?.chain).trim(),
  ).length;
  return { total: companies.length, noName, noLocation, noChain };
}
