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
  valueTier: 'all',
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

  const filtered = useMemo(() => {
    const query = filters.query.trim();
    return model.entries.filter(({ company, evaluation }) => {
      if (filters.chain !== 'all' && company.chain !== filters.chain) return false;
      if (filters.tier === 'veto' && !evaluation.vetoFlag) return false;
      if (filters.tier !== 'all' && filters.tier !== 'veto' && evaluation.tier !== filters.tier)
        return false;
      if (filters.valueTier !== 'all' && evaluation.valueTier !== filters.valueTier) return false;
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
    });
  }, [model, filters]);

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

  return (
    <main className="credit-page" ref={pageRef}>
      <CreditScrollRail scrollRef={pageRef} />
      <div className="credit-page-body">
        <section className="credit-panel-box">
          <div className="credit-hero">
            <div>
              <h2>{selectedIndustry}客户分层分类</h2>
              <p className="muted">
                企业信息表「分层」列 → 龙头 / 骨干 / 长尾，逐户映射为头部 / 腰部 /
                尾部；七维加权评分 （本行业权重，合计 100 分）用于同档内排序与授信复核 · 口径取自《
                {profile.label} 通用分层分类模型 {MODEL_VERSION}》（{MODEL_UPDATED_AT}）
              </p>
              <p className="muted">
                数据源：当前产业已上传的企业信息表（共 {model.totalCompanies.toLocaleString()}
                家），与地图拓客、产业图谱同源；分层数量与上传 Excel 的龙头 / 骨干 / 长尾完全一致，
                分层结果为参考值，不构成授信审批结论。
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
              value={model.totalCompanies.toLocaleString()}
              sub="上传企业信息表口径"
            />
            <KpiCard
              label="头部"
              value={model.tierCounts.head.toLocaleString()}
              sub={`表内龙头 ${model.positionCounts.leader.toLocaleString()} 家 · 优先客户`}
              tone="green"
            />
            <KpiCard
              label="腰部"
              value={model.tierCounts.waist.toLocaleString()}
              sub={`表内骨干 ${model.positionCounts.core.toLocaleString()} 家 · 培育对象`}
              tone="orange"
            />
            <KpiCard
              label="尾部"
              value={model.tierCounts.tail.toLocaleString()}
              sub={`表内长尾 ${model.positionCounts.tail.toLocaleString()} 家 · 观察名单`}
              tone="red"
            />
            <KpiCard
              label="其中 · 一票否决"
              value={model.vetoCount.toLocaleString()}
              sub="已含在尾部 · 不参与打分"
              tone="red"
            />
            <KpiCard label="七维均分" value={model.avgScore} sub="满分 100 · 未计否决企业" />
          </div>

          <div className="credit-panels tier-panels">
            <section className="credit-section">
              <h3>分层分布</h3>
              <p className="muted">点击档位筛选企业 · 档位与表内「分层」列一一对应</p>
              <div className="credit-warning-row">
                {TIER_ORDER.map((key) => {
                  const meta = TIER_META[key];
                  const active = filters.tier === key;
                  const count = key === 'veto' ? model.vetoCount : model.tierCounts[key];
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
                Excel 逐户一致 —— 表内 龙头 {model.positionCounts.leader.toLocaleString()} · 骨干{' '}
                {model.positionCounts.core.toLocaleString()} · 长尾{' '}
                {model.positionCounts.tail.toLocaleString()}
                {model.positionCounts.unknown
                  ? ` · 未标注 ${model.positionCounts.unknown.toLocaleString()}`
                  : ''}
                ；其中 {model.vetoCount.toLocaleString()}{' '}
                家命中一票否决，仍计入尾部、但标「禁入」且不参与打分。
              </p>
            </section>

            <section className="credit-section">
              <h3>七维均分（满分 = 本行业权重）</h3>
              <p className="muted" title={profile.weightNote}>
                本行业权重 {model.dimensions.map((dim) => dim.weight).join(' / ')}
                ，合计 100 分 · 各产业权重不同（详见 AI 评分规则说明）
              </p>
              <div className="tier-dim-bars">
                {model.dimAverages.map((dim) => (
                  <div key={dim.key} className="tier-dim-bar">
                    <span className="tier-dim-bar-name">{dim.name}</span>
                    <span className="tier-dim-bar-track">
                      <i
                        style={{
                          width: `${Math.max(2, (dim.avg / dim.weight) * 100)}%`,
                          background: dim.tone,
                        }}
                      />
                    </span>
                    <b>
                      {dim.avg}
                      <em>/{dim.weight}</em>
                    </b>
                  </div>
                ))}
              </div>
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
            <select
              value={filters.valueTier}
              onChange={(event) => patchFilter({ valueTier: event.target.value })}
            >
              <option value="all">全部环节价值</option>
              {Object.keys(model.valueTiers).map((name) => (
                <option key={name} value={name}>
                  {name}环节（{model.valueTiers[name]}）
                </option>
              ))}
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
                  <th>地区</th>
                  <th>上市</th>
                  <th className="num">七维得分</th>
                  <th>参考分层</th>
                  <th>环节价值</th>
                  <th>数据完整度</th>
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
                    <td>{company.sector || '—'}</td>
                    <td>{company.region?.province || '—'}</td>
                    <td>{evaluation.facts.listed ? '上市' : '—'}</td>
                    <td className="num">
                      {evaluation.score == null ? (
                        '—'
                      ) : (
                        <b className="tier-score">{evaluation.score}</b>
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
                    <td>{evaluation.valueTier}</td>
                    <td className="tier-completeness">
                      <span className="tier-completeness-track">
                        <i style={{ width: `${evaluation.completeness}%` }} />
                      </span>
                      {evaluation.completeness}%
                    </td>
                  </tr>
                ))}
                {!pageEntries.length && (
                  <tr>
                    <td colSpan={9} className="tier-empty-row">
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
            total: model.totalCompanies,
            evaluated: model.evaluatedCount,
            tierCounts: model.tierCounts,
            vetoCount: model.vetoCount,
            valueTiers: model.valueTiers,
            avgScore: model.avgScore,
            thresholds: model.thresholds,
            dimensions: model.dimensions,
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
