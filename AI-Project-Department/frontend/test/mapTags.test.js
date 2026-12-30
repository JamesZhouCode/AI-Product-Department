// 地图拓客筛选口径单测：企业资质 / 分层分类 / 重大项目 / 营销契机（资本事件）/ 营销进度 五个下拉。
// 组内多选取并集（任一命中即可），组与组之间取交集，并可与区域、搜索叠加。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP_FILTER_GROUPS,
  MAP_FILTER_TAGS,
  MAP_TAG_BY_ID,
  companyHasBidding,
  companyTier,
  hasCapitalEventType,
  hasMarketingOpportunity,
  isListedCompany,
  mapTagMatches,
  selectedTagIdsInGroup,
  toggleTagSelection,
} from '../src/features/map/mapTags.js';
import { companyMatchesFilters } from '../src/features/map/mapFilterMatch.js';

const LEADER = { id: 'a', name: '龙头公司', tier: 'leader', tierLabel: '龙头' };
const CORE = { id: 'b', name: '腰部公司', tier: 'core', tierLabel: '骨干' };
const TAIL = { id: 'c', name: '长尾公司', tier: 'tail', tierLabel: '长尾' };
const UNRATED = { id: 'd', name: '未评级公司', tier: 'unrated', tierLabel: '未评级' };

test('companyTier：tier 代码优先，缺省回退 tierLabel', () => {
  assert.equal(companyTier(LEADER), 'leader');
  assert.equal(companyTier({ tierLabel: '腰部' }), 'core');
  assert.equal(companyTier({ tierLabel: '尾部' }), 'tail');
  assert.equal(companyTier({ tierLabel: '头部' }), 'leader');
});

test('companyTier：未评级 / 待定 / 空值不落入三档', () => {
  assert.equal(companyTier(UNRATED), '');
  assert.equal(companyTier({ tier: 'pending' }), '');
  assert.equal(companyTier({}), '');
  assert.equal(companyTier(null), '');
});

test('下拉分组：企业资质 / 分层分类 / 营销契机，选项与顺序固定', () => {
  const groups = MAP_FILTER_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    options: group.tags.map((tag) => tag.label),
  }));
  assert.deepEqual(groups, [
    {
      id: 'qualification',
      label: '企业资质',
      options: [
        // 「上市企业」固定排第一，其后是企业信息表的 7 个资质列。
        '上市企业',
        '高新技术',
        '科技型中小',
        '专精特新小巨人',
        '专精特新中小',
        '技术创新示范',
        '单项冠军',
        '创新型中小',
      ],
    },
    { id: 'tier', label: '分层分类', options: ['行业龙头', '行业腰部', '行业长尾'] },
    // 重大项目已从「营销契机」独立出来，单独一组，排在分层分类与营销契机之间。
    // 三档都按「项目类型」原文匹配；市级 / 企业级不单独成档。
    { id: 'project', label: '重大项目', options: ['国家级', '省级', '分行上报'] },
    {
      id: 'opportunity',
      label: '营销契机',
      // 招投标置顶，「发行债券」紧跟其后（同为公告 / 受理类事件），再是三类资本事件。
      options: ['招投标', '发行债券', 'IPO', '并购重组', '再融资'],
    },
  ]);
  // 筛选标签定义 = 四个分组展开，供 mapTagMatches 使用。
  assert.equal(MAP_FILTER_TAGS.length, 19);
});

test('企业资质：上市企业按「上市」列筛选，可与资质同组并集', () => {
  const listed = { id: 'l1', name: '上市股份公司', tags: ['上市企业'], companyType: 'listed' };
  const ordinary = { id: 'l2', name: '非上市有限公司', tags: [], companyType: 'ordinary' };
  assert.equal(mapTagMatches(listed, ['tag-qual-listed']), true);
  assert.equal(mapTagMatches(ordinary, ['tag-qual-listed']), false);
  // 同组内「上市企业」与科技资质取并集，不互相抵消。
  assert.equal(mapTagMatches(listed, ['tag-qual-listed', 'tag-qual-highTech']), true);
  assert.equal(
    mapTagMatches(
      { id: 'l3', name: '非上市高新', companyType: 'ordinary', qualifications: { highTech: true } },
      ['tag-qual-listed', 'tag-qual-highTech'],
    ),
    true,
  );
});

