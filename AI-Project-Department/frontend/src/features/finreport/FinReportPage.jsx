import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CHAIN_KEYS,
  CHAIN_PILL_CLS,
  SHEET_TABS,
  buildAtlasAlignedFinReport,
  filterAtlasFinCompanies,
  fmtNum,
  fmtPct,
  getChainColorVar,
  mapHostIndustryToChain,
} from './finreportModel';
import {
  useFinReportCatalog,
  useFinReportCompany,
  useFinReportSearch,
  useFinReportStatementAverages,
} from './useFinReportData';
import { ChainIcon, DeltaPill } from './FinReportIcons';
import FinReportOverview from './FinReportOverview';
import { SheetBS, SheetCF, SheetIS, SheetRev } from './FinReportTables';
import { CommandPaletteModal, PeerCompareModal } from './FinReportModals';
import './finreport.css';

const RAIL_LIMIT = 50;
const SUPPORTED_HOST_LABELS = ['集成电路', '储能产业', '算力产业'];

function MiniStatChip({ label, value, delta, isPP }) {
  return (
    <div className="cl-inset-well cl-mini-chip">
      <div className="cl-mini-chip-lbl">{label}</div>
      <div className="cl-mini-chip-val-row">
        <span className="cl-num cl-mini-chip-val cl-nowrap-val">{value}</span>
        <DeltaPill value={delta} isPP={isPP} />
      </div>
    </div>
  );
}

