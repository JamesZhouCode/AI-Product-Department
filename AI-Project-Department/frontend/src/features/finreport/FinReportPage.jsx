import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CHAIN_KEYS,
  CHAIN_PILL_CLS,
  SHEET_TABS,
  fmtNum,
  fmtPct,
  getChainColorVar,
  mapHostIndustryToChain,
} from './finreportModel';
import { useFinReportCompany, useFinReportMeta, useFinReportSearch } from './useFinReportData';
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

export default function FinReportPage({ selectedIndustry }) {
  const { meta, loading: metaLoading, error: metaError } = useFinReportMeta();

  // Directly bound to the host top-right 「当前产业链」 selector
  const hostChain = mapHostIndustryToChain(selectedIndustry);

  const [view, setView] = useState('overview'); // 'overview' | 'company'
  const [overviewAgg, setOverviewAgg] = useState('avg');
  const [segmentFilter, setSegmentFilter] = useState(null);
  const [subSegmentFilter, setSubSegmentFilter] = useState(null);
  const [includeCrossChain, setIncludeCrossChain] = useState(false);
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
      setIncludeCrossChain(false);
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

  const chains = useMemo(() => meta?.chains || {}, [meta]);

  const {
    detail: companyDetail,
    loading: companyLoading,
    error: companyError,
    reload: reloadCompany,
  } = useFinReportCompany(
    companyId,
    view === 'company' && Boolean(hostChain) && Boolean(companyId),
  );

  const activeChainKey =
    view === 'company' && companyDetail?.chain ? companyDetail.chain : hostChain || '集成电路';
  const activeColor = getChainColorVar(activeChainKey);

  // 左侧快切栏走服务端 FTS5 检索（严格 LIMIT <= 50，不拉全库）
  const { items: railItems, total: railTotal } = useFinReportSearch({
    query: railQuery,
    chain: railScope === 'chain' ? activeChainKey : '',
    limit: RAIL_LIMIT,
    enabled: view === 'company' && railOpen && Boolean(hostChain),
  });

  const goOverview = useCallback(() => {
    setView('overview');
  }, []);

  const openCompany = useCallback((id, targetSheet) => {
    setCompanyId(id);
    setView('company');
    if (targetSheet) setSheet(targetSheet);
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Preserves active sheet when switching companies via left rail or ← / → peer buttons
  const switchCompanyKeepSheet = useCallback((id) => {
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

  const railGroups = useMemo(() => {
    const scopeChains = railScope === 'chain' ? [activeChainKey] : CHAIN_KEYS;
    return scopeChains
      .map((chKey) => {
        const items = railItems.filter((x) => x.chain === chKey);
        const total =
          railScope === 'chain'
            ? railTotal
            : railQuery.trim()
              ? items.length
              : chains[chKey]?.listedCovered || items.length;
        return {
          chainKey: chKey,
          chainName: chains[chKey]?.name || `${chKey}产业链`,
          total,
          items,
        };
      })
      .filter((g) => g.items.length > 0);
  }, [railItems, railTotal, railScope, railQuery, activeChainKey, chains]);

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

  // Loading / Error Shell
  if (metaLoading) {
    return (
      <div className="cl-root" data-theme="light" data-cn-color="true" data-chain={hostChain}>
        <div className="cl-state-box">
          <div style={{ fontWeight: 600, color: 'var(--cl-fg)' }}>正在加载产业链财报数据…</div>
          <div style={{ fontSize: '12px' }}>
            SQLite 服务端分页 · 支持 2023—2025 年报及 2026 年半年报四表穿透
          </div>
        </div>
      </div>
    );
  }

  if (metaError || !meta) {
    return (
      <div className="cl-root" data-theme="light" data-cn-color="true" data-chain={hostChain}>
        <div className="cl-state-box">
          <div style={{ fontWeight: 600, color: 'var(--cl-error)' }}>财报数据加载异常</div>
          <div style={{ fontSize: '12px' }}>{metaError || '未读取到财报目录'}</div>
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

  const backLabel = `${chains[hostChain]?.name || `${hostChain}产业链`}总览`;
  const sameChainCount = chains[activeChainKey]?.listedCovered || 0;
  const totalDbCount = meta.totalCompanies || 0;
  const prevCompany = companyDetail?.prevCompany || null;
  const nextCompany = companyDetail?.nextCompany || null;

  return (
    <div className="cl-root" data-theme="light" data-cn-color="true" data-chain={activeChainKey}>
      {/* BODY: MODE A (OVERVIEW) OR MODE B (4-SHEET WORKBENCH) */}
      {view === 'overview' ? (
        <FinReportOverview
          meta={meta}
          chain={hostChain}
          overviewAgg={overviewAgg}
          onOverviewAggChange={setOverviewAgg}
          segmentFilter={segmentFilter}
          onSegmentToggle={(seg) => {
            setSegmentFilter((prev) => (prev === seg ? null : seg));
            setSubSegmentFilter(null);
          }}
          subSegmentFilter={subSegmentFilter}
          onSubSegmentToggle={(subSeg) =>
            setSubSegmentFilter((prev) => (prev === subSeg ? null : subSeg))
          }
          includeCrossChain={includeCrossChain}
          onToggleIncludeCross={() => setIncludeCrossChain((v) => !v)}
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
          {/* Left Recessed Rail (248px, FTS5 Server Search) */}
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
                  placeholder="搜索本链企业 / 代码…"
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
                          const active = item.id === companyId;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => switchCompanyKeepSheet(item.id)}
                              className={`cl-btn-spring cl-rail-item ${active ? 'is-active' : ''}`}
                              style={
                                active
                                  ? {
                                      boxShadow: `var(--cl-shadow-pill), inset 2.5px 0 0 ${gc}`,
                                    }
                                  : undefined
                              }
                            >
                              <div className="cl-rail-item-top">
                                <span
                                  className="cl-rail-item-name cl-truncate"
                                  style={active ? { color: gc } : undefined}
                                >
                                  {item.name}
                                </span>
                                <span className="cl-mono cl-rail-item-code">{item.id}</span>
                              </div>
                              <div className="cl-rail-item-bot">
                                <span className="cl-truncate">{item.seg}</span>
                                <span
                                  className="cl-num cl-text-sec cl-nowrap-val"
                                  style={{ fontWeight: 500 }}
                                >
                                  {fmtNum(item.kpi?.rev25, 0)}亿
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
                    <span>{companyDetail.seg}</span>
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
                      <span className="cl-mono cl-inset-well cl-code-chip">{companyDetail.id}</span>
                      <span
                        className={`cl-entity-pill ${
                          CHAIN_PILL_CLS[companyDetail.chain] || 'cl-pill-neutral'
                        }`}
                      >
                        <ChainIcon chain={companyDetail.chain} size={13} />
                        <span>
                          {companyDetail.chain} · {companyDetail.seg}
                        </span>
                      </span>
                      <span className="cl-entity-pill cl-pill-neutral">{companyDetail.tier}</span>
                      {(companyDetail.cross || []).slice(0, 2).map((tag) => (
                        <span key={tag} className="cl-entity-pill cl-pill-neutral">
                          跨链：{tag}
                        </span>
                      ))}
                    </div>
                    <div className="cl-entity-sub">
                      {companyDetail.full} · {companyDetail.board} · {companyDetail.region}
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
              ) : companyDetail ? (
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
                    <SheetBS company={companyDetail} schema={meta.schema} density="comfort" />
                  )}
                  {sheet === 'is' && (
                    <SheetIS company={companyDetail} schema={meta.schema} density="comfort" />
                  )}
                  {sheet === 'cf' && (
                    <SheetCF company={companyDetail} schema={meta.schema} density="comfort" />
                  )}
                  {sheet === 'rev' && <SheetRev company={companyDetail} density="comfort" />}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* FROSTED MODALS (FTS5 Search & Batch Compare) */}
      <CommandPaletteModal
        open={showCmdPalette}
        query={cmdQuery}
        onQueryChange={setCmdQuery}
        onClose={() => setShowCmdPalette(false)}
        onOpenCompany={openCompany}
      />
      <PeerCompareModal
        open={showCompareModal}
        compareIds={compareIds}
        onClose={() => setShowCompareModal(false)}
        onOpenCompany={openCompany}
      />
    </div>
  );
}