test('企业资质与营销契机：无数据时仍保留入口（置灰展示）', () => {
  // 依赖上传表的两个分组必须带 keepWhenEmpty，否则整组会被 FilterSelect 隐藏，
  // 地图页在不同产业之间就会少一个下拉、看起来像两套界面。
  for (const id of ['qualification', 'opportunity']) {
    const group = MAP_FILTER_GROUPS.find((item) => item.id === id);
    assert.equal(group.keepWhenEmpty, true, `${group.label} 应保留空态入口`);
    assert.ok(group.emptyHint, `${group.label} 应给出空态提示`);
  }
  // 分层分类来自模型计算，不是上传表字段，保持「无数据即隐藏」。
  assert.equal(MAP_FILTER_GROUPS.find((item) => item.id === 'tier').keepWhenEmpty, undefined);
});

test('分层筛选：单档精确命中，未评级企业不被任何一档命中', () => {
  assert.ok(mapTagMatches(LEADER, ['tag-tier-leader']));
  assert.ok(!mapTagMatches(CORE, ['tag-tier-leader']));
  assert.ok(mapTagMatches(CORE, ['tag-tier-core']));
  assert.ok(mapTagMatches(TAIL, ['tag-tier-tail']));
  for (const tag of ['tag-tier-leader', 'tag-tier-core', 'tag-tier-tail']) {
    assert.ok(!mapTagMatches(UNRATED, [tag]), `${tag} 不应命中未评级企业`);
  }
});

test('同组多选取并集，不同组之间取交集', () => {
  const tierTags = ['tag-tier-leader', 'tag-tier-core'];
  assert.ok(mapTagMatches(LEADER, tierTags));
  assert.ok(mapTagMatches(CORE, tierTags));
  assert.ok(!mapTagMatches(TAIL, tierTags));
  // 分层 + 营销契机：两个条件同时满足才通过。
  const company = {
    id: 'x',
    name: '腰部融资公司',
    tier: 'core',
    capitalEvents: [{ id: 'cap-1', type: '再融资' }],
  };
  assert.ok(mapTagMatches(company, [...tierTags, 'tag-opportunity-refinance']));
  assert.ok(!mapTagMatches(company, [...tierTags, 'tag-opportunity-ipo']));
});

test('下拉勾选：多选累加，再次点击取消', () => {
  let selected = toggleTagSelection([], 'tag-tier-leader');
  assert.deepEqual(selected, ['tag-tier-leader']);

  selected = toggleTagSelection(selected, 'tag-tier-core');
  assert.deepEqual(selected, ['tag-tier-leader', 'tag-tier-core'], '同组多选应并列保留');

  selected = toggleTagSelection(selected, 'tag-opportunity-ipo');
  assert.deepEqual(selected, ['tag-tier-leader', 'tag-tier-core', 'tag-opportunity-ipo']);

  selected = toggleTagSelection(selected, 'tag-tier-core');
  assert.deepEqual(selected, ['tag-tier-leader', 'tag-opportunity-ipo'], '再次点击即取消');
});

test('企业资质：按企业信息表的 qualifications 过滤，组内取并集', () => {
  const both = {
    id: 'q1',
    name: '高新小巨人',
    qualifications: { highTech: true, littleGiant: true },
  };
  const onlyHighTech = { id: 'q2', name: '仅高新', qualifications: { highTech: true } };
  const onlyTechSme = { id: 'q3', name: '仅科技型中小', qualifications: { techSme: true } };
  const none = { id: 'q4', name: '无资质' };

  assert.equal(mapTagMatches(both, ['tag-qual-highTech']), true);
  assert.equal(mapTagMatches(both, ['tag-qual-littleGiant']), true);
  assert.equal(mapTagMatches(onlyHighTech, ['tag-qual-littleGiant']), false);
  assert.equal(mapTagMatches(none, ['tag-qual-highTech']), false);

  const anyOf = ['tag-qual-highTech', 'tag-qual-techSme'];
  assert.equal(mapTagMatches(onlyHighTech, anyOf), true);
  assert.equal(mapTagMatches(onlyTechSme, anyOf), true);
  assert.equal(mapTagMatches(none, anyOf), false);
});

