import { useEffect, useMemo, useState } from 'react';
import {
  OVERVIEW_SPEC,
  ROSTER_SORT_OPTIONS,
  buildPaginationItems,
  computeChainOverviewStats,
  filterAtlasFinCompanies,
  fmtNum,
  fmtPct,
  getChainColorVar,
  parseTargetPage,
} from './finreportModel';
import { PAGE_SIZE_OPTIONS } from './useFinReportData';
import { ChainIcon, DeltaPill, FormulaTip } from './FinReportIcons';

function formatSegPreview(previewNames = [], listedCount = 0) {
  if (!listedCount || !previewNames.length) return '暂无上市企业';
  if (listedCount <= 2) return previewNames.join('/');
  return `${previewNames.slice(0, 2).join('/')} 等`;
}

export default function FinReportOverview({
  aligned,
  chain,
  catalogLoading = false,
  catalogError = '',
  onReloadCatalog,
  overviewAgg,
  onOverviewAggChange,
  segmentFilter,
  onSegmentToggle,
  subSegmentFilter,
  onSubSegmentToggle,
  tertiaryFilter,
  onTertiaryToggle,
  reportStatusFilter = 'all',
  onReportStatusFilterChange,
  rosterQuery,
  onRosterQueryChange,
  rosterSort,
  onRosterSortChange,
  density,
  compareIds,
  onToggleCompare,
  onOpenCompare,
  onOpenCompany,
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [jumpPage, setJumpPage] = useState('');

  useEffect(() => {
    setPage(1);
    setJumpPage('');
  }, [
    chain,
    segmentFilter,
    subSegmentFilter,
    tertiaryFilter,
    reportStatusFilter,
    rosterQuery,
    rosterSort,
    pageSize,
  ]);

  const cColor = getChainColorVar(chain);
  const companies = useMemo(() => aligned?.companies || [], [aligned]);
  const segments = useMemo(() => aligned?.segments || [], [aligned]);

  // 当前筛选范围（一/二/三级环节）下的全量上市企业 & 已覆盖财报企业
  const scopedListed = useMemo(
    () =>
      filterAtlasFinCompanies(companies, {
        segmentFilter,
        subSegmentFilter,
        tertiaryFilter,
        reportStatus: 'all',
        query: '',
        sort: rosterSort,
      }),
    [companies, segmentFilter, subSegmentFilter, tertiaryFilter, rosterSort],
  );

  const scopedCovered = useMemo(
    () => scopedListed.filter((item) => item.hasFinReport),
    [scopedListed],
  );

  const allCovered = useMemo(() => companies.filter((item) => item.hasFinReport), [companies]);

  // 上方 9 项指标：按当前筛选范围的已入库财报企业实时计算
  const stats = useMemo(
    () => computeChainOverviewStats(scopedCovered, overviewAgg),
    [scopedCovered, overviewAgg],
  );

  // 全链算术均值基准（用于明细表首行置顶对标）
  const benchStats = useMemo(() => computeChainOverviewStats(allCovered, 'avg'), [allCovered]);

  // 下方明细表：叠加「财报状态」与搜索词过滤
  const filteredRoster = useMemo(
    () =>
      filterAtlasFinCompanies(companies, {
        segmentFilter,
        subSegmentFilter,
        tertiaryFilter,
        reportStatus: reportStatusFilter,
        query: rosterQuery,
        sort: rosterSort,
      }),
    [
      companies,
      segmentFilter,
      subSegmentFilter,
      tertiaryFilter,
      reportStatusFilter,
      rosterQuery,
      rosterSort,
    ],
  );

  if (!aligned) return null;

  const totalMatched = filteredRoster.length;
  const totalPages = Math.max(1, Math.ceil(totalMatched / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleComps = filteredRoster.slice((safePage - 1) * pageSize, safePage * pageSize);
  const pageItems = buildPaginationItems(safePage, totalPages);

  const goToPage = (target) => {
    const clamped = Math.min(totalPages, Math.max(1, target));
    setPage(clamped);
    setJumpPage('');
  };

  const handleJumpSubmit = (e) => {
    e.preventDefault();
    const target = parseTargetPage(jumpPage, totalPages);
    if (target !== null) {
      goToPage(target);
    }
  };

  const scopedTotal = scopedListed.length;
  const scopedCoveredCount = scopedCovered.length;
  const scopedMissingCount = scopedTotal - scopedCoveredCount;

  const aggLabel =
    overviewAgg === 'avg' ? '行业均值' : overviewAgg === 'med' ? '行业中位数' : '全链合计/整体法';

  const tier1 = OVERVIEW_SPEC.filter((x) => x.tier === 1);
  const tier2 = OVERVIEW_SPEC.filter((x) => x.tier === 2);

  const activeL1 = segmentFilter ? segments.find((s) => s.name === segmentFilter) || null : null;
  const l2Children = activeL1?.children || [];
  const activeL2 = subSegmentFilter
    ? l2Children.find((sub) => sub.name === subSegmentFilter) || null
    : null;
  const l3Children = activeL2?.children || [];

  const filterBreadcrumb = [segmentFilter, subSegmentFilter, tertiaryFilter]
    .filter(Boolean)
    .join(' / ');

  const renderMetricWell = (spec, isPrimary) => {
    const st = stats[spec.key] || { v25: null, v24: null, delta: null };
    const accentVal = spec.key === 'gm' || spec.key === 'roe';
    const prevPrefix =
      overviewAgg === 'avg'
        ? '24年均值'
        : overviewAgg === 'med'
          ? '24年中位'
          : spec.isPct
            ? '24年整体'
            : '24年合计';
    const prevTxt = spec.isPct
      ? `${prevPrefix} ${fmtPct(st.v24, 2)}`
      : `${prevPrefix} ${fmtNum(st.v24, 1)}亿`;
    const tagTxt =
      overviewAgg === 'sum' && spec.isPct
        ? '整体法'
        : overviewAgg === 'sum'
          ? '全链合计'
          : overviewAgg === 'med'
            ? '中位数'
            : '行业均值';

    return (
      <div
        key={spec.key}
        className={`cl-inset-well cl-metric-well ${isPrimary ? '' : 'is-secondary'}`}
      >
        <div className="cl-metric-top">
          <div className="cl-metric-name-wrap">
            <span className="cl-mono cl-metric-idx">{spec.num}</span>
            <span className="cl-metric-label cl-truncate">{spec.label}</span>
          </div>
          <FormulaTip
            formula={
              overviewAgg === 'avg'
                ? `${spec.formula} · 本期有效 ${st.validSampleCount} 户${st.excludedCount ? `，剔除超出 ±500% 的 ${st.excludedCount} 户` : ''}`
                : spec.formula
            }
            align="right"
          />
        </div>

        <div className="cl-metric-mid">
          <span
            className="cl-display-hero cl-num cl-metric-val cl-nowrap-val"
            style={accentVal ? { color: cColor } : undefined}
          >
            {spec.isPct ? (
              fmtPct(st.v25, 2)
            ) : (
              <>
                {fmtNum(st.v25, 2)}
                <span className="cl-metric-unit">亿</span>
              </>
            )}
          </span>
          <DeltaPill value={st.delta} isPP={spec.isPct} />
        </div>

        <div className="cl-metric-foot cl-num">
          <span className="cl-truncate">{prevTxt}</span>
          <span style={{ opacity: 0.72, flexShrink: 0 }}>{tagTxt}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="cl-overview-scroll">
      <main className="cl-overview-container cl-animate-view">
        {/* 财报附加数据异常或空库提示条 */}
        {catalogError ? (
          <div className="cl-inset-well cl-catalog-warn-strip">
            <span>财报附加数据暂未连接：{catalogError}（当前仍正常展示主页骨架与上市清单）</span>
            {onReloadCatalog && (
              <button
                type="button"
                onClick={onReloadCatalog}
                className="cl-btn-spring cl-btn-subtle cl-util-btn"
              >
                重试加载
              </button>
            )}
          </div>
        ) : !catalogLoading && aligned.coveredTotal === 0 ? (
          <div className="cl-inset-well cl-catalog-warn-strip">
            <span>
              「{aligned.chainName}」当前暂未导入财报数据（已对齐主页 {aligned.listedTotal}{' '}
              户上市企业），请点击右上角「管理」→「财报分析数据」上传整包 .zip 导入。
            </span>
          </div>
        ) : null}

        {/* LAYER 1: SINGLE HERO STAGE · 9 EXACT SPEC INDICATORS */}
        <section className="cl-hero-surface cl-chain-glow-bg cl-overview-hero">
          <div className="cl-hero-head">
            <div className="cl-hero-identity">
              <div className="cl-hero-kicker">
                <span
                  className="cl-chain-icon-box cl-chain-icon-box-lg"
                  style={{
                    background: `color-mix(in srgb, ${cColor} 13%, transparent)`,
                    color: cColor,
                  }}
                >
                  <ChainIcon chain={chain} size={15} />
                </span>
                <span className="cl-micro-caps" style={{ color: cColor }}>
                  {aligned.en}
                </span>
                <span className="cl-num cl-muted-text" style={{ fontSize: '11px' }}>
                  · 当前仅展示上市公司财报，非上市公司财报仍在接入中。
                </span>
              </div>
              <h1 className="cl-display-hero cl-hero-h1">{aligned.chainName} · 核心财务总览</h1>
              <p className="cl-hero-tagline">{aligned.tagline}。</p>
            </div>

            <div className="cl-hero-controls">
              <div className="cl-seg-track" role="tablist" aria-label="整体产业链统计口径">
                {[
                  ['avg', '行业均值'],
                  ['med', '中位数'],
                  ['sum', '全链合计'],
                ].map(([mk, ml]) => {
                  const active = overviewAgg === mk;
                  return (
                    <button
                      key={mk}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onOverviewAggChange(mk)}
                      className={`cl-btn-spring cl-seg-pill ${active ? 'is-active' : ''}`}
                      style={active ? { color: cColor } : undefined}
                    >
                      {ml}
                    </button>
                  );
                })}
              </div>

              {compareIds.length >= 2 && (
                <button
                  type="button"
                  onClick={onOpenCompare}
                  className="cl-btn-spring cl-btn-cta cl-compare-cta"
                >
                  横向对比 ({compareIds.length}户)
                </button>
              )}
            </div>
          </div>

          {/* 9 Exact Indicators in 4 + 5 Bento Grid */}
          <div className="cl-metrics-wrap" style={catalogLoading ? { opacity: 0.72 } : undefined}>
            <div className="cl-metrics-bar">
              <span className="cl-text-sec" style={{ fontWeight: 500 }}>
                当前展示口径：<strong style={{ color: cColor }}>{aggLabel}</strong>
                （2025 完整年报 · 悬停 <span className="cl-mono">?</span> 查看指标公式）
              </span>
              <span className="cl-num">
                在链总清单 {(aligned.poolTotal || 0).toLocaleString()} 户 · 上市{' '}
                {aligned.listedTotal} 户 · 已入库财报 {aligned.coveredTotal} 户
              </span>
            </div>

            <div className="cl-bento-tier1">{tier1.map((s) => renderMetricWell(s, true))}</div>
            <div className="cl-bento-tier2">{tier2.map((s) => renderMetricWell(s, false))}</div>
          </div>
        </section>

        {/* LAYER 2: HOMEPAGE-ALIGNED L1 + L2 (+ L3) CHAIN SEGMENT SKELETON */}
        <section className="cl-seg-section">
          <div className="cl-section-head">
            <div className="cl-section-head-left">
              <h2 className="cl-display-title cl-section-h2">
                {aligned.shortName} ·{' '}
                {aligned.hasTertiary ? '一级 / 二级 / 三级产业环节骨架' : '一级 / 二级产业环节骨架'}
              </h2>
              <span className="cl-section-sub">
                与产业链主页同源（{aligned.l1Count} 个一级 / {aligned.l2Count} 个二级
                {aligned.hasTertiary ? ` / ${aligned.l3Count} 个三级环节` : '环节'}）·
                点击联动重算上方 9 项指标与下方名录
              </span>
            </div>
            {filterBreadcrumb && (
              <button
                type="button"
                onClick={() => onSegmentToggle(null)}
                className="cl-clear-link"
                style={{ color: cColor }}
              >
                清除筛选「{filterBreadcrumb}」
              </button>
            )}
          </div>

          <div className="cl-seg-grid">
            {segments.map((seg) => {
              const covered = seg.coveredCount || 0;
              const active = segmentFilter === seg.name;
              const hasSample = covered > 0;
              const subCount = seg.children?.length || 0;
              return (
                <button
                  key={seg.name}
                  type="button"
                  onClick={() => onSegmentToggle(seg.name)}
                  className={`cl-btn-spring cl-card-surface cl-card-interactive cl-seg-card ${
                    active ? 'is-active' : ''
                  }`}
                >
                  <div className="cl-seg-card-top">
                    <span
                      className="cl-seg-dot"
                      style={{
                        background: seg.color || cColor,
                        opacity: hasSample || seg.listedCount > 0 || active ? 1 : 0.35,
                      }}
                    />
                    <span
                      className="cl-seg-name cl-truncate"
                      style={active ? { color: cColor } : undefined}
                      title={seg.note ? `${seg.name}：${seg.note}` : seg.name}
                    >
                      {seg.name}
                    </span>
                    {seg.position && <span className="cl-seg-pos">{seg.position}</span>}
                    <span
                      className="cl-num cl-seg-badge"
                      style={{
                        background: hasSample
                          ? `color-mix(in srgb, ${cColor} 12%, transparent)`
                          : 'var(--cl-inset)',
                        color: hasSample ? cColor : 'var(--cl-muted)',
                      }}
                      title={`已覆盖财报 ${covered} 户 / 上市 ${seg.listedCount} 户`}
                    >
                      {covered}/{seg.listedCount}
                    </span>
                  </div>
                  <div className="cl-seg-card-bot">
                    <span className="cl-num cl-seg-pool">
                      {(seg.count || 0).toLocaleString()} 户
                      {seg.listedCount > 0 ? ` · 上市 ${seg.listedCount}` : ''}
                    </span>
                    <span className="cl-seg-tiers">
                      {subCount > 0 ? `${subCount}二级` : ''}
                      {seg.tertiaryCount > 0 ? ` / ${seg.tertiaryCount}三级` : ''}
                    </span>
                  </div>
                  <div className="cl-seg-card-preview">
                    <span
                      className={`cl-seg-preview cl-truncate ${seg.listedCount > 0 ? '' : 'is-empty'}`}
                      title={formatSegPreview(seg.previewNames, seg.listedCount)}
                    >
                      {formatSegPreview(seg.previewNames, seg.listedCount)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {activeL1 && l2Children.length > 0 && (
            <div className="cl-inset-well cl-subseg-panel">
              <div className="cl-subseg-head">
                <span className="cl-subseg-title">
                  <span style={{ color: cColor, fontWeight: 600 }}>{activeL1.name}</span> ·
                  二级环节（{l2Children.length}）
                </span>
                {subSegmentFilter && (
                  <button
                    type="button"
                    onClick={() => onSubSegmentToggle(null)}
                    className="cl-clear-link"
                    style={{ color: cColor }}
                  >
                    查看全部二级环节
                  </button>
                )}
              </div>
              <div className="cl-subseg-pills">
                {l2Children.map((sub) => {
                  const subActive = subSegmentFilter === sub.name;
                  const subCovered = sub.coveredCount || 0;
                  return (
                    <button
                      key={sub.nodeKey || sub.name}
                      type="button"
                      onClick={() => onSubSegmentToggle(sub.name)}
                      className={`cl-btn-spring cl-subseg-pill ${subActive ? 'is-active' : ''}`}
                      style={
                        subActive
                          ? {
                              borderColor: cColor,
                              color: cColor,
                              background: `color-mix(in srgb, ${cColor} 10%, var(--cl-card))`,
                            }
                          : undefined
                      }
                      title={sub.name}
                    >
                      <span className="cl-subseg-pill-name">{sub.name}</span>
                      <span className="cl-num cl-subseg-pill-meta">
                        {(sub.count || 0).toLocaleString()}户
                        {sub.listedCount > 0 ? ` / 上市${sub.listedCount}` : ''}
                      </span>
                      {sub.listedCount > 0 && (
                        <span
                          className="cl-num cl-seg-badge"
                          style={{
                            background: subCovered
                              ? `color-mix(in srgb, ${cColor} 14%, transparent)`
                              : 'var(--cl-inset)',
                            color: subCovered ? cColor : 'var(--cl-muted)',
                          }}
                        >
                          {subCovered}/{sub.listedCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeL2 && l3Children.length > 0 && (
            <div className="cl-inset-well cl-subseg-panel is-l3">
              <div className="cl-subseg-head">
                <span className="cl-subseg-title">
                  <span style={{ color: cColor, fontWeight: 600 }}>{activeL2.name}</span> ·
                  三级环节（{l3Children.length}）
                </span>
                {tertiaryFilter && (
                  <button
                    type="button"
                    onClick={() => onTertiaryToggle(null)}
                    className="cl-clear-link"
                    style={{ color: cColor }}
                  >
                    查看全部三级环节
                  </button>
                )}
              </div>
              <div className="cl-subseg-pills">
                {l3Children.map((ter) => {
                  const terActive = tertiaryFilter === ter.name;
                  const terCovered = ter.coveredCount || 0;
                  return (
                    <button
                      key={ter.nodeKey || ter.name}
                      type="button"
                      onClick={() => onTertiaryToggle(ter.name)}
                      className={`cl-btn-spring cl-subseg-pill ${terActive ? 'is-active' : ''}`}
                      style={
                        terActive
                          ? {
                              borderColor: cColor,
                              color: cColor,
                              background: `color-mix(in srgb, ${cColor} 10%, var(--cl-card))`,
                            }
                          : undefined
                      }
                      title={ter.name}
                    >
                      <span className="cl-subseg-pill-name">{ter.name}</span>
                      <span className="cl-num cl-subseg-pill-meta">
                        {(ter.count || 0).toLocaleString()}户
                        {ter.listedCount > 0 ? ` / 上市${ter.listedCount}` : ''}
                      </span>
                      {ter.listedCount > 0 && (
                        <span
                          className="cl-num cl-seg-badge"
                          style={{
                            background: terCovered
                              ? `color-mix(in srgb, ${cColor} 14%, transparent)`
                              : 'var(--cl-inset)',
                            color: terCovered ? cColor : 'var(--cl-muted)',
                          }}
                        >
                          {terCovered}/{ter.listedCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* LAYER 3: HOMEPAGE-ALIGNED LISTED COMPANY ROSTER TABLE */}
        <section className="cl-card-surface cl-table-card">
          <div className="cl-table-toolbar">
            <div>
              <div className="cl-table-title-row">
                <h2 className="cl-display-title cl-section-h2">
                  {aligned.chainName} · 上市企业明细（与主页清单同源）
                </h2>
                <span className="cl-num cl-count-pill cl-pill-neutral">{totalMatched} 户上市</span>
              </div>
              <p className="cl-table-sub">
                首行置顶「行业均值基准」，便于逐户对标 · 点击已入库财报企业进入单户四表深钻
              </p>
            </div>

            <div className="cl-toolbar-actions cl-roster-filters">
              <div className="cl-seg-track" role="tablist" aria-label="财报覆盖状态筛选">
                {[
                  ['all', `全部 (${scopedTotal})`],
                  ['covered', `有财报 (${scopedCoveredCount})`],
                  ['missing', `待补充 (${scopedMissingCount})`],
                ].map(([key, label]) => {
                  const active = reportStatusFilter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onReportStatusFilterChange?.(key)}
                      className={`cl-seg-pill cl-seg-pill-sm ${active ? 'is-active' : ''}`}
                      style={active ? { color: cColor } : undefined}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <input
                type="text"
                value={rosterQuery}
                onChange={(e) => onRosterQueryChange(e.target.value)}
                placeholder="筛选企业 / 代码 / 环节…"
                className="cl-btn-subtle cl-input"
                aria-label="筛选上市企业"
              />
              <select
                value={rosterSort}
                onChange={(e) => onRosterSortChange(e.target.value)}
                className="cl-btn-subtle cl-select"
                aria-label="排序方式"
              >
                {ROSTER_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div
            className="cl-table-scroll cl-scroll"
            style={catalogLoading ? { opacity: 0.72 } : undefined}
          >
            <table
              className={`cl-table ${
                density === 'compact' ? 'cl-density-compact' : 'cl-density-comfort'
              }`}
            >
              <thead>
                <tr>
                  <th className="cl-col-first is-left" style={{ width: '40px' }}>
                    <span className="sr-only">对比</span>
                  </th>
                  <th className="is-left cl-sticky-col" style={{ minWidth: '180px' }}>
                    企业名称 / 环节
                  </th>
                  <th>营业收入(亿)</th>
                  <th>净利润(亿)</th>
                  <th>净利率</th>
                  <th>毛利率</th>
                  <th>总资产(亿)</th>
                  <th>总负债(亿)</th>
                  <th>资产负债率</th>
                  <th>净资产收益率</th>
                  <th>经营现金净流(亿)</th>
                  <th className="cl-col-last">穿透</th>
                </tr>
              </thead>
              <tbody>
                {visibleComps.length === 0 ? (
                  <tr>
                    <td
                      colSpan={12}
                      className="is-center cl-muted-text"
                      style={{ padding: '48px 16px', fontSize: '12px' }}
                    >
                      {catalogLoading ? '正在同步财报附加数据…' : '当前筛选条件下暂无匹配企业'}
                    </td>
                  </tr>
                ) : (
                  <>
                    {/* Row 0: Pinned Industry Average Benchmark */}
                    <tr className="cl-row-key-strong" style={{ fontWeight: 500 }}>
                      <td className="cl-col-first is-left" />
                      <td className="is-left cl-sticky-col">
                        <div
                          className="cl-comp-cell-name"
                          style={{ color: cColor, fontWeight: 600, fontSize: '12px' }}
                        >
                          <span>行业均值基准</span>
                          <span
                            className="cl-num cl-pill-neutral"
                            style={{ fontSize: '10px', padding: '1px 6px', borderRadius: '4px' }}
                          >
                            已覆盖 {allCovered.length}户
                          </span>
                        </div>
                        <div className="cl-comp-seg">2025 年报 · 各指标按有效户数计算</div>
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(benchStats.rev?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(benchStats.np?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtPct(benchStats.nm?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600, color: cColor }}>
                        {fmtPct(benchStats.gm?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(benchStats.ta?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(benchStats.tl?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtPct(benchStats.dr?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600, color: cColor }}>
                        {fmtPct(benchStats.roe?.v25, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(benchStats.ocf?.v25, 2)}
                      </td>
                      <td className="cl-col-last cl-muted-text" style={{ fontSize: '10.5px' }}>
                        基准
                      </td>
                    </tr>

                    {/* Paginated Listed Company Rows */}
                    {visibleComps.map((c) => {
                      const k = c.kpi || {};
                      const hasReport = Boolean(c.hasFinReport && c.reportId);
                      const targetId = c.reportId || c.id;
                      const checked = hasReport && compareIds.includes(targetId);
                      const disabledChk = !hasReport || (!checked && compareIds.length >= 4);
                      return (
                        <tr
                          key={c.id}
                          className={`cl-row-hover cl-roster-row ${hasReport ? '' : 'is-no-report'}`}
                          onClick={() => hasReport && onOpenCompany(targetId)}
                        >
                          <td className="cl-col-first is-left" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabledChk}
                              onChange={() => hasReport && onToggleCompare(targetId)}
                              title={
                                !hasReport
                                  ? '暂无财报数据，暂不可横向对比'
                                  : disabledChk
                                    ? '最多同时对比 4 户企业'
                                    : '加入横向对比'
                              }
                              aria-label={`选择 ${c.name} 加入横向对比`}
                            />
                          </td>
                          <td className="is-left cl-sticky-col">
                            <div className="cl-comp-cell-name">
                              <span style={{ fontWeight: 600 }}>{c.name}</span>
                              {c.stockCode && (
                                <span className="cl-mono cl-comp-code">{c.stockCode}</span>
                              )}
                              {c.identityConflict && (
                                <span
                                  className="cl-pill-neutral cl-missing-badge"
                                  title="名录与财报标识不一致或重复，请核对主档"
                                >
                                  标识待核
                                </span>
                              )}
                              {!hasReport && !c.identityConflict && (
                                <span className="cl-pill-neutral cl-missing-badge">暂无财报</span>
                              )}
                            </div>
                            <div className="cl-comp-seg cl-truncate">{c.segPath || c.seg}</div>
                          </td>
                          <td className="cl-num" style={{ fontWeight: 600 }}>
                            {hasReport ? fmtNum(k.rev25, 2) : '—'}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 500 }}>
                            {hasReport ? fmtNum(k.np25, 2) : '—'}
                          </td>
                          <td className="cl-num cl-text-sec">
                            {hasReport ? fmtPct(k.nm25, 2) : '—'}
                          </td>
                          <td className="cl-num cl-text-sec">
                            {hasReport ? fmtPct(k.gm25, 2) : '—'}
                          </td>
                          <td className="cl-num cl-text-sec">
                            {hasReport ? fmtNum(k.ta25, 2) : '—'}
                          </td>
                          <td className="cl-num cl-muted-text">
                            {hasReport ? fmtNum(k.tl25, 2) : '—'}
                          </td>
                          <td className="cl-num cl-muted-text">
                            {hasReport ? fmtPct(k.dr25, 2) : '—'}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 500 }}>
                            {hasReport ? fmtPct(k.roe25, 2) : '—'}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 500 }}>
                            {hasReport ? fmtNum(k.ocf25, 2) : '—'}
                          </td>
                          <td className="cl-col-last" onClick={(e) => e.stopPropagation()}>
                            {hasReport ? (
                              <button
                                type="button"
                                onClick={() => onOpenCompany(targetId, 'bs')}
                                className="cl-btn-spring cl-drill-btn"
                                style={{ color: cColor }}
                              >
                                <span>穿透</span>
                                <span className="cl-opt-arrow">→</span>
                              </button>
                            ) : (
                              <span className="cl-muted-text" style={{ fontSize: '11px' }}>
                                待导入
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </>
                )}
              </tbody>
            </table>
          </div>

          {totalMatched > 0 && (
            <div className="cl-pager">
              <span className="cl-num">
                第 {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, totalMatched)}{' '}
                户，共 {totalMatched} 户（第 {safePage} / {totalPages} 页）
              </span>
              <div className="cl-pager-btns">
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="cl-btn-subtle cl-select cl-pager-select"
                  aria-label="每页条数"
                >
                  {PAGE_SIZE_OPTIONS.map((sz) => (
                    <option key={sz} value={sz}>
                      每页 {sz} 户
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => goToPage(safePage - 1)}
                  className="cl-btn-spring cl-btn-subtle cl-pager-btn"
                >
                  上一页
                </button>
                <div className="cl-pager-pages" role="navigation" aria-label="页码导航">
                  {pageItems.map((item) =>
                    typeof item === 'number' ? (
                      <button
                        key={item}
                        type="button"
                        onClick={() => goToPage(item)}
                        aria-label={`第 ${item} 页`}
                        aria-current={item === safePage ? 'page' : undefined}
                        className={`cl-btn-spring cl-btn-subtle cl-pager-btn cl-pager-num cl-num ${
                          item === safePage ? 'is-active' : ''
                        }`}
                      >
                        {item}
                      </button>
                    ) : (
                      <span key={item} className="cl-pager-ellipsis" aria-hidden="true">
                        …
                      </span>
                    ),
                  )}
                </div>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => goToPage(safePage + 1)}
                  className="cl-btn-spring cl-btn-subtle cl-pager-btn"
                >
                  下一页
                </button>
                <form className="cl-pager-jump" onSubmit={handleJumpSubmit}>
                  <span className="cl-pager-jump-lbl">跳至</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={jumpPage}
                    onChange={(e) => setJumpPage(e.target.value.replace(/\D/g, ''))}
                    placeholder={String(safePage)}
                    disabled={totalPages <= 1}
                    aria-label="跳转页码"
                    className="cl-btn-subtle cl-pager-jump-input cl-num"
                  />
                  <span className="cl-pager-jump-lbl">页</span>
                  <button
                    type="submit"
                    disabled={totalPages <= 1 || !jumpPage.trim()}
                    className="cl-btn-spring cl-btn-subtle cl-pager-btn cl-pager-jump-btn"
                  >
                    跳转
                  </button>
                </form>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
