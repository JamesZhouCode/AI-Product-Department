// 地图拓客左侧「统计概览」的口径（随当前筛选联动）。
// - 企业按 id 去重：同一家企业可能因为多份上传表在列表里出现多次；
// - 分层直接读企业信息表的「分层」列（leader / core / tail）；
// - 营销阶段用 statusList 判定（一家企业可同时达成已开户 / 有存款 / 有贷款）；
// - 「重大营销线索」= 重大项目 + 招投标 + 发行债券 + IPO + 并购重组 + 再融资，
//   六类来源家数直接相加（不按企业去重：同一家企业命中多项时分别计入各类来源，
//   因此总数恒等于下方六个分项之和）；
// - 「资本市场」= IPO + 并购重组 + 再融资 三类事件的家数之和（与营销契机下拉里的
//   三个选项一一对应，所以这一格等于下拉里那三项相加；一家企业同时有两类事件会
//   分别计入两类，因此它可能略大于「命中任一资本事件的企业数」opportunity）。
import {
  companyHasBidding,
  hasCapitalEventType,
  hasMajorProject,
  OPPORTUNITY_CAPITAL_KINDS,
} from './mapTags.js';

export const EMPTY_MAP_STATS = {
  total: 0,
  head: 0,
  waist: 0,
  tail: 0,
  // 重大营销线索：六类来源家数之和（见 mapStatsSummary 末尾）
  leads: 0,
  project: 0,
  opportunity: 0,
  bid: 0,
  // 发行债券：债券信息表里有在审 / 已发行项目的企业数
  bond: 0,
  // 资本市场：三类事件分别计数，capital 为三项之和
  ipo: 0,
  merger: 0,
  refinance: 0,
  capital: 0,
  account: 0,
  deposit: 0,
  loan: 0,
};

function hasCapitalOpportunity(company) {
  return OPPORTUNITY_CAPITAL_KINDS.some((key) => hasCapitalEventType(company, key));
}

export function mapStatsSummary(companies = [], statusListById = new Map()) {
  const seen = new Set();
  const stats = { ...EMPTY_MAP_STATS };
  for (const company of companies) {
    const id = String(company?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    stats.total += 1;
    if (company.tier === 'leader') stats.head += 1;
    else if (company.tier === 'core') stats.waist += 1;
    else if (company.tier === 'tail') stats.tail += 1;
    const statuses = statusListById.get(id) || [];
    if (statuses.includes('account')) stats.account += 1;
    if (statuses.includes('deposit')) stats.deposit += 1;
    if (statuses.includes('loan')) stats.loan += 1;
    // 招投标：完整数据包看 biddingEvents，首屏精简点位看 biddingCount。
    const hasProject = hasMajorProject(company);
    const hasOpportunity = hasCapitalOpportunity(company);
    const hasBid = companyHasBidding(company);
    const hasBond = (company.bondEvents || []).length > 0;
    if (hasProject) stats.project += 1;
    if (hasOpportunity) stats.opportunity += 1;
    if (hasBid) stats.bid += 1;
    if (hasBond) stats.bond += 1;
    // 资本市场：三类事件分别累计，一个企业可以同时落两类。
    const hasIpo = hasCapitalEventType(company, 'ipo');
    const hasMerger = hasCapitalEventType(company, 'merger');
    const hasRefinance = hasCapitalEventType(company, 'refinance');
    if (hasIpo) stats.ipo += 1;
    if (hasMerger) stats.merger += 1;
    if (hasRefinance) stats.refinance += 1;
    stats.capital += (hasIpo ? 1 : 0) + (hasMerger ? 1 : 0) + (hasRefinance ? 1 : 0);
  }
  // 线索总数 = 六类来源家数直接相加（不去重）：卡片上六个分项相加即等于标题右侧总数。
  stats.leads = stats.project + stats.bid + stats.bond + stats.ipo + stats.merger + stats.refinance;
  return stats;
}
