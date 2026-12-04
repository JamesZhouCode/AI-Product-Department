import {
  CHAIN_PALETTES,
  chainGroupFor,
  chainPaletteFor,
  industryForCompany,
  industryGroupFor,
  industryLabelFor,
} from '../../chainPalette.js';
import { isListedCompany } from '../map/mapTags.js';

const INDUSTRY_STORIES = {
  'integrated-circuit': {
    accent: '#1769e0',
    headline: '从材料、装备、设计、制造到封测与配套，集成电路是一条多节点协同链。',
    events: [
      {
        label: '全链条',
        title: '产业链价值正在从单点企业转向协同网络',
        body: '把二级产业链、企业关系和区域分布放在同一张图里，可以更快识别材料、装备、设计、制造、封测与配套之间的协同机会。',
      },
      {
        label: '供给侧',
        title: '材料与设备是制造端的前置观察窗口',
        body: '上游企业的技术字段、采购品和供应关系，适合用来判断工艺导入、产能建设和客户验证的潜在线索。',
      },
      {
        label: '营销侧',
        title: '关系缺口可以直接转成下一步跟进清单',
        body: '优先补齐上市企业的画像、证据来源和上下游关系，能够让产业链图谱从展示工具变成可行动名单。',
      },
    ],
  },
  storage: {
    accent: '#0b6e8a',
    headline:
      '从资源材料、核心器件与装备，到电池核心部件、系统集成与工程，再到应用与运营，储能是一条上游窄、中游厚、下游分散的产业链。',
    events: [
      {
        label: '全链条',
        title: '中游两个环节集中了近半数上市样本',
        body: '电池与核心部件、系统集成与工程建设承担了链内最厚的一段企业密度，也是电芯技术路线、集成方案与交付能力的主要竞争面。',
      },
      {
        label: '结构侧',
        title: '上游资源与中游电池构成成本传导主线',
        body: '锂、磷、镍等资源与正负极、电解液、结构件等主材辅材的价格与产能节奏，会沿链条直接传导到电芯与系统集成环节。',
      },
      {
        label: '营销侧',
        title: '待补龙头环节与非上市客户池是拓客入口',
        body: '氢储能装备、电池 PACK、第三方系统集成等环节尚无龙头，叠加 CNESA / CIAPS 清单中的非上市企业，可持续补齐可培育客户名单。',
      },
    ],
  },
};

const normalize = (value) =>
  String(value || '')
    .replace(/[（）()\s·.。、“”‘’]/g, '')
    .toLowerCase();