export default function FinReportPage({ selectedIndustry, atlas, finReportVersion = 0 }) {
  // Directly bound to the host top-right 「当前产业链」 selector
  const hostChain = mapHostIndustryToChain(selectedIndustry);

  // 财报数据库作为「附加数据」加载：严格按当前产业链拉取，不阻塞主页骨架与上市企业清单展示
  const {
    catalog,
    loading: catalogLoading,
    error: catalogError,
    reload: reloadCatalog,
  } = useFinReportCatalog(Boolean(hostChain), hostChain || '', finReportVersion);

  const [view, setView] = useState('overview'); // 'overview' | 'company'
  const [overviewAgg, setOverviewAgg] = useState('avg');
  const [segmentFilter, setSegmentFilter] = useState(null);
  const [subSegmentFilter, setSubSegmentFilter] = useState(null);
  const [tertiaryFilter, setTertiaryFilter] = useState(null);
  const [reportStatusFilter, setReportStatusFilter] = useState('all'); // 'all' | 'covered' | 'missing'
  const [rosterQuery, setRosterQuery] = useState('');
  const [rosterSort, setRosterSort] = useState('rev25_desc');

  const [compareIds, setCompareIds] = useState([]);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [showCmdPalette, setShowCmdPalette] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');

  const [companyId, setCompanyId] = useState('');
  const [sheet, setSheet] = useState('bs');
  const [railOpen, setRailOpen] = useState(true);
  const [railScope, setRailScope] = useState('chain'); // 'chain' | 'all'
  const [railQuery, setRailQuery] = useState('');

  const mainScrollRef = useRef(null);

  // Reset sub-filters & return to overview whenever the host top-right industry selector changes
  const prevHostIndustry = useRef(selectedIndustry);
  useEffect(() => {
    if (selectedIndustry !== prevHostIndustry.current) {
      prevHostIndustry.current = selectedIndustry;
      setView('overview');
      setSegmentFilter(null);
      setSubSegmentFilter(null);
      setTertiaryFilter(null);
      setReportStatusFilter('all');
      setRosterQuery('');
      setCompareIds([]);
    }
  }, [selectedIndustry]);

  // Global keyboard shortcuts: ⌘K / Ctrl+K & Escape
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCmdPalette((prev) => {
          if (!prev) setCmdQuery('');
          return !prev;
        });
      } else if (e.key === 'Escape') {
        setShowCmdPalette(false);
        setShowCompareModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const chains = useMemo(() => catalog?.chains || {}, [catalog]);

  // 以主页导入/加载的骨架与企业清单（筛选上市企业）为权威，将财报附加数据挂载上去
  const aligned = useMemo(() => {
    if (!hostChain) return null;
    return buildAtlasAlignedFinReport({
      atlas,
      selectedIndustry,
      finreportCompanies: catalog?.companies || [],
      chainMeta: chains[hostChain] || null,
    });
  }, [atlas, selectedIndustry, hostChain, catalog, chains]);

  const {
    detail: companyDetail,
    loading: companyLoading,
    error: companyError,
    reload: reloadCompany,
  } = useFinReportCompany(
    companyId,
    view === 'company' && Boolean(hostChain) && Boolean(companyId),
    finReportVersion,
  );

  const alignedActiveEntry = useMemo(
    () => (aligned && companyId ? aligned.companyById.get(companyId) || null : null),
    [aligned, companyId],
  );

  const activeChainKey =
    view === 'company' && !alignedActiveEntry && companyDetail?.chain
      ? companyDetail.chain
      : hostChain || '集成电路';
  const activeColor = getChainColorVar(activeChainKey);

  // 「全库」快切走服务端 FTS5 检索；「本链」直接读取主页对齐的上市企业清单
  const { items: allDbRailItems, total: allDbRailTotal } = useFinReportSearch({
    query: railQuery,
    chain: '',
    limit: RAIL_LIMIT,
    enabled: view === 'company' && railOpen && railScope === 'all' && Boolean(hostChain),
  });

  const goOverview = useCallback(() => {
    setView('overview');
  }, []);

  const openCompany = useCallback((id, targetSheet) => {
    if (!id) return;
    setCompanyId(id);
    setView('company');
    if (targetSheet) setSheet(targetSheet);
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Preserves active sheet when switching companies via left rail or ← / → peer buttons
  const switchCompanyKeepSheet = useCallback((id) => {
    if (!id) return;
    setCompanyId(id);
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const toggleCompare = useCallback((id) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  }, []);

  const chainCoveredOrdered = useMemo(() => {
    if (!aligned) return [];
    return filterAtlasFinCompanies(aligned.companies, {
      reportStatus: 'covered',
      sort: rosterSort,
    });
  }, [aligned, rosterSort]);

  // 传递企业主键，证券代码只负责展示与按代码查找。全库切换到链外企业时取其所属链。
  const chainCompanyIds = useMemo(
    () =>
      alignedActiveEntry
        ? chainCoveredOrdered.map((item) => item.companyId).filter(Number.isSafeInteger)
        : null,
    [alignedActiveEntry, chainCoveredOrdered],
  );

  const { averages: statementAverages } = useFinReportStatementAverages({
    companyIds: chainCompanyIds,
    chain: activeChainKey,
    year: 2025,
    enabled: view === 'company' && Boolean(hostChain && companyDetail && catalog),
    refreshVersion: finReportVersion,
  });

  const railGroups = useMemo(() => {
    if (railScope === 'chain') {
      if (!aligned) return [];
      const matched = filterAtlasFinCompanies(aligned.companies, {
        query: railQuery,
        sort: rosterSort,
      });
      return [
        {
          chainKey: hostChain || activeChainKey,
          chainName: aligned.chainName,
          total: matched.length,
          items: matched.slice(0, RAIL_LIMIT),
        },
      ].filter((g) => g.items.length > 0);
    }

    return CHAIN_KEYS.map((chKey) => {
      const items = allDbRailItems.filter((x) => x.chain === chKey);
      const total = railQuery.trim() ? items.length : chains[chKey]?.listedCovered || items.length;
      return {
        chainKey: chKey,
        chainName: chains[chKey]?.name || `${chKey}产业链`,
        total,
        items,
      };
    }).filter((g) => g.items.length > 0);
  }, [
    railScope,
    aligned,
    railQuery,
    rosterSort,
    hostChain,
    activeChainKey,
    allDbRailItems,
    chains,
  ]);

  // 同链上下户切换优先按主页对齐清单中有财报的企业顺序切换
  const { prevCompany, nextCompany } = useMemo(() => {
    if (alignedActiveEntry && chainCoveredOrdered.length > 0) {
      const idx = chainCoveredOrdered.findIndex(
        (item) => item.reportId === companyId || item.id === companyId,
      );
      if (idx >= 0) {
        return {
          prevCompany:
            idx > 0
              ? {
                  id: chainCoveredOrdered[idx - 1].reportId,
                  name: chainCoveredOrdered[idx - 1].name,
                }
              : null,
          nextCompany:
            idx < chainCoveredOrdered.length - 1
              ? {
                  id: chainCoveredOrdered[idx + 1].reportId,
                  name: chainCoveredOrdered[idx + 1].name,
                }
              : null,
        };
      }
    }
    return {
      prevCompany: companyDetail?.prevCompany || null,
      nextCompany: companyDetail?.nextCompany || null,
    };
  }, [alignedActiveEntry, chainCoveredOrdered, companyId, companyDetail]);

  // Unsupported / planned industry notice
  if (!hostChain) {
    return (
      <div className="cl-root" data-theme="light" data-cn-color="true" data-chain="集成电路">
        <div className="cl-overview-scroll">
          <main className="cl-overview-container cl-animate-view">
            <section className="cl-card-surface cl-empty-chain-card">
              <h2 className="cl-display-title" style={{ fontSize: '18px', fontWeight: 600 }}>
                产业链财报分析
              </h2>
              <p className="cl-text-sec" style={{ marginTop: '8px', fontSize: '13px' }}>
                财报分析模块当前已完成
                {SUPPORTED_HOST_LABELS.map((name) => `「${name}」`).join('')}
                建设，请通过右上角「当前产业链」切换至对应产业后查看总览指标与单户四表深钻。
              </p>
            </section>
          </main>
        </div>
      </div>
    );
  }

  // 主页产业链数据加载中
  if (atlas?.loading) {
    return (
      <div className="cl-root" data-theme="light" data-cn-color="true" data-chain={hostChain}>
        <div className="cl-state-box">
          <div style={{ fontWeight: 600, color: 'var(--cl-fg)' }}>
            正在同步{selectedIndustry}产业链骨架与上市企业清单…
          </div>
          <div style={{ fontSize: '12px' }}>
            财报分析与产业链主页同源，加载完成后将自动挂载财报附加数据
          </div>
        </div>
      </div>
    );
  }

  // 主页尚未导入当前产业链数据（例如上传专属产业未上传企业信息表）
  if (!atlas?.companies?.length || !aligned) {
    return (
      <div className="cl-root" data-theme="light" data-cn-color="true" data-chain={hostChain}>
        <div className="cl-overview-scroll">
          <main className="cl-overview-container cl-animate-view">
            <section className="cl-card-surface cl-empty-chain-card">
              <h2 className="cl-display-title" style={{ fontSize: '18px', fontWeight: 600 }}>
                {selectedIndustry} · 财报分析
              </h2>
              <p className="cl-text-sec" style={{ marginTop: '8px', fontSize: '13px' }}>
                {atlas?.dataWarning ||
                  `${selectedIndustry}暂无主页导入的产业链骨架与企业清单，请先在右上角「管理」上传企业信息表与产业链骨架表后再查看。`}
              </p>
            </section>
          </main>
        </div>
      </div>
    );
  }

  const activeNote =
    companyDetail &&
    {
      bs: companyDetail.bsNote,
      is: companyDetail.isNote,
      cf: companyDetail.cfNote,
      rev: companyDetail.revNote,
    }[sheet];

  const backLabel = `${aligned.chainName}总览`;
  const sameChainCount = aligned.listedTotal;
  const totalDbCount = catalog?.totalCompanies || allDbRailTotal || 0;
  const displaySegPath = alignedActiveEntry?.segPath || companyDetail?.seg || '';
  const displayTier = alignedActiveEntry?.tier || companyDetail?.tier || '上市企业';
  const displayFull = alignedActiveEntry?.full || companyDetail?.full || '';
  const displayRegion = alignedActiveEntry?.region || companyDetail?.region || '';

  return (
    <div className="cl-root" data-theme="light" data-cn-color="true" data-chain={activeChainKey}>
      {/* BODY: MODE A (OVERVIEW) OR MODE B (4-SHEET WORKBENCH) */}
      {view === 'overview' ? (
        <FinReportOverview
          aligned={aligned}
          chain={hostChain}
          catalogLoading={catalogLoading}
          catalogError={catalogError}
          onReloadCatalog={reloadCatalog}
          overviewAgg={overviewAgg}
          onOverviewAggChange={setOverviewAgg}
          segmentFilter={segmentFilter}
          onSegmentToggle={(seg) => {
            setSegmentFilter((prev) => (prev === seg ? null : seg));
            setSubSegmentFilter(null);
            setTertiaryFilter(null);
          }}
          subSegmentFilter={subSegmentFilter}
          onSubSegmentToggle={(subSeg) => {
            setSubSegmentFilter((prev) => (prev === subSeg ? null : subSeg));
            setTertiaryFilter(null);
          }}
          tertiaryFilter={tertiaryFilter}
          onTertiaryToggle={(ter) => setTertiaryFilter((prev) => (prev === ter ? null : ter))}
          reportStatusFilter={reportStatusFilter}
          onReportStatusFilterChange={setReportStatusFilter}
          rosterQuery={rosterQuery}
          onRosterQueryChange={setRosterQuery}
          rosterSort={rosterSort}
          onRosterSortChange={setRosterSort}
          density="comfort"
          compareIds={compareIds}
          onToggleCompare={toggleCompare}
          onOpenCompare={() => setShowCompareModal(true)}
          onOpenCompany={openCompany}
        />
      ) : (
        <div className="cl-workbench">
          {/* Left Recessed Rail */}
          {railOpen && (
            <aside className="cl-rail">
              <div className="cl-rail-head">
                <div className="cl-rail-top">
                  <div className="cl-seg-track">
                    <button
                      type="button"
                      onClick={() => setRailScope('chain')}
                      className={`cl-seg-pill cl-seg-pill-sm ${
                        railScope === 'chain' ? 'is-active' : ''
                      }`}
                      style={{ fontSize: '10.5px', padding: '2px 8px' }}
                    >
                      本链 ({sameChainCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setRailScope('all')}
                      className={`cl-seg-pill cl-seg-pill-sm ${
                        railScope === 'all' ? 'is-active' : ''
                      }`}
                      style={{ fontSize: '10.5px', padding: '2px 8px' }}
                    >
                      全库 ({totalDbCount})
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRailOpen(false)}
                    className="cl-rail-collapse-btn"
                  >
                    收起
                  </button>
                </div>

                <input
                  type="text"
                  value={railQuery}
                  onChange={(e) => setRailQuery(e.target.value)}
                  placeholder="搜索本链上市企业 / 代码 / 环节…"
                  className="cl-rail-search"
                />
              </div>

              <div className="cl-rail-list cl-scroll">
                {railGroups.map((grp) => {
                  const gc = getChainColorVar(grp.chainKey);
                  return (
                    <div key={grp.chainKey}>
                      <div className="cl-rail-group-head" style={{ color: gc }}>
                        <span className="cl-rail-group-title">
                          <ChainIcon chain={grp.chainKey} size={13} />
                          <span>{grp.chainName}</span>
                        </span>
                        <span className="cl-num" style={{ opacity: 0.7 }}>
                          {grp.total}
                        </span>
                      </div>

                      <div className="cl-rail-items">
                        {grp.items.map((item) => {
                          const targetId = item.reportId || item.id;
                          const hasReport = item.hasFinReport !== false;
                          const active = hasReport && targetId === companyId;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              disabled={!hasReport}
                              onClick={() => hasReport && switchCompanyKeepSheet(targetId)}
                              className={`cl-btn-spring cl-rail-item ${active ? 'is-active' : ''} ${
                                hasReport ? '' : 'is-no-report'
                              }`}
                              style={
                                active
                                  ? {
                                      boxShadow: `var(--cl-shadow-pill), inset 2.5px 0 0 ${gc}`,
                                    }
                                  : undefined
                              }
                              title={
                                hasReport
                                  ? `${item.full || item.name}`
                                  : `${item.full || item.name}（暂无财报数据）`
                              }
                            >
                              <div className="cl-rail-item-top">
                                <span
                                  className="cl-rail-item-name cl-truncate"
                                  style={active ? { color: gc } : undefined}
                                >
                                  {item.name}
                                </span>
                                <span className="cl-mono cl-rail-item-code">
                                  {item.stockCode || '—'}
                                </span>
                              </div>
                              <div className="cl-rail-item-bot">
                                <span className="cl-truncate">{item.segPath || item.seg}</span>
                                <span
                                  className="cl-num cl-text-sec cl-nowrap-val"
                                  style={{ fontWeight: 500 }}
                                >
                                  {hasReport ? `${fmtNum(item.kpi?.rev25, 0)}亿` : '暂无财报'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                        {grp.total > grp.items.length && (
                          <div
                            className="cl-muted-text"
                            style={{ fontSize: '10.5px', textAlign: 'center', padding: '6px 8px' }}
                          >
                            已展示前 {grp.items.length} 户，输入关键词检索其余{' '}
                            {grp.total - grp.items.length} 户
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </aside>
          )}

          {/* Main 4-Sheet Scroll Workspace */}
          <div ref={mainScrollRef} className="cl-main-scroll cl-scroll">
            {companyDetail && (
              <div className="cl-entity-header">
                <div className="cl-entity-crumb-bar">
                  <div className="cl-entity-crumb-left">
                    {!railOpen && (
                      <button
                        type="button"
                        onClick={() => setRailOpen(true)}
                        className="cl-btn-subtle cl-peer-nav-btn"
                        style={{ color: 'var(--cl-fg)' }}
                      >
                        展开户池
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={goOverview}
                      className="cl-back-btn"
                      style={{ color: activeColor }}
                    >
                      ← {backLabel}
                    </button>
                    <span style={{ opacity: 0.35 }}>/</span>
                    <span>{displaySegPath}</span>
                  </div>

                  <div className="cl-entity-crumb-right">
                    {prevCompany && (
                      <button
                        type="button"
                        onClick={() => switchCompanyKeepSheet(prevCompany.id)}
                        className="cl-btn-spring cl-btn-subtle cl-peer-nav-btn"
                      >
                        ← {prevCompany.name}
                      </button>
                    )}
                    {nextCompany && (
                      <button
                        type="button"
                        onClick={() => switchCompanyKeepSheet(nextCompany.id)}
                        className="cl-btn-spring cl-btn-subtle cl-peer-nav-btn"
                      >
                        {nextCompany.name} →
                      </button>
                    )}
                  </div>
                </div>

                <div className="cl-entity-main-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="cl-entity-badges">
                      <h1 className="cl-display-title cl-entity-name">{companyDetail.name}</h1>
                      <span className="cl-mono cl-inset-well cl-code-chip">
                        {companyDetail.stockCode || '代码待核'}
                      </span>
                      <span
                        className={`cl-entity-pill ${
                          CHAIN_PILL_CLS[activeChainKey] || 'cl-pill-neutral'
                        }`}
                      >
                        <ChainIcon chain={activeChainKey} size={13} />
                        <span>
                          {activeChainKey} · {displaySegPath}
                        </span>
                      </span>
                      <span className="cl-entity-pill cl-pill-neutral">{displayTier}</span>
                      {(companyDetail.cross || []).slice(0, 2).map((tag) => (
                        <span key={tag} className="cl-entity-pill cl-pill-neutral">
                          跨链：{tag}
                        </span>
                      ))}
                    </div>
                    <div className="cl-entity-sub">
                      {[displayFull, companyDetail.board, displayRegion]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>

                  {/* 4 Borderless Tonal Headline Stat Chips */}
                  <div className="cl-mini-chips">
                    <MiniStatChip
                      label="25年营收"
                      value={`${fmtNum(companyDetail.kpi?.rev25, 1)}亿`}
                      delta={companyDetail.kpi?.revYoy}
                      isPP={false}
                    />
                    <MiniStatChip
                      label="25年归母净利"
                      value={`${fmtNum(companyDetail.kpi?.parentNp25, 1)}亿`}
                      delta={companyDetail.kpi?.parentNpYoy}
                      isPP={false}
                    />
                    <MiniStatChip
                      label="综合毛利率"
                      value={fmtPct(companyDetail.kpi?.gm25, 1)}
                      delta={companyDetail.kpi?.gmChg}
                      isPP
                    />
                    <MiniStatChip
                      label="归母 ROE"
                      value={fmtPct(companyDetail.kpi?.parentRoe25, 1)}
                      delta={companyDetail.kpi?.parentRoeChg}
                      isPP
                    />
                  </div>
                </div>

                {/* 4-Sheet Tab Strip */}
                <div className="cl-sheet-tabs cl-scroll" role="tablist">
                  {SHEET_TABS.map((t) => {
                    const active = sheet === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSheet(t.id)}
                        className={`cl-btn-spring cl-sheet-tab ${active ? 'is-active' : ''}`}
                      >
                        <span className="cl-mono cl-sheet-tab-num">{t.num}</span>
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Sheet Body */}
            <div className="cl-sheet-container cl-animate-view" key={`${companyId}-${sheet}`}>
              {companyLoading && !companyDetail ? (
                <div className="cl-state-box">
                  <div style={{ fontWeight: 500, color: 'var(--cl-fg)' }}>
                    正在加载 {companyId} 四表明细…
                  </div>
                </div>
              ) : companyError ? (
                <div className="cl-state-box">
                  <div style={{ color: 'var(--cl-error)', fontWeight: 500 }}>{companyError}</div>
                  <button
                    type="button"
                    onClick={reloadCompany}
                    className="cl-btn-subtle cl-util-btn"
                  >
                    重新加载
                  </button>
                </div>
              ) : companyDetail && catalog?.schema ? (
                <>
                  {activeNote && (
                    <div className="cl-inset-well cl-note-strip">
                      <span className="cl-note-dot" style={{ background: activeColor }} />
                      <span>
                        <strong style={{ fontWeight: 500, color: 'var(--cl-fg)' }}>
                          披露口径：
                        </strong>
                        {activeNote}
                      </span>
                    </div>
                  )}

                  {sheet === 'bs' && (
                    <SheetBS
                      company={companyDetail}
                      schema={catalog.schema}
                      industryAvg={statementAverages}
                      density="comfort"
                    />
                  )}
                  {sheet === 'is' && (
                    <SheetIS
                      company={companyDetail}
                      schema={catalog.schema}
                      industryAvg={statementAverages}
                      density="comfort"
                    />
                  )}
                  {sheet === 'cf' && (
                    <SheetCF
                      company={companyDetail}
                      schema={catalog.schema}
                      industryAvg={statementAverages}
                      density="comfort"
                    />
                  )}
                  {sheet === 'rev' && <SheetRev company={companyDetail} density="comfort" />}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* FROSTED MODALS (Aligned Search & Batch Compare) */}
      <CommandPaletteModal
        open={showCmdPalette}
        query={cmdQuery}
        onQueryChange={setCmdQuery}
        alignedCompanies={aligned.companies}
        onClose={() => setShowCmdPalette(false)}
        onOpenCompany={openCompany}
      />
      <PeerCompareModal
        open={showCompareModal}
        compareIds={compareIds}
        alignedCompanies={aligned.companies}
        onClose={() => setShowCompareModal(false)}
        onOpenCompany={openCompany}
      />
    </div>
  );
}
