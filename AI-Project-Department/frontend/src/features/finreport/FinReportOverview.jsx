import { useEffect, useState } from 'react';
import {
  OVERVIEW_SPEC,
  ROSTER_SORT_OPTIONS,
  fmtNum,
  fmtPct,
  getChainColorVar,
} from './finreportModel';
import {
  PAGE_SIZE_OPTIONS,
  useFinReportCompaniesPage,
  useFinReportOverview,
} from './useFinReportData';
import { ChainIcon, DeltaPill, FormulaTip } from './FinReportIcons';

function formatSegPreview(previewNames = [], coveredCount = 0) {
  if (!coveredCount || !previewNames.length) return '待入库';
  if (coveredCount <= 2) return previewNames.join('/');
  return `${previewNames.slice(0, 2).join('/')} 等`;
}

export default function FinReportOverview({
  meta,
  chain,
  overviewAgg,
  onOverviewAggChange,
  segmentFilter,
  onSegmentToggle,
  subSegmentFilter,
  onSubSegmentToggle,
  includeCrossChain,
  onToggleIncludeCross,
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

  // 切换产业链、一级/二级环节、跨链、搜索或排序时重置回第 1 页
  useEffect(() => {
    setPage(1);
  }, [
    chain,
    segmentFilter,
    subSegmentFilter,
    includeCrossChain,
    rosterQuery,
    rosterSort,
    pageSize,
  ]);

  const chains = meta.chains || {};
  const ch = chains[chain] || chains['集成电路'] || Object.values(chains)[0];
  const cColor = getChainColorVar(chain);

  const { overview, loading: overviewLoading } = useFinReportOverview({
    chain,
    agg: overviewAgg,
    segment: segmentFilter,
    subSegment: subSegmentFilter,
    includeCross: includeCrossChain,
    enabled: Boolean(ch),
  });

  const { pageData, loading: pageLoading } = useFinReportCompaniesPage({
    chain,
    segment: segmentFilter,
    subSegment: subSegmentFilter,
    includeCross: includeCrossChain,
    query: rosterQuery,
    sort: rosterSort,
    page,
    pageSize,
    enabled: Boolean(ch),
  });

  if (!ch) return null;

  const stats = overview?.metrics || {};
  const bench = overview?.benchmarkAvg || {};
  const sampleCount = overview?.sampleCount ?? ch.listedCovered ?? 0;
  const totalChainCount = overview?.totalChainCount ?? ch.listedCovered ?? 0;
  const crossAvailCount = overview?.crossChainAvailableCount ?? ch.crossAvailable ?? 0;
  const segments = overview?.segments?.length ? overview.segments : ch.segments || [];

  const visibleComps = pageData.items || [];
  const totalMatched = pageData.total ?? 0;
  const safePage = pageData.page || page;
  const totalPages = pageData.totalPages || 1;

  const aggLabel =
    overviewAgg === 'avg' ? '行业均值' : overviewAgg === 'med' ? '行业中位数' : '全链合计/整体法';

  const tier1 = OVERVIEW_SPEC.filter((x) => x.tier === 1);
  const tier2 = OVERVIEW_SPEC.filter((x) => x.tier === 2);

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
          <FormulaTip formula={spec.formula} align="right" />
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
        {/* LAYER 1: SINGLE HERO STAGE · 9 EXACT SPEC INDICATORS (SQL PUSHDOWN) */}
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
                  {ch.en}
                </span>
                <span className="cl-num cl-muted-text" style={{ fontSize: '11px' }}>
                  · 最近一期完整年报 2025 · 范围：全链上市企业（当前样本 {sampleCount} 户 / 规划 ~
                  {ch.listedEst} 户）
                </span>
              </div>
              <h1 className="cl-display-hero cl-hero-h1">{ch.name} · 核心财务总览</h1>
              <p className="cl-hero-tagline">{ch.tagline}。</p>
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

              {crossAvailCount > 0 && (
                <label className="cl-btn-spring cl-btn-subtle cl-check-pill">
                  <input
                    type="checkbox"
                    checked={includeCrossChain}
                    onChange={onToggleIncludeCross}
                  />
                  <span>含跨链协入 (+{crossAvailCount})</span>
                </label>
              )}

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
          <div className="cl-metrics-wrap" style={overviewLoading ? { opacity: 0.72 } : undefined}>
            <div className="cl-metrics-bar">
              <span className="cl-text-sec" style={{ fontWeight: 500 }}>
                当前展示口径：<strong style={{ color: cColor }}>{aggLabel}</strong>
                （2025 完整年报 · 悬停 <span className="cl-mono">?</span> 查看指标公式）
              </span>
              <span className="cl-num">在链总清单 {ch.poolTotal.toLocaleString()} 户</span>
            </div>

            <div className="cl-bento-tier1">{tier1.map((s) => renderMetricWell(s, true))}</div>
            <div className="cl-bento-tier2">{tier2.map((s) => renderMetricWell(s, false))}</div>
          </div>
        </section>

        {/* LAYER 2: HOMEPAGE-ALIGNED L1 + L2 CHAIN SEGMENT SKELETON */}
        <section className="cl-seg-section">
          <div className="cl-section-head">
            <div className="cl-section-head-left">
              <h2 className="cl-display-title cl-section-h2">
                {ch.short} · 一级 / 二级产业环节骨架
              </h2>
              <span className="cl-section-sub">
                与产业链主页同源（{segments.length} 个一级 /{' '}
                {segments.reduce((acc, s) => acc + (s.children?.length || 0), 0)} 个二级环节）·
                点击联动重算上方 9 项指标与下方名录
              </span>
            </div>
            {segmentFilter && (
              <button
                type="button"
                onClick={() => onSegmentToggle(null)}
                className="cl-clear-link"
                style={{ color: cColor }}
              >
                清除筛选「{segmentFilter}
                {subSegmentFilter ? ` / ${subSegmentFilter}` : ''}」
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
                        background: cColor,
                        opacity: hasSample || active ? 1 : 0.35,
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
                    {hasSample && (
                      <span
                        className="cl-num cl-seg-badge"
                        style={{
                          background: `color-mix(in srgb, ${cColor} 12%, transparent)`,
                          color: cColor,
                        }}
                      >
                        {covered}
                      </span>
                    )}
                  </div>
                  <div className="cl-seg-card-bot">
                    <span className="cl-num cl-seg-pool">
                      {seg.count.toLocaleString()} 户
                      {seg.listedCount > 0 ? ` · 上市 ${seg.listedCount}` : ''}
                      {subCount > 0 ? ` · ${subCount}子链` : ''}
                    </span>
                    <span className={`cl-seg-preview cl-truncate ${hasSample ? '' : 'is-empty'}`}>
                      {formatSegPreview(seg.previewNames, covered)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {(() => {
            const activeL1 = segmentFilter ? segments.find((s) => s.name === segmentFilter) : null;
            const l2Children = activeL1?.children || [];
            if (!activeL1 || !l2Children.length) return null;
            return (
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
                        title={sub.note || sub.name}
                      >
                        <span className="cl-subseg-pill-name">{sub.name}</span>
                        <span className="cl-num cl-subseg-pill-meta">
                          {sub.count.toLocaleString()}户
                          {sub.listedCount > 0 ? ` / 上市${sub.listedCount}` : ''}
                        </span>
                        {subCovered > 0 && (
                          <span
                            className="cl-num cl-seg-badge"
                            style={{
                              background: `color-mix(in srgb, ${cColor} 14%, transparent)`,
                              color: cColor,
                            }}
                          >
                            {subCovered}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </section>

        {/* LAYER 3: SERVER-SIDE PAGINATED ROSTER TABLE */}
        <section className="cl-card-surface cl-table-card">
          <div className="cl-table-toolbar">
            <div>
              <div className="cl-table-title-row">
                <h2 className="cl-display-title cl-section-h2">
                  {ch.name} · 上市企业明细（与总览 9 项指标同口径）
                </h2>
                <span className="cl-num cl-count-pill cl-pill-neutral">{totalMatched} 户样本</span>
              </div>
              <p className="cl-table-sub">
                首行置顶「行业均值基准」，便于逐户对标 · 点击任意行进入单户四表深钻
              </p>
            </div>

            <div className="cl-toolbar-actions">
              <input
                type="text"
                value={rosterQuery}
                onChange={(e) => onRosterQueryChange(e.target.value)}
                placeholder="筛选简称 / 代码 / 环节…"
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
            style={pageLoading ? { opacity: 0.72 } : undefined}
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
                      {pageLoading ? '正在查询数据库…' : '当前筛选条件下暂无已入库财报样本'}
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
                            {totalChainCount}户
                          </span>
                        </div>
                        <div className="cl-comp-seg">全链 2025年报算术均值</div>
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(bench.rev, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(bench.np, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtPct(bench.nm, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600, color: cColor }}>
                        {fmtPct(bench.gm, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(bench.ta, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(bench.tl, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtPct(bench.dr, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600, color: cColor }}>
                        {fmtPct(bench.roe, 2)}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {fmtNum(bench.ocf, 2)}
                      </td>
                      <td className="cl-col-last cl-muted-text" style={{ fontSize: '10.5px' }}>
                        基准
                      </td>
                    </tr>

                    {/* Server-Paginated Company Rows */}
                    {visibleComps.map((c) => {
                      const k = c.kpi || {};
                      const checked = compareIds.includes(c.id);
                      const disabledChk = !checked && compareIds.length >= 4;
                      const rowAccent = getChainColorVar(c.chain);
                      const isCrossEntry = c.chain !== chain;
                      return (
                        <tr
                          key={c.id}
                          className="cl-row-hover cl-roster-row"
                          onClick={() => onOpenCompany(c.id)}
                        >
                          <td className="cl-col-first is-left" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabledChk}
                              onChange={() => onToggleCompare(c.id)}
                              title={disabledChk ? '最多同时对比 4 户企业' : '加入横向对比'}
                              aria-label={`选择 ${c.name} 加入横向对比`}
                            />
                          </td>
                          <td className="is-left cl-sticky-col">
                            <div className="cl-comp-cell-name">
                              <span style={{ fontWeight: 600 }}>{c.name}</span>
                              <span className="cl-mono cl-comp-code">{c.id}</span>
                              {isCrossEntry && (
                                <span className="cl-pill-neutral cl-cross-tag">跨链</span>
                              )}
                            </div>
                            <div className="cl-comp-seg cl-truncate">{c.seg}</div>
                          </td>
                          <td className="cl-num" style={{ fontWeight: 600 }}>
                            {fmtNum(k.rev25, 2)}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 500 }}>
                            {fmtNum(k.np25, 2)}
                          </td>
                          <td className="cl-num cl-text-sec">{fmtPct(k.nm25, 2)}</td>
                          <td className="cl-num cl-text-sec">{fmtPct(k.gm25, 2)}</td>
                          <td className="cl-num cl-text-sec">{fmtNum(k.ta25, 2)}</td>
                          <td className="cl-num cl-muted-text">{fmtNum(k.tl25, 2)}</td>
                          <td className="cl-num cl-muted-text">{fmtPct(k.dr25, 2)}</td>
                          <td className="cl-num" style={{ fontWeight: 500 }}>
                            {fmtPct(k.roe25, 2)}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 500 }}>
                            {fmtNum(k.ocf25, 2)}
                          </td>
                          <td className="cl-col-last" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => onOpenCompany(c.id, 'bs')}
                              className="cl-btn-spring cl-drill-btn"
                              style={{ color: rowAccent }}
                            >
                              <span>穿透</span>
                              <span className="cl-opt-arrow">→</span>
                            </button>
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
                  className="cl-btn-subtle cl-select"
                  aria-label="每页条数"
                  style={{ height: '28px', fontSize: '11.5px', padding: '0 8px' }}
                >
                  {PAGE_SIZE_OPTIONS.map((sz) => (
                    <option key={sz} value={sz}>
                      每页 {sz} 户
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={safePage <= 1 || pageLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="cl-btn-spring cl-btn-subtle cl-pager-btn"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages || pageLoading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="cl-btn-spring cl-btn-subtle cl-pager-btn"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