export function shorten(value, max = 18) {
  const text = String(value || '待补充');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function industryStoryFor(industry) {
  return (
    INDUSTRY_STORIES[industryGroupFor(industry)] || {
      accent: '#1769e0',
      headline: '当前产业链仍在持续整理，建议结合企业画像和关系证据进行研判。',
      events: [],
    }
  );
}

function secondaryFieldFor(company) {
  return company.secondaryIndustry || company.secondaryChain || company.chain || '待研判';
}

function classificationEntriesFor(company) {
  if (Array.isArray(company.classifications) && company.classifications.length) {
    return company.classifications
      .map((classification) => ({
        chain:
          classification.chain ||
          classification.secondaryIndustry ||
          classification.secondaryChain ||
          '',
        sector: classification.sector || classification.tertiarySector || '',
      }))
      .filter((classification) => classification.chain || classification.sector);
  }
  return [{ chain: secondaryFieldFor(company), sector: company.sector || '' }];
}

function secondaryDefinitionsFor(industry, paletteOverride) {
  const groups = paletteOverride || chainPaletteFor(industry);
  return groups.map((group) => ({
    ...group,
    label: group.legendLabel || group.label,
    code: group.atlas?.code || group.code || '',
    axisLabel: group.atlas?.axisLabel || group.label,
    side: group.atlas?.side || 'top',
    note: group.atlas?.note || '二级产业链',
    sectors: group.atlas?.sectors || group.sectors || [],
    // 三级环节（集成电路）：图谱节点优先按三级展开，二级环节只作分组标题；
    // 其他产业没有三级，这两个字段为空，节点口径仍是二级环节。
    tertiarySectors: group.tertiarySectors || group.atlas?.tertiarySectors || [],
    sectorParents: group.sectorParents || group.atlas?.sectorParents || {},
  }));
}

function stagesFor(industry) {
  return secondaryDefinitionsFor(industry)
    .filter((group) => group.id !== 'pending')
    .map((group) => ({
      number: group.code,
      label: group.label,
      note: group.note,
    }));
}

function hasIndustryPalette(industryGroup) {
  return Object.prototype.hasOwnProperty.call(CHAIN_PALETTES, industryGroup);
}

function classificationEntriesForGroup(
  company,
  group,
  selectedIndustry,
  usePalette,
  paletteOverride,
) {
  return classificationEntriesFor(company).filter((classification) => {
    // 管理员上传的数据自带环节定义：按上传时生成的别名精确匹配，避免落到「待研判」。
    if (paletteOverride) {
      const aliases = group.aliases?.length ? group.aliases : [group.label];
      return aliases.some((alias) => normalize(alias) === normalize(classification.chain));
    }
    if (usePalette) {
      return chainGroupFor(classification.chain, selectedIndustry) === group.id;
    }
    return (
      normalize(classification.chain) === normalize(group.matchLabel || group.label) ||
      normalize(classification.chain) === normalize(group.label)
    );
  });
}

function companyBelongsToGroup(company, group, selectedIndustry, usePalette, paletteOverride) {
  return (
    classificationEntriesForGroup(company, group, selectedIndustry, usePalette, paletteOverride)
      .length > 0
  );
}

function sectorValuesForGroup(company, group, selectedIndustry, usePalette, paletteOverride) {
  return classificationEntriesForGroup(
    company,
    group,
    selectedIndustry,
    usePalette,
    paletteOverride,
  ).map((classification) => classification.sector || '细分环节待补齐');
}

function companyTokens(company) {
  return [company.coreTechnology, company.products, company.procurement]
    .flatMap((value) => String(value || '').split(/[、，,；;/·]/))
    .map((value) => value.trim())
    .filter((value) => value.length >= 2 && !['待补充', '待研判', '行业公开信息'].includes(value));
}

export function getWeekRange(date = new Date()) {
  const current = new Date(date);
  const day = current.getDay() || 7;
  const monday = new Date(current);
  monday.setDate(current.getDate() - day + 1);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const format = (value) =>
    `${value.getFullYear()}.${String(value.getMonth() + 1).padStart(2, '0')}.${String(value.getDate()).padStart(2, '0')}`;
  return `${format(monday)} — ${format(sunday)}`;
}

export function buildIndustrySnapshot(data, selectedIndustry = '集成电路') {
  const industryGroup = industryGroupFor(selectedIndustry);
  const story = industryStoryFor(selectedIndustry);
  const allCompanies = (data.companies || []).filter(isListedCompany);
  const industryCompanies = allCompanies.filter(
    (company) => industryGroupFor(industryForCompany(company)) === industryGroup,
  );
  const scopeCompanies = industryCompanies;
  // 全量口径（含非上市）：链驱动行业（储能/算力/集成电路）之外的行业没有入链数据，
  // 图谱顶部「全部企业」统计卡用这个口径与链驱动行业对齐。
  const totalCompanies = (data.companies || []).filter(
    (company) => industryGroupFor(industryForCompany(company)) === industryGroup,
  ).length;
  const industryNames = new Set(industryCompanies.map((company) => normalize(company.name)));
  const scopeNames = new Set(scopeCompanies.map((company) => normalize(company.name)));
  const relations = (data.relations || []).filter(
    (relation) =>
      scopeNames.has(normalize(relation.from)) && scopeNames.has(normalize(relation.to)),
  );
  const industryRelations = (data.relations || []).filter(
    (relation) =>
      industryNames.has(normalize(relation.from)) && industryNames.has(normalize(relation.to)),
  );
  const counts = relations.reduce(
    (result, relation) => ({
      ...result,
      [relation.relationType]: (result[relation.relationType] || 0) + 1,
    }),
    {},
  );
  const sectorCounts = new Map();
  scopeCompanies.forEach((company) => {
    new Set(
      classificationEntriesFor(company).map(
        (classification) => classification.sector || '细分环节待补齐',
      ),
    ).forEach((sector) => sectorCounts.set(sector, (sectorCounts.get(sector) || 0) + 1));
  });
  const sectors = Array.from(sectorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count }));
  const tokenCounts = new Map();
  scopeCompanies
    .flatMap(companyTokens)
    .forEach((token) => tokenCounts.set(token, (tokenCounts.get(token) || 0) + 1));
  const technologies = Array.from(tokenCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count }));
  const topCompanies = [...scopeCompanies].sort((a, b) => {
    return (
      (b.evidence?.length || 0) - (a.evidence?.length || 0) || a.name.localeCompare(b.name, 'zh-CN')
    );
  });
  const peerCounts = new Map();
  relations.forEach((relation) => {
    const peer = scopeNames.has(normalize(relation.from)) ? relation.to : relation.from;
    if (!peer) return;
    peerCounts.set(peer, (peerCounts.get(peer) || 0) + 1);
  });
  const peers = Array.from(peerCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count }));
  const paletteOverride = data.atlasPalette || null;
  const usePalette = Boolean(paletteOverride) || hasIndustryPalette(industryGroup);
  const secondaryDefinitions = usePalette
    ? secondaryDefinitionsFor(selectedIndustry, paletteOverride)
    : buildFallbackSecondaryDefinitions(industryCompanies);
  const secondaryStats = secondaryDefinitions.map((group) => {
    const groupCompanies = industryCompanies.filter((company) =>
      companyBelongsToGroup(company, group, selectedIndustry, usePalette, paletteOverride),
    );
    const groupNames = new Set(groupCompanies.map((company) => normalize(company.name)));
    const groupRelations = industryRelations.filter(
      (relation) =>
        groupNames.has(normalize(relation.from)) || groupNames.has(normalize(relation.to)),
    );
    const groupSectorCounts = new Map();
    groupCompanies.forEach((company) => {
      new Set(
        sectorValuesForGroup(company, group, selectedIndustry, usePalette, paletteOverride),
      ).forEach((sector) =>
        groupSectorCounts.set(sector, (groupSectorCounts.get(sector) || 0) + 1),
      );
    });
    const topSector =
      Array.from(groupSectorCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '环节待补齐';
    const mapped = groupCompanies.filter(
      (company) => company.location && company.mapDisplay !== false,
    ).length;
    return {
      ...group,
      label: group.legendLabel || group.label,
      count: groupCompanies.length,
      mapped,
      relationCount: groupRelations.length,
      topSector,
    };
  });
  const mappedCount = scopeCompanies.filter(
    (company) => company.location && company.mapDisplay !== false,
  ).length;
  const verified = scopeCompanies.filter((company) =>
    ['已复核', 'verified'].includes(company.locationStatus),
  ).length;

  return {
    companies: scopeCompanies,
    counts,
    groupId: industryGroup,
    industryCompanies,
    industryRelations,
    label: industryLabelFor(selectedIndustry),
    mappedCount,
    peers,
    relations,
    scopeLabel: `${industryLabelFor(selectedIndustry)} / 全链条`,
    secondaryStats,
    sectors,
    stages: usePalette ? stagesFor(selectedIndustry) : [],
    story,
    technologies,
    topCompanies,
    totalCompanies,
    verified,
  };
}