test('企业资质可与分层、区域叠加（不同维度取交集）', () => {
  const company = {
    id: 'q5',
    name: '深圳高新小巨人',
    tier: 'core',
    qualifications: { highTech: true, littleGiant: true },
    region: { province: '广东省', city: '深圳市', district: '' },
  };
  const tags = ['tag-qual-highTech', 'tag-qual-littleGiant', 'tag-tier-core'];
  assert.equal(mapTagMatches(company, tags), true);
  assert.equal(mapTagMatches(company, [...tags.slice(0, 2), 'tag-tier-leader']), false);

  const filters = { tag: tags, province: '江苏省', city: '', district: '', mode: 'all' };
  assert.equal(
    companyMatchesFilters(company, {
      activeIndustry: null,
      cityFilter: '',
      filters,
      marketingVisibleNames: null,
      query: '',
      region: company.region,
    }),
    false,
    '区域不符时仍被过滤掉',
  );
});

test('营销契机：按资本事件类型 IPO / 并购重组 / 再融资 分别命中', () => {
  const ipo = { id: 'o1', name: 'IPO 公司', capitalEvents: [{ type: 'IPO' }] };
  const merger = { id: 'o2', name: '重组公司', capitalEvents: [{ type: '并购重组' }] };
  const refinance = { id: 'o3', name: '再融资公司', capitalEvents: [{ type: '再融资' }] };
  const multiple = {
    id: 'o4',
    name: '多事件公司',
    capitalEvents: [{ type: 'IPO' }, { type: '再融资' }],
  };
  const none = { id: 'o5', name: '无事件' };

  assert.equal(mapTagMatches(ipo, ['tag-opportunity-ipo']), true);
  assert.equal(mapTagMatches(ipo, ['tag-opportunity-merger']), false);
  assert.equal(mapTagMatches(merger, ['tag-opportunity-merger']), true);
  assert.equal(mapTagMatches(refinance, ['tag-opportunity-refinance']), true);
  assert.equal(mapTagMatches(multiple, ['tag-opportunity-ipo']), true);
  assert.equal(mapTagMatches(multiple, ['tag-opportunity-refinance']), true);
  assert.equal(mapTagMatches(none, ['tag-opportunity-ipo']), false);

  // 事件类型写法兼容：首发 / 重大资产重组 / 定向增发。
  assert.equal(hasCapitalEventType({ capitalEvents: [{ type: '首次公开发行' }] }, 'ipo'), true);
  assert.equal(hasCapitalEventType({ capitalEvents: [{ type: '重大资产重组' }] }, 'merger'), true);
  assert.equal(hasCapitalEventType({ capitalEvents: [{ type: '定向增发' }] }, 'refinance'), true);
  assert.equal(hasCapitalEventType({ capitalEvents: [] }, 'ipo'), false);
});

