import { useEffect, useMemo, useRef, useState } from 'react';
import { chainPaletteFor } from '../../chainPalette';
import CreditRulesModal from './CreditRulesModal';
import CreditScrollRail from './CreditScrollRail';
import TierProfileDrawer from './TierProfileDrawer';
import {
  MODEL_UPDATED_AT,
  MODEL_VERSION,
  TIERING_DIMENSIONS,
  TIER_META,
  buildTieringModel,
  formatInclusiveLimit,
  summarizeTieringEntries,
} from './tieringModel';
import './credit.css';

// 分层分类按上传的企业信息表实时计算，这三类产业有独立数据源与行业参数。
const TIERING_INDUSTRIES = ['储能产业', '算力产业', '集成电路'];

const DEFAULT_FILTERS = {
  chain: 'all',
  sector: 'all',
  region: 'all',
  listed: 'all',
  tier: 'all',
  query: '',
};

const SORT_FIELDS = [
  { key: 'tier', label: '分层' },
  { key: 'score', label: '综合评分' },
  ...TIERING_DIMENSIONS.map((dim) => ({ key: dim.key, label: dim.name })),
  { key: 'name', label: '企业名称' },
];

const PAGE_SIZE_OPTIONS = [20, 50, 100];

const TIER_ORDER = ['head', 'waist', 'tail', 'veto'];
const TIER_RANK = { head: 0, waist: 1, tail: 2 };
// 每一个档位对应的表内「分层」口径，用于页面上的对齐说明。
const TIER_SOURCE_TEXT = {
  head: '表内龙头',
  waist: '表内骨干',
  tail: '表内长尾',
  veto: '含在尾部',
};

function dimScoreOf(evaluation, key) {
  const hit = evaluation?.dims?.find((dim) => dim.key === key);
  return hit ? hit.score : -1;
}

// 客户清单筛选条件。`skipTier` 用于分层分布区：档位是可反复切换的入口，
// 分布计数按「除档位外的筛选条件」统计，切换档位时仍看得到其他档位的数量。
function matchesFilters({ company, evaluation }, filters, skipTier = false) {
  const query = filters.query.trim();
  if (!skipTier) {
    if (filters.tier === 'veto' && !evaluation.vetoFlag) return false;
    if (filters.tier !== 'all' && filters.tier !== 'veto' && evaluation.tier !== filters.tier)
      return false;
  }
  if (filters.chain !== 'all' && company.chain !== filters.chain) return false;
  if (filters.sector !== 'all') {
    const sectors = company.level2?.length ? company.level2 : [company.sector];
    if (!sectors.includes(filters.sector)) return false;
  }
  if (filters.region !== 'all' && (company.region?.province || '未知') !== filters.region)
    return false;
  if (filters.listed === 'listed' && !evaluation.facts.listed) return false;
  if (filters.listed === 'nonListed' && evaluation.facts.listed) return false;
  if (query && !company.name.includes(query) && !(company.stockShort || '').includes(query))
    return false;
  return true;
}

export default function CreditOverviewPage({ selectedIndustry, atlas, followed }) {
  if (!TIERING_INDUSTRIES.includes(selectedIndustry)) {
    return (
      <main className="credit-page">
        <div className="credit-empty-state">
          <h2>客户分层分类</h2>
          <p>
            分层分类模型当前已完成
            {TIERING_INDUSTRIES.map((name) => `「${name}」`).join('')}
            的数据接入，请通过右上角产业链切换至对应产业后查看。
          </p>
        </div>
      </main>
    );
  }
  if (atlas?.loading) {
    return (
      <main className="credit-page">
        <div className="credit-empty-state">分层分类数据加载中…</div>
      </main>
    );
  }
  const companies = atlas?.companies || [];
  if (!companies.length) {
    return (
      <main className="credit-page">
        <div className="credit-empty-state">
          <h2>客户分层分类</h2>
          <p>
            {atlas?.dataWarning ||
              `${selectedIndustry}暂无上传的企业信息表，请在「数据管理」上传后再查看分层结果。`}
          </p>
        </div>
      </main>
    );
  }
  return (
    <TieringBoard companies={companies} selectedIndustry={selectedIndustry} followed={followed} />
  );
}

