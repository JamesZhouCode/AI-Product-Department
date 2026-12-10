import { useEffect, useMemo, useRef } from 'react';
import {
  CHAIN_PILL_CLS,
  SHEET_TABS,
  filterAtlasFinCompanies,
  fmtNum,
  fmtPct,
  getChainColorVar,
} from './finreportModel';
import { useFinReportCompare, useFinReportSearch } from './useFinReportData';
import { SearchIcon } from './FinReportIcons';

const MAX_CMD_RESULTS = 30;

export function CommandPaletteModal({
  open,
  query,
  onQueryChange,
  alignedCompanies = null,
  onClose,
  onOpenCompany,
}) {
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) {
      const id = setTimeout(() => inputRef.current?.focus(), 20);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [open]);

  const useAligned = Array.isArray(alignedCompanies);

  const alignedMatches = useMemo(() => {
    if (!open || !useAligned) return [];
    return filterAtlasFinCompanies(alignedCompanies, { query, sort: 'rev25_desc' });
  }, [open, useAligned, alignedCompanies, query]);

  const {
    items: serverItems,
    total: serverTotal,
    loading: serverLoading,
  } = useFinReportSearch({
    query,
    limit: MAX_CMD_RESULTS,
    enabled: open && !useAligned,
  });

  if (!open) return null;

  const displayed = useAligned ? alignedMatches.slice(0, MAX_CMD_RESULTS) : serverItems;
  const total = useAligned ? alignedMatches.length : serverTotal;
  const loading = useAligned ? false : serverLoading;

  return (
    <div
      className="cl-modal-backdrop is-top"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="全局企业快捷检索"
    >
      <div className="cl-cmd-modal cl-animate-view" onClick={(e) => e.stopPropagation()}>
        <div className="cl-cmd-head">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="输入企业名称、代码、产业环节，直达单户任意报表…"
            className="cl-cmd-input"
          />
          <button type="button" onClick={onClose} className="cl-btn-subtle cl-mono cl-cmd-esc">
            ESC
          </button>
        </div>

        <div className="cl-cmd-body cl-scroll">
          <div className="cl-micro-caps cl-muted-text" style={{ padding: '6px 12px' }}>
            {loading ? '检索中…' : `匹配上市企业 · ${total} 户`}
            {!loading && total > displayed.length
              ? `（显示前 ${displayed.length} 户，请输入关键词精简）`
              : ''}
          </div>

          {displayed.map((c) => {
            const k = c.kpi || {};
            const hasReport = c.hasFinReport !== false && Boolean(c.reportId || c.id);
            const targetId = c.reportId || c.id;
            return (
              <div
                key={c.id}
                className={`cl-cmd-row cl-row-hover ${hasReport ? '' : 'is-no-report'}`}
              >
                <div
                  className="cl-cmd-row-main"
                  onClick={() => {
                    if (!hasReport) return;
                    onOpenCompany(targetId, 'bs');
                    onClose();
                  }}
                >
                  <div className="cl-comp-cell-name" style={{ flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600, fontSize: '13px' }}>{c.name}</span>
                    <span className="cl-mono cl-muted-text" style={{ fontSize: '11px' }}>
                      {c.stockCode || c.id}
                    </span>
                    <span
                      className={`cl-entity-pill ${CHAIN_PILL_CLS[c.chain] || 'cl-pill-neutral'}`}
                      style={{ fontSize: '10.5px', padding: '1px 8px' }}
                    >
                      {c.chain} · {c.segPath || c.seg}
                    </span>
                    {!hasReport && (
                      <span className="cl-pill-neutral cl-missing-badge">暂无财报</span>
                    )}
                  </div>
                  <div
                    className="cl-num cl-muted-text"
                    style={{ fontSize: '11px', marginTop: '3px' }}
                  >
                    {hasReport
                      ? `25营收 ${fmtNum(k.rev25, 1)}亿 · 毛利率 ${fmtPct(k.gm25, 1)} · ROE ${fmtPct(k.roe25, 1)}`
                      : c.full || '已列入主页上市企业清单，财报数据待补充'}
                  </div>
                </div>

                {hasReport ? (
                  <div className="cl-cmd-jumps">
                    {SHEET_TABS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          onOpenCompany(targetId, t.id);
                          onClose();
                        }}
                        className="cl-btn-spring cl-btn-subtle cl-cmd-jump-btn"
                      >
                        {t.short}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="cl-muted-text" style={{ fontSize: '11px', flexShrink: 0 }}>
                    待补财报
                  </span>
                )}
              </div>
            );
          })}

          {!loading && displayed.length === 0 && (
            <div
              className="cl-muted-text"
              style={{ padding: '40px 16px', textAlign: 'center', fontSize: '12px' }}
            >
              未找到匹配企业
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function PeerCompareModal({
  open,
  compareIds,
  alignedCompanies = null,
  onClose,
  onOpenCompany,
}) {
  const localSelected = useMemo(() => {
    if (!open || !Array.isArray(alignedCompanies) || !compareIds?.length) return [];
    const byId = new Map();
    for (const c of alignedCompanies) {
      byId.set(c.id, c);
      if (c.reportId) byId.set(c.reportId, c);
    }
    return compareIds.map((id) => byId.get(id)).filter(Boolean);
  }, [open, alignedCompanies, compareIds]);

  const needRemote = open && localSelected.length < (compareIds?.length || 0);
  const { items: remoteSelected, loading } = useFinReportCompare({
    ids: compareIds,
    enabled: needRemote,
  });

  const selected = needRemote ? remoteSelected : localSelected;

  if (!open) return null;
  if (!loading && selected.length === 0) return null;

  const rows = [
    {
      label: '所属链条 / 环节',
      render: (c) => (
        <span
          className={`cl-entity-pill ${CHAIN_PILL_CLS[c.chain] || 'cl-pill-neutral'}`}
          style={{ fontSize: '11px' }}
        >
          {c.chain} · {c.segPath || c.seg}
        </span>
      ),
    },
    { label: '01 营业收入（亿元）', render: (c) => fmtNum(c.kpi?.rev25, 2) },
    { label: '02 净利润（亿元）', render: (c) => fmtNum(c.kpi?.np25, 2) },
    { label: '03 净利率', render: (c) => fmtPct(c.kpi?.nm25, 2) },
    { label: '04 毛利率', render: (c) => fmtPct(c.kpi?.gm25, 2) },
    { label: '05 总资产（亿元）', render: (c) => fmtNum(c.kpi?.ta25, 2) },
    { label: '06 总负债（亿元）', render: (c) => fmtNum(c.kpi?.tl25, 2) },
    { label: '07 资产负债率', render: (c) => fmtPct(c.kpi?.dr25, 2) },
    { label: '08 净资产收益率', render: (c) => fmtPct(c.kpi?.roe25, 2) },
    { label: '09 经营活动现金净流量（亿元）', render: (c) => fmtNum(c.kpi?.ocf25, 2) },
    { label: '核心经营利润（亿元）', render: (c) => fmtNum(c.kpi?.coreOp25, 2) },
    { label: '研发费用率', render: (c) => fmtPct(c.kpi?.rdRate25, 2) },
    {
      label: '总资产周转率',
      render: (c) =>
        c.kpi?.assetTurnover25 != null ? `${fmtNum(c.kpi.assetTurnover25, 2)}x` : '—',
    },
    {
      label: '利润现金含量',
      render: (c) => (c.kpi?.cashCov25 != null ? `${fmtNum(c.kpi.cashCov25, 2)}x` : '—'),
    },
  ];

  return (
    <div
      className="cl-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="同业与跨链核心指标横向对比"
    >
      <div className="cl-compare-modal cl-animate-view" onClick={(e) => e.stopPropagation()}>
        <div className="cl-compare-head">
          <div>
            <div className="cl-micro-caps cl-muted-text">PEER BENCHMARKING · 2025</div>
            <h3
              className="cl-display-title"
              style={{ fontSize: '16px', fontWeight: 600, marginTop: '2px' }}
            >
              同业 / 跨链核心指标横向对比
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cl-btn-spring cl-btn-subtle cl-compare-close"
          >
            关闭
          </button>
        </div>

        <div className="cl-table-scroll cl-scroll">
          {loading && selected.length === 0 ? (
            <div
              className="cl-muted-text"
              style={{ padding: '48px 16px', textAlign: 'center', fontSize: '12px' }}
            >
              正在加载横向对比数据…
            </div>
          ) : (
            <table className="cl-table cl-density-comfort">
              <thead>
                <tr>
                  <th className="cl-col-first is-left">对比指标</th>
                  {selected.map((c, idx) => (
                    <th
                      key={c.id}
                      className={idx === selected.length - 1 ? 'cl-col-last' : undefined}
                      style={{
                        paddingLeft: '16px',
                        paddingRight: idx === selected.length - 1 ? '24px' : '16px',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onOpenCompany(c.reportId || c.id, 'bs');
                          onClose();
                        }}
                        className="cl-clear-link"
                        style={{
                          color: getChainColorVar(c.chain),
                          fontWeight: 600,
                          fontSize: '12.5px',
                        }}
                      >
                        {c.name}
                      </button>
                      <div
                        className="cl-mono cl-muted-text"
                        style={{ fontSize: '10px', fontWeight: 400 }}
                      >
                        {c.stockCode || c.id}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className="cl-row-hover">
                    <td className="cl-col-first is-left cl-text-sec" style={{ fontSize: '12px' }}>
                      {row.label}
                    </td>
                    {selected.map((c, idx) => (
                      <td
                        key={c.id}
                        className={`cl-num ${idx === selected.length - 1 ? 'cl-col-last' : ''}`}
                        style={{
                          fontSize: '12px',
                          fontWeight: 500,
                          paddingLeft: '16px',
                          paddingRight: idx === selected.length - 1 ? '24px' : '16px',
                        }}
                      >
                        {row.render(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