test('重大项目：三档都按「项目类型」原文匹配，市级 / 企业级不单独成档', () => {
  const nationalProject = {
    id: 'p1',
    name: '示范项目公司',
    projectEvents: [{ id: 'prj-1', type: '国家级', projectName: '压缩空气储能示范项目' }],
  };
  const provincialProject = {
    id: 'p2',
    projectEvents: [{ type: '省级', projectName: '省重点建设项目' }],
  };
  const branchProject = {
    id: 'p3',
    projectEvents: [{ type: '分行上报', projectName: '分行上报的储备项目' }],
  };
  // 市级 / 企业级原文不构成可筛档位：既不进国家级 / 省级，也不兜底进「分行上报」。
  const cityProject = { id: 'p4', projectEvents: [{ type: '市级' }] };
  const enterpriseProject = { id: 'p5', projectEvents: [{ type: '企业级' }] };
  const noProject = { id: 'p7', projectEvents: [] };

  assert.equal(mapTagMatches(nationalProject, ['tag-project-national']), true);
  assert.equal(mapTagMatches(provincialProject, ['tag-project-national']), false);
  assert.equal(mapTagMatches(provincialProject, ['tag-project-provincial']), true);
  assert.equal(mapTagMatches(cityProject, ['tag-project-provincial']), false);
  assert.equal(mapTagMatches(cityProject, ['tag-project-national']), false);
  assert.equal(mapTagMatches(enterpriseProject, ['tag-project-national']), false);
  assert.equal(mapTagMatches(noProject, ['tag-project-national']), false);
  assert.equal(mapTagMatches(noProject, ['tag-project-provincial']), false);
  // 「分行上报」是固定保留的一档：只认原文，没这个类型的企业匹配 0 家（选项置灰）。
  assert.equal(MAP_TAG_BY_ID.has('tag-project-branch'), true);
  assert.equal(mapTagMatches(branchProject, ['tag-project-branch']), true);
  assert.equal(mapTagMatches(cityProject, ['tag-project-branch']), false);
  assert.equal(mapTagMatches(enterpriseProject, ['tag-project-branch']), false);
  assert.equal(mapTagMatches(nationalProject, ['tag-project-branch']), false);
  assert.equal(mapTagMatches(noProject, ['tag-project-branch']), false);
  // 同组多选取并集：国家级或省级。
  assert.equal(
    mapTagMatches(provincialProject, ['tag-project-national', 'tag-project-provincial']),
    true,
  );
  // 与「营销契机」不同组：同时选中时取交集，不是并集。
  const ipoWithProject = {
    id: 'p6',
    capitalEvents: [{ type: 'IPO' }],
    projectEvents: [{ type: '国家级' }],
  };
  assert.equal(
    mapTagMatches(ipoWithProject, ['tag-opportunity-ipo', 'tag-project-national']),
    true,
  );
  assert.equal(
    mapTagMatches(nationalProject, ['tag-opportunity-ipo', 'tag-project-national']),
    false,
  );
});

test('营销契机灯泡口径：任一资本事件或重大项目即命中（重大项目独立成组后灯泡不变）', () => {
  // 地图点位左上角的小灯泡标志读这个函数。
  assert.equal(hasMarketingOpportunity({ capitalEvents: [{ type: 'IPO' }] }), true, 'IPO 有契机');
  assert.equal(
    hasMarketingOpportunity({ capitalEvents: [{ type: '并购重组' }] }),
    true,
    '并购重组有契机',
  );
  assert.equal(
    hasMarketingOpportunity({ capitalEvents: [{ type: '定向增发' }] }),
    true,
    '再融资有契机',
  );
  assert.equal(
    hasMarketingOpportunity({ projectEvents: [{ type: '省级' }] }),
    true,
    '重大项目有契机',
  );
  assert.equal(
    hasMarketingOpportunity({ biddingEvents: [{ id: 'bid-1' }] }),
    true,
    '招投标记录有契机',
  );
  assert.equal(hasMarketingOpportunity({ capitalEvents: [], projectEvents: [] }), false);
  assert.equal(hasMarketingOpportunity({}), false);
  assert.equal(hasMarketingOpportunity(null), false);
});

test('上市公司：仍按企业信息表「上市」字段判断（左栏模式筛选使用）', () => {
  const listed = { id: 'l1', name: '上市股份公司', tags: ['上市企业'], companyType: 'listed' };
  const ordinary = { id: 'l2', name: '非上市有限公司', tags: [], companyType: 'ordinary' };
  const legacy = { id: 'l3', name: '仅 companyType', companyType: 'listed' };
  assert.equal(isListedCompany(listed), true);
  assert.equal(isListedCompany(ordinary), false);
  assert.equal(isListedCompany(legacy), true);
  assert.equal(
    companyMatchesFilters(listed, {
      activeIndustry: '',
      cityFilter: '',
      filters: { mode: 'listed', tag: [] },
      region: { province: '广东省', city: '深圳市', district: '' },
    }),
    true,
  );
  assert.equal(
    companyMatchesFilters(ordinary, {
      activeIndustry: '',
      cityFilter: '',
      filters: { mode: 'listed', tag: [] },
      region: { province: '广东省', city: '深圳市', district: '' },
    }),
    false,
  );
});