function TieringBoard({ companies, selectedIndustry, followed }) {
  const model = useMemo(
    () => buildTieringModel(companies, selectedIndustry),
    [companies, selectedIndustry],
  );
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  // 默认按「分层」排序（头部 → 腰部 → 尾部，同档内按得分降序）：
  // 分层取表内「分层」列，得分只用于同档内排序，避免跨档得分交叠看着像错乱。
  const [sort, setSort] = useState({ key: 'tier', dir: 'desc' });
  const [selectedId, setSelectedId] = useState(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);
  const [page, setPage] = useState(1);
  // 整页滚动容器：内容（KPI + 分布 + 客户清单）一屏放不下时在此处纵向滚动。
  const pageRef = useRef(null);

  // 切换产业时清空筛选，避免把上一产业的环节条件带过来。
  useEffect(() => {
    setFilters(DEFAULT_FILTERS);
    setPage(1);
    setSelectedId(null);
  }, [selectedIndustry]);

  const chainOrder = useMemo(
    () => chainPaletteFor(selectedIndustry).map((group) => group.label),
    [selectedIndustry],
  );

  const sectorOptions = useMemo(() => {
    const sectors = new Set();
    model.entries.forEach(({ company }) => {
      if (filters.chain !== 'all' && company.chain !== filters.chain) return;
      (company.level2?.length ? company.level2 : [company.sector])
        .filter(Boolean)
        .forEach((sector) => {
          sectors.add(sector);
        });
    });
    return Array.from(sectors).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [model, filters.chain]);

  const filtered = useMemo(
    () => model.entries.filter((entry) => matchesFilters(entry, filters)),
    [model, filters],
  );
  // KPI 与规则弹窗按当前筛选结果统计；分层分布区按「除档位外」的筛选结果统计。
  const stats = useMemo(() => summarizeTieringEntries(filtered), [filtered]);
  const distributionStats = useMemo(
    () =>
      summarizeTieringEntries(
        model.entries.filter((entry) => matchesFilters(entry, filters, true)),
      ),
    [model, filters],
  );

  const sorted = useMemo(() => {
    const dir = sort.dir === 'asc' ? 1 : -1;
    const valueFor = (entry) => {
      if (sort.key === 'name') return entry.company.name;
      if (sort.key === 'score') return entry.evaluation.score ?? -1;
      return dimScoreOf(entry.evaluation, sort.key);
    };
    return [...filtered].sort((a, b) => {
      if (sort.key === 'tier') {
        const rankA = TIER_RANK[a.evaluation.tier] ?? 3;
        const rankB = TIER_RANK[b.evaluation.tier] ?? 3;
        // 默认（desc）头部在前；点第二次（asc）尾部在前，保持与其他列一致的升降语义。
        if (rankA !== rankB) return dir === -1 ? rankA - rankB : rankB - rankA;
        return (b.evaluation.score ?? -1) - (a.evaluation.score ?? -1);
      }
      if (sort.key === 'name') return a.company.name.localeCompare(b.company.name, 'zh-CN') * dir;
      return (valueFor(a) - valueFor(b)) * dir;
    });
  }, [filtered, sort]);

  const totalPageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const activePage = Math.min(page, totalPageCount);
  const pageEntries = sorted.slice((activePage - 1) * pageSize, activePage * pageSize);

  const patchFilter = (patch) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, ...patch }));
  };
  const toggleSort = (key) => {
    setPage(1);
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' },
    );
  };

  const selectedEntry = model.entries.find((entry) => entry.company.id === selectedId) || null;
  const profile = model.profile;
  // 集成电路专有三级环节：单独多显示一列；其余产业只到二级环节。
  const showTertiary = selectedIndustry === '集成电路';
  const columnCount = showTertiary ? 12 : 11;
  const secondaryOf = (company) =>
    company.secondarySector ||
    (company.level2?.length ? company.level2.join('、') : company.sector) ||
    '—';
  const tertiaryOf = (company) =>
    (company.level3?.length ? company.level3.join('、') : company.tertiarySector) || '—';

  return (
    <main className="credit-page" ref={pageRef}>
      <CreditScrollRail scrollRef={pageRef} />
      <div className="credit-page-body">
        <section className="credit-panel-box">
          <div className="credit-hero">
            <div>
              <h2>{selectedIndustry}客户分层分类</h2>
              <p className="muted">
                企业信息表「分层」列 → 龙头 / 骨干 / 长尾，逐户映射为头部 / 腰部 / 尾部；
                七维得分与总分直接取上传表格的同名列（合计 100 分），页面不重新测算 ·
                科技型企业“1+N” 综合评级 /
                评分取自《科技型企业评级》表，对公主动授信、普惠主动授信取自《普惠授信额度》表（表里没有的显示
                「—」，不再自评估） · 口径取自《{profile.label} 通用分层分类模型 {MODEL_VERSION}》（
                {MODEL_UPDATED_AT}）
              </p>
              <p className="muted">
                数据源：当前产业已上传的企业信息表（全量 {model.totalCompanies.toLocaleString()}{' '}
                家），与地图拓客、产业图谱同源；全量分层数量与 上传 Excel 的龙头 / 骨干 /
                长尾完全一致，下方统计随客户清单筛选联动；分层结果为参考值， 不构成授信审批结论。
              </p>
            </div>
            <button
              type="button"
              className="credit-rules-button"
              onClick={() => setRulesOpen(true)}
            >
              ⓘ AI评分规则说明
            </button>
          </div>

          <div className="credit-kpis tier-kpis">
            <KpiCard
              label="企业总数"
              value={stats.totalCompanies.toLocaleString()}
              sub="当前筛选口径 · 随清单联动"
            />
            <KpiCard
              label="头部"
              value={stats.tierCounts.head.toLocaleString()}
              sub={`表内龙头 ${stats.positionCounts.leader.toLocaleString()} 家 · 优先客户`}
              tone="green"
            />
            <KpiCard
              label="腰部"
              value={stats.tierCounts.waist.toLocaleString()}
              sub={`表内骨干 ${stats.positionCounts.core.toLocaleString()} 家 · 培育对象`}
              tone="orange"
            />
            <KpiCard
              label="尾部"
              value={stats.tierCounts.tail.toLocaleString()}
              sub={`表内长尾 ${stats.positionCounts.tail.toLocaleString()} 家 · 观察名单`}
              tone="red"
            />
            <KpiCard
              label="其中 · 一票否决"
              value={stats.vetoCount.toLocaleString()}
              sub="已含在尾部 · 保留表内分数 · 标注禁入"
              tone="red"
            />
          </div>

          <div className="credit-panels tier-panels">
            <section className="credit-section">
              <h3>分层分布</h3>
              <p className="muted">
                点击档位筛选企业 · 档位与表内「分层」列一一对应 ·
                分布数量随清单筛选联动（不含档位筛选本身）
              </p>
              <div className="credit-warning-row">
                {TIER_ORDER.map((key) => {
                  const meta = TIER_META[key];
                  const active = filters.tier === key;
                  const count =
                    key === 'veto'
                      ? distributionStats.vetoCount
                      : distributionStats.tierCounts[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`credit-warning-chip tier-chip tier-chip-${key} ${active ? 'active' : ''}`}
                      style={{ borderColor: meta.color, color: meta.color }}
                      onClick={() => patchFilter({ tier: active ? 'all' : key })}
                    >
                      {meta.label} {count.toLocaleString()}
                      <em>{TIER_SOURCE_TEXT[key]}</em>
                    </button>
                  );
                })}
              </div>
              <p className="tier-position-note">
                分层口径：企业信息表「分层」列（龙头 → 头部、骨干 → 腰部、长尾 → 尾部），与上传
                Excel 逐户一致 —— 当前筛选范围内表内龙头{' '}
                {distributionStats.positionCounts.leader.toLocaleString()} · 骨干{' '}
                {distributionStats.positionCounts.core.toLocaleString()} · 长尾{' '}
                {distributionStats.positionCounts.tail.toLocaleString()}
                {distributionStats.positionCounts.unknown
                  ? ` · 未标注 ${distributionStats.positionCounts.unknown.toLocaleString()}`
                  : ''}
                ；其中 {distributionStats.vetoCount.toLocaleString()}{' '}
                家命中一票否决，仍计入尾部并标「禁入」；分数仍按上传表格原样展示，不做调整。
              </p>
            </section>
          </div>
        </section>

        <section className="credit-panel-box credit-table-panel">
          <div className="credit-table-head">
            <h3>客户清单</h3>
            <div className="credit-table-tools">
              <input
                type="search"
                placeholder="搜索企业名称 / 证券简称"
                value={filters.query}
                onChange={(event) => patchFilter({ query: event.target.value })}
              />
              <button
                type="button"
                className="ghost-button"
                onClick={() => setFilters(DEFAULT_FILTERS)}
              >
                重置筛选
              </button>
            </div>
          </div>
          <div className="credit-filters">
            <select
              value={filters.chain}
              onChange={(event) => patchFilter({ chain: event.target.value, sector: 'all' })}
            >
              <option value="all">全部产业链环节</option>
              {chainOrder.map((chain) => (
                <option key={chain} value={chain}>
                  {chain}
                </option>
              ))}
            </select>
            <select
              value={filters.sector}
              onChange={(event) => patchFilter({ sector: event.target.value })}
            >
              <option value="all">全部二级环节</option>
              {sectorOptions.map((sector) => (
                <option key={sector} value={sector}>
                  {sector}
                </option>
              ))}
            </select>
            <select
              value={filters.region}
              onChange={(event) => patchFilter({ region: event.target.value })}
            >
              <option value="all">全部地区</option>
              {model.regions.map((region) => (
                <option key={region.province} value={region.province}>
                  {region.province}（{region.count}）
                </option>
              ))}
            </select>
            <select
              value={filters.listed}
              onChange={(event) => patchFilter({ listed: event.target.value })}
            >
              <option value="all">上市 + 非上市</option>
              <option value="listed">仅上市企业</option>
              <option value="nonListed">仅非上市企业</option>
            </select>
            <select
              value={filters.tier}
              onChange={(event) => patchFilter({ tier: event.target.value })}
            >
              <option value="all">全部层级</option>
              <option value="head">头部（表内龙头）</option>
              <option value="waist">腰部（表内骨干）</option>
              <option value="tail">尾部（表内长尾）</option>
              <option value="veto">尾部（禁入 · 一票否决）</option>
            </select>
          </div>
          <div className="credit-sort-row">
            <span className="muted">排序：</span>
            {SORT_FIELDS.map((field) => (
              <button
                key={field.key}
                type="button"
                className={`credit-sort-chip ${sort.key === field.key ? 'active' : ''}`}
                onClick={() => toggleSort(field.key)}
              >
                {field.label}
                {sort.key === field.key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''}
              </button>
            ))}
          </div>
          <div className="credit-table-wrap">
            <table className="credit-table">
              <thead>
                <tr>
                  <th>企业名称</th>
                  <th>一级环节</th>
                  <th>二级环节</th>
                  {showTertiary && <th>三级环节</th>}
                  <th>地区</th>
                  <th>上市</th>
                  <th className="num">七维得分</th>
                  <th className="credit-center-col">科技型企业“1+N”综合评级</th>
                  <th className="num credit-center-col">科技型企业“1+N”综合评分</th>
                  <th className="num credit-center-col">对公主动授信</th>
                  <th className="num credit-center-col">普惠主动授信</th>
                  <th>参考分层</th>
                </tr>
              </thead>
              <tbody>
                {pageEntries.map(({ company, evaluation }) => (
                  <tr key={company.id} onClick={() => setSelectedId(company.id)}>
                    <td className="credit-company-cell">
                      <b>{company.name}</b>
                      {company.stockShort && <span className="muted"> {company.stockShort}</span>}
                    </td>
                    <td>{company.chain || '—'}</td>
                    <td>{secondaryOf(company)}</td>
                    {showTertiary && <td>{tertiaryOf(company)}</td>}
                    <td>{company.region?.province || '—'}</td>
                    <td>{evaluation.facts.listed ? '上市' : '—'}</td>
                    <td className="num">
                      {evaluation.score == null ? (
                        '—'
                      ) : (
                        <b className="tier-score">{evaluation.score}</b>
                      )}
                    </td>
                    <td className="credit-center-col">
                      {evaluation.techRating ? (
                        <span className="credit-tech-rating">{evaluation.techRating}</span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="num credit-center-col">
                      {evaluation.techRatingScore == null ? (
                        '—'
                      ) : (
                        <b className="tier-score">{evaluation.techRatingScore}</b>
                      )}
                    </td>
                    <td className="num credit-center-col">
                      {evaluation.corporateLimit == null ? (
                        '—'
                      ) : (
                        <span
                          className="tier-limit"
                          title="对公主动授信取自管理员上传的《普惠授信额度》表（对公主动授信，单位万元），本页不做测算；参考值，不构成授信审批结论"
                        >
                          {formatInclusiveLimit(evaluation.corporateLimit)}
                        </span>
                      )}
                    </td>
                    <td className="num credit-center-col">
                      {evaluation.inclusiveLimit == null ? (
                        '—'
                      ) : (
                        <span
                          className="tier-limit"
                          title="普惠主动授信取自管理员上传的《普惠授信额度》表（普惠主动授信，单位万元），本页不做测算；参考值，不构成授信审批结论"
                        >
                          {formatInclusiveLimit(evaluation.inclusiveLimit)}
                        </span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`tier-badge tier-badge-${evaluation.badgeTier}`}
                        style={{ '--tier-color': TIER_META[evaluation.badgeTier].color }}
                      >
                        {TIER_META[evaluation.badgeTier].label}
                      </span>
                    </td>
                  </tr>
                ))}
                {!pageEntries.length && (
                  <tr>
                    <td colSpan={columnCount} className="tier-empty-row">
                      当前筛选条件下没有企业，请调整筛选或重置。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="credit-pagination">
            <span className="muted">
              共 {filtered.length.toLocaleString()} 家 · 第 {activePage}/{totalPageCount} 页 ·
              点击任意行查看七维评分明细
            </span>
            <div className="credit-pagination-controls">
              <label>
                每页
                <select
                  value={pageSize}
                  onChange={(event) => {
                    setPageSize(Number(event.target.value));
                    setPage(1);
                  }}
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
                家
              </label>
              <button
                type="button"
                disabled={activePage <= 1}
                onClick={() => setPage(activePage - 1)}
              >
                上一页
              </button>
              <span className="credit-pagination-page">{activePage}</span>
              <button
                type="button"
                disabled={activePage >= totalPageCount}
                onClick={() => setPage(activePage + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </section>

        <CreditRulesModal
          open={rulesOpen}
          onClose={() => setRulesOpen(false)}
          industryLabel={selectedIndustry}
          profile={profile}
          stats={{
            total: stats.totalCompanies,
            evaluated: stats.evaluatedCount,
            tierCounts: stats.tierCounts,
            vetoCount: stats.vetoCount,
            thresholds: model.thresholds,
            dimensions: model.dimensions,
            filtered: true,
          }}
        />

        <TierProfileDrawer
          entry={selectedEntry}
          onClose={() => setSelectedId(null)}
          industryLabel={selectedIndustry}
          thresholds={model.thresholds}
          dimensions={model.dimensions}
          follow={
            followed && selectedEntry
              ? {
                  followed: followed.has(selectedEntry.company),
                  onToggle: () => followed.toggle(selectedEntry.company),
                }
              : undefined
          }
        />
      </div>
    </main>
  );
}

function KpiCard({ label, value, sub, tone }) {
  return (
    <div className={`credit-kpi ${tone ? `tone-${tone}` : ''}`}>
      <span className="credit-kpi-label">{label}</span>
      <b className="credit-kpi-value">{value}</b>
      <span className="credit-kpi-sub">{sub}</span>
    </div>
  );
}