function buildFallbackSecondaryDefinitions(companies) {
  const counts = new Map();
  companies.forEach((company) => {
    new Set(
      classificationEntriesFor(company).map((classification) => classification.chain),
    ).forEach((label) => counts.set(label, (counts.get(label) || 0) + 1));
  });
  const colors = ['#4b79aa', '#4d9b8d', '#6686b0', '#bd8968', '#687db0', '#7c8da0'];
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label], index) => ({
      id: `secondary-${normalize(label)}`,
      code: String(index + 1).padStart(2, '0'),
      label,
      axisLabel: shorten(label, 8),
      color: colors[index % colors.length],
      side: 'top',
      note: '二级产业链',
      sectors: [],
      matchLabel: label,
    }));
}

export function buildIndustryAtlasModel(data, selectedIndustry = '集成电路') {
  const industryGroup = industryGroupFor(selectedIndustry);
  const paletteOverride = data.atlasPalette || null;
  const usePalette = Boolean(paletteOverride) || hasIndustryPalette(industryGroup);
  const industryCompanies = (data.companies || []).filter(
    (company) => industryGroupFor(industryForCompany(company)) === industryGroup,
  );
  // 管理员上传的数据源整体作为图谱样本：上传表里的企业无论是否上市都进图，
  // 避免非上市企业被既有「仅上市样本」口径过滤后图谱出现空环节。
  const companies = paletteOverride ? industryCompanies : industryCompanies.filter(isListedCompany);
  const companyNames = new Set(companies.map((company) => normalize(company.name)));
  const relations = (data.relations || []).filter(
    (relation) =>
      companyNames.has(normalize(relation.from)) && companyNames.has(normalize(relation.to)),
  );
  const definitions = usePalette
    ? secondaryDefinitionsFor(selectedIndustry, paletteOverride)
    : buildFallbackSecondaryDefinitions(companies);
  const secondary = definitions
    .map((group) => {
      const groupCompanies = companies.filter((company) =>
        companyBelongsToGroup(company, group, selectedIndustry, usePalette, paletteOverride),
      );
      const groupNames = new Set(groupCompanies.map((company) => normalize(company.name)));
      // 节点口径：集成电路这类表里有三级环节的产业，按三级展开（二级只作分组标题）；
      // 没有三级时仍按二级环节，与历史口径保持一致。
      const tertiaryNodes = Array.isArray(group.tertiarySectors) ? group.tertiarySectors : [];
      const groupSectors = tertiaryNodes.length
        ? [...tertiaryNodes]
        : group.sectors.length
          ? group.sectors
          : Array.from(
              new Set(
                groupCompanies.flatMap((company) =>
                  sectorValuesForGroup(
                    company,
                    group,
                    selectedIndustry,
                    usePalette,
                    paletteOverride,
                  ),
                ),
              ),
            );
      // 有三级环节的产业里，没填三级的企业仍然挂在二级下：把这些二级环节补成节点，
      // 否则这些企业会在图谱里凭空消失（它们不属于任何三级节点）。
      if (tertiaryNodes.length) {
        const covered = new Set(tertiaryNodes);
        const orphans = new Set();
        groupCompanies.forEach((company) => {
          sectorValuesForGroup(
            company,
            group,
            selectedIndustry,
            usePalette,
            paletteOverride,
          ).forEach((value) => {
            if (!covered.has(value)) orphans.add(value);
          });
        });
        orphans.forEach((value) => groupSectors.push(value));
      }
      const tertiaryNodeSet = new Set(tertiaryNodes);
      const tertiary = groupSectors
        .map((sector, index) => {
          const isTertiaryNode = tertiaryNodeSet.has(sector);
          // 一级环节缺二级环节时，sector 为空的企业回落到「细分环节待补齐」节点；
          // 此时需按「无 sector」匹配，否则这些企业会被 `=== sector` 过滤掉而消失。
          const sectorCompanies = groupCompanies.filter((company) =>
            sectorValuesForGroup(
              company,
              group,
              selectedIndustry,
              usePalette,
              paletteOverride,
            ).some((value) => value === sector),
          );
          // 该环节若只有非上市客户池企业，图谱节点保留但标注「暂无上市样本」，
          // 避免清单里声明的环节在图上凭空消失、导致环节数与产业链目录不一致。
          const customerCount = industryCompanies.filter(
            (company) =>
              !isListedCompany(company) &&
              sectorValuesForGroup(
                company,
                group,
                selectedIndustry,
                usePalette,
                paletteOverride,
              ).some((value) => value === sector),
          ).length;
          const sectorNames = new Set(sectorCompanies.map((company) => normalize(company.name)));
          return {
            id: `${group.id}-${index}`,
            label: sector,
            color: group.color,
            // 一级环节（列标题）与二级环节（分组标题）：三级节点用它归组。
            primaryLabel: group.label,
            // 三级节点：分组标题是它的二级父环节；二级兜底节点没有分组标题（归「未细分」）。
            secondaryLabel: isTertiaryNode ? group.sectorParents?.[sector] || '' : '',
            tertiaryLabel: isTertiaryNode ? sector : '',
            secondaryId: group.id,
            companies: sectorCompanies,
            count: sectorCompanies.length,
            customerCount,
            listedPending: sectorCompanies.length === 0 && customerCount > 0,
            mappedCount: sectorCompanies.filter(
              (company) => company.location && company.mapDisplay !== false,
            ).length,
            relationCount: relations.filter(
              (relation) =>
                sectorNames.has(normalize(relation.from)) ||
                sectorNames.has(normalize(relation.to)),
            ).length,
          };
        })
        .filter((node) => node.count > 0 || node.listedPending);
      return {
        ...group,
        companies: groupCompanies,
        count: groupCompanies.length,
        mappedCount: groupCompanies.filter(
          (company) => company.location && company.mapDisplay !== false,
        ).length,
        relationCount: relations.filter(
          (relation) =>
            groupNames.has(normalize(relation.from)) || groupNames.has(normalize(relation.to)),
        ).length,
        tertiary,
      };
    })
    .filter((group) => group.count > 0);
  const companyGroupsByName = new Map();
  secondary.forEach((group) => {
    group.companies.forEach((company) => {
      const name = normalize(company.name);
      if (!companyGroupsByName.has(name)) companyGroupsByName.set(name, new Set());
      companyGroupsByName.get(name).add(group.id);
    });
  });
  const secondaryRelations = new Map();
  relations.forEach((relation) => {
    const fromGroups = companyGroupsByName.get(normalize(relation.from));
    const toGroups = companyGroupsByName.get(normalize(relation.to));
    if (!fromGroups || !toGroups) return;
    fromGroups.forEach((from) => {
      toGroups.forEach((to) => {
        if (from === to) return;
        const key = [from, to].sort().join('::');
        secondaryRelations.set(key, (secondaryRelations.get(key) || 0) + 1);
      });
    });
  });

  // 全量口径统计（含非上市）：供图谱页头部展示企业总数、上中下游分布与头中尾分档。
  // 上中下游优先取数据分片 positions 的权威 companyCount；分片无该字段时按一级环节说明里的
  // 「上游 / 中游 / 下游」前缀归集企业（如存储/算力分片带 positions，生物医药/AI 走归集）。
  const positionKeys = {
    上游: 'upstream',
    中游: 'midstream',
    下游: 'downstream',
    需求侧: 'downstream',
  };
  const positionCounts = { upstream: 0, midstream: 0, downstream: 0 };
  const rawPositions = Array.isArray(data.positions) ? data.positions : [];
  const hasPositionData = rawPositions.some((item) => positionKeys[item.label]);
  if (hasPositionData) {
    rawPositions.forEach((item) => {
      const key = positionKeys[item.label];
      if (key) positionCounts[key] += Number(item.companyCount) || 0;
    });
  } else {
    // 同一家企业可能归属同段的多个一级环节：用 id 集合去重后再计数。
    const positionIds = { upstream: new Set(), midstream: new Set(), downstream: new Set() };
    definitions.forEach((group) => {
      const match = /^(上游|中游|下游)/.exec(group.note || '');
      const key = match && positionKeys[match[1]];
      if (!key) return;
      industryCompanies.forEach((company) => {
        if (companyBelongsToGroup(company, group, selectedIndustry, usePalette, paletteOverride)) {
          positionIds[key].add(company.id);
        }
      });
    });
    Object.keys(positionCounts).forEach((key) => {
      positionCounts[key] = positionIds[key].size;
    });
  }

  // tier 缺失的行业回落到 data.counts.headTiers（如「龙头/骨干/长尾」分档清单）。
  const tierCounts = { leader: 0, core: 0, tail: 0 };
  industryCompanies.forEach((company) => {
    if (tierCounts[company.tier] !== undefined) tierCounts[company.tier] += 1;
  });
  const fallbackTiers = data.counts && data.counts.headTiers;
  const hasTierData = tierCounts.leader + tierCounts.core + tierCounts.tail > 0;

  // 环节层级统计：有三级环节的产业（集成电路）额外统计二级、三级各自的去重数量，
  // 头部文案据此展示「N 个一级环节 / M 个二级环节 / K 个三级环节」；
  // 没有三级的产业，节点本身就是二级环节，按节点数统计。
  // 二级环节按「一级环节下的出现次数」统计，与图谱卡片里列出的二级分组一一对应
  // （同一个二级环节名可能同时出现在多个一级环节下，跨一级不合并）。
  const hasTertiary = secondary.some((group) =>
    group.tertiary.some((node) => Boolean(node.tertiaryLabel)),
  );
  const sectorCount = hasTertiary
    ? secondary.reduce(
        (total, group) =>
          total + new Set(group.tertiary.map((node) => node.secondaryLabel || node.label)).size,
        0,
      )
    : secondary.reduce((total, group) => total + group.tertiary.length, 0);

  return {
    companies,
    label: industryLabelFor(selectedIndustry),
    // 全量在链企业数（含非上市）
    totalCompanies: industryCompanies.length,
    // 上游 / 中游 / 下游企业数（全量在链口径，含非上市）
    positionCounts,
    // 头部 / 中部 / 尾部分档数量（leader / core / tail）
    tierCounts: hasTierData
      ? tierCounts
      : {
          leader: (fallbackTiers && fallbackTiers['龙头']) || 0,
          core: (fallbackTiers && fallbackTiers['骨干']) || 0,
          tail: (fallbackTiers && fallbackTiers['长尾']) || 0,
        },
    relations,
    secondary,
    secondaryRelations: Array.from(secondaryRelations.entries()).map(([key, count]) => ({
      groups: key.split('::'),
      count,
    })),
    tertiary: secondary.flatMap((group) => group.tertiary),
    hasTertiary,
    sectorCount,
  };
}