test('分层标签与区域、搜索词同时生效', () => {
  const company = {
    ...CORE,
    name: '深圳储能科技',
    sector: '电池与核心部件',
    region: { province: '广东省', city: '深圳市' },
  };
  const base = {
    tag: ['tag-tier-core'],
    province: '广东省',
    city: '深圳市',
    mode: 'all',
  };
  const ctx = (overrides) => ({
    activeIndustry: null,
    cityFilter: '深圳市',
    filters: base,
    marketingVisibleNames: null,
    query: '',
    region: company.region,
    ...overrides,
  });

  assert.equal(companyMatchesFilters(company, ctx()), true);
  assert.equal(companyMatchesFilters(company, ctx({ query: '储能' })), true);
  assert.equal(companyMatchesFilters(company, ctx({ query: '光伏' })), false);
  assert.equal(
    companyMatchesFilters(
      company,
      ctx({ cityFilter: '广州市', filters: { ...base, city: '广州市' } }),
    ),
    false,
  );
});

test('下拉徽标：每个分组只统计自己组内的已选项（不串组）', () => {
  const [qualGroup, tierGroup, opportunityGroup] = MAP_FILTER_GROUPS;
  const activeTag = ['tag-qual-highTech', 'tag-tier-core'];

  assert.deepEqual(selectedTagIdsInGroup(activeTag, qualGroup.tags), ['tag-qual-highTech']);
  assert.deepEqual(selectedTagIdsInGroup(activeTag, tierGroup.tags), ['tag-tier-core']);
  assert.deepEqual(selectedTagIdsInGroup(activeTag, opportunityGroup.tags), []);

  // 只勾一项资质时，其余三个下拉不应出现徽标计数。
  const onlyQual = ['tag-qual-highTech'];
  assert.equal(selectedTagIdsInGroup(onlyQual, qualGroup.tags).length, 1);
  assert.equal(selectedTagIdsInGroup(onlyQual, tierGroup.tags).length, 0);
  assert.equal(selectedTagIdsInGroup(onlyQual, opportunityGroup.tags).length, 0);

  // 空值 / 非数组输入不应抛错。
  assert.deepEqual(selectedTagIdsInGroup(undefined, qualGroup.tags), []);
  assert.deepEqual(selectedTagIdsInGroup(activeTag, undefined), []);
});

test('营销契机：招投标与资本事件同组，组内取并集', () => {
  assert.equal(
    mapTagMatches({ biddingEvents: [{ id: 'b1' }] }, ['tag-opportunity-bidding']),
    true,
    '参与投标即命中「招投标」',
  );
  assert.equal(mapTagMatches({ biddingEvents: [] }, ['tag-opportunity-bidding']), false);
  assert.equal(mapTagMatches({}, ['tag-opportunity-bidding']), false);
  // 同组并集：有 IPO 或有招投标都算命中「营销契机」这一组。
  assert.equal(
    mapTagMatches({ capitalEvents: [{ type: 'IPO' }], biddingEvents: [] }, [
      'tag-opportunity-bidding',
      'tag-opportunity-ipo',
    ]),
    true,
  );
});

test('营销契机：发行债券（债券信息表）单独成项，并计入营销契机标记', () => {
  const withBond = { bondEvents: [{ id: 'bnd-1', title: '2026年面向专业投资者公开发行公司债券' }] };
  assert.equal(mapTagMatches(withBond, ['tag-opportunity-bond']), true);
  assert.equal(mapTagMatches({ bondEvents: [] }, ['tag-opportunity-bond']), false);
  assert.equal(mapTagMatches({}, ['tag-opportunity-bond']), false);
  // 只有债券、没有招投标 / 资本事件的企业，也要挂「营销契机」标记。
  assert.equal(hasMarketingOpportunity(withBond), true);
  // 同组并集：勾了「招投标 + 发行债券」，命中任一即可。
  assert.equal(
    mapTagMatches({ biddingEvents: [], bondEvents: [{ id: 'bnd-2' }] }, [
      'tag-opportunity-bidding',
      'tag-opportunity-bond',
    ]),
    true,
  );
});

test('首屏精简点位：biddingCount 与 biddingEvents 同口径命中招投标与营销契机', () => {
  const slim = { biddingEvents: [], biddingCount: 3 };
  assert.equal(companyHasBidding(slim), true);
  assert.equal(mapTagMatches(slim, ['tag-opportunity-bidding']), true);
  assert.equal(hasMarketingOpportunity(slim), true);
  assert.equal(companyHasBidding({ biddingCount: 0 }), false);
  assert.equal(mapTagMatches({ biddingCount: 0 }, ['tag-opportunity-bidding']), false);
});
