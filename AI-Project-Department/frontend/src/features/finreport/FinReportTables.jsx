import { Fragment, useState } from 'react';
import {
  BS_GROUPS,
  CF_BACKBONE,
  CF_GROUPS,
  CF_SUB_INDENT,
  IS_BACKBONE,
  IS_GROUPS_PARENT,
  IS_STRONG,
  buildRevenueItems,
  describeProductDiff,
  fmtNum,
  fmtPct,
  formatHalfYearLabel,
  formatHalfYearShort,
  getChainColorVar,
  isValidNum,
} from './finreportModel';
import { DeltaPill, IndustryDiffPill } from './FinReportIcons';

// 本部（母公司）口径是否可用：本次导入只落合并报表时，隐藏「本部 / 本部 vs 合并」切换。
function hasParentRows(rows) {
  return Array.isArray(rows) && rows.some((row) => Array.isArray(row) && row.some(isValidNum));
}

const REV_PALETTE = [
  'var(--cl-chart-1)',
  'var(--cl-chart-2)',
  'var(--cl-chart-3)',
  'var(--cl-chart-5)',
  'var(--cl-chart-6)',
  'var(--cl-chart-4)',
];

const YEAR_SLOTS = [
  [0, '2023'],
  [1, '2024'],
  [3, '2025'],
];

function industrySampleTitle(count) {
  return count == null ? undefined : `2025 年同链合并口径 · 本科目有效样本 ${count} 户`;
}

function sumNullable(list) {
  let acc = 0;
  let hasAny = false;
  for (const v of list) {
    if (isValidNum(v)) {
      acc += v;
      hasAny = true;
    }
  }
  return hasAny ? acc : null;
}

/* ==========================================================================
   SHEET 01: 基础报表 - 资产负债表（27项标准行 · 含非流动资产/负债合计与2026H1）
   ========================================================================== */
export function SheetBS({ company, schema, industryAvg = null, density }) {
  const [caliber, setCaliber] = useState('C'); // 'C' | 'P' | 'DIFF'
  const [hideEmpty, setHideEmpty] = useState(true);
  const [collapsed, setCollapsed] = useState({});

  const src = caliber === 'P' ? company.bsP || [] : company.bsC || [];
  const h1ArrC = company.halfYear?.bsC || null;
  const h1ArrP = company.halfYear?.bsP || null;
  const h1Arr = caliber === 'P' ? h1ArrP : h1ArrC;
  const hasHalfYear = Boolean(
    company.halfYear && (h1ArrC?.some(isValidNum) || h1ArrP?.some(isValidNum)),
  );
  const h1Label = formatHalfYearLabel(company.halfYear?.periodCode);
  const h1Short = formatHalfYearShort(company.halfYear?.periodCode);
  const bsAvgArr = caliber === 'C' && industryAvg?.bsSampleCount > 0 ? industryAvg.bsAvg : null;
  const showIndustryAvg = Array.isArray(bsAvgArr);

  const cColor = getChainColorVar(company.chain);
  const showParent = hasParentRows(company.bsP) || hasParentRows(company.halfYear?.bsP);
  const totA25 = src[0]?.[3] || 0;
  const denomA25 = totA25 > 0 ? totA25 : 1;
  const curA25 = src[3]?.[3] || 0;
  const nonCurA25 = isValidNum(src[10]?.[3]) ? src[10][3] : Math.max(0, totA25 - curA25);
  const eq25 = src[1]?.[3] || 0;
  const curL25 = src[16]?.[3] || 0;
  const nonCurL25 = isValidNum(src[21]?.[3]) ? src[21][3] : Math.max(0, totA25 - eq25 - curL25);

  const curAPct = Math.max(0, Math.min(100, (curA25 / denomA25) * 100));
  const nonCurAPct = Math.max(0, Math.min(100, (nonCurA25 / denomA25) * 100));
  const curLPct = Math.max(0, Math.min(100, (curL25 / denomA25) * 100));
  const nonCurLPct = Math.max(0, Math.min(100, (nonCurL25 / denomA25) * 100));
  const eqPct = Math.max(0, Math.min(100, (eq25 / denomA25) * 100));

  const heroPeriods = hasHalfYear
    ? [
        { key: '2023', label: '2023年', a: src[0]?.[0], e: src[1]?.[0] },
        { key: '2024', label: '2024年', a: src[0]?.[1], e: src[1]?.[1] },
        { key: '2025', label: '2025年', a: src[0]?.[3], e: src[1]?.[3] },
        { key: 'h1', label: h1Short, a: h1Arr?.[0], e: h1Arr?.[1] },
      ]
    : [
        { key: '2023', label: '2023年', a: src[0]?.[0], e: src[1]?.[0] },
        { key: '2024', label: '2024年', a: src[0]?.[1], e: src[1]?.[1] },
        { key: '2025', label: '2025年', a: src[0]?.[3], e: src[1]?.[3] },
      ];
  const maxA = Math.max(...heroPeriods.map((p) => p.a || 0), 1);

  const drChg = src[2]?.[4];
  const drChgTxt = isValidNum(drChg)
    ? `${drChg >= 0 ? '+' : ''}${(drChg * 100).toFixed(2)}pp`
    : '—';

  const toggleGroup = (key) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const colCount = caliber === 'DIFF' ? 6 : (hasHalfYear ? 7 : 6) + (showIndustryAvg ? 2 : 0);

  return (
    <>
      <section className="cl-hero-surface cl-bs-hero">
        <div className="cl-bs-hero-left">
          <div>
            <div className="cl-micro-caps cl-muted-text">
              BALANCE SHEET ARCHITECTURE · {caliber === 'P' ? '本部' : '合并口径'}
            </div>
            <div className="cl-bs-big-row">
              <span className="cl-display-hero cl-num cl-bs-big-val cl-nowrap-val">
                {fmtNum(src[0]?.[3], 1)}
                <span className="cl-metric-unit" style={{ fontSize: '14px' }}>
                  亿元
                </span>
              </span>
              <DeltaPill value={src[0]?.[4]} isPP={false} />
            </div>
            <div className="cl-muted-text" style={{ fontSize: '12px', marginTop: '4px' }}>
              2025 总资产 · 资产负债率{' '}
              <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                {fmtPct(src[2]?.[3], 2)}
              </strong>
              （{drChgTxt}）
              {hasHalfYear && isValidNum(h1Arr?.[0]) && (
                <>
                  {' '}
                  · {h1Short} 总资产{' '}
                  <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                    {fmtNum(h1Arr[0], 1)}亿
                  </strong>
                </>
              )}
            </div>
          </div>

          <div className={hasHalfYear ? 'cl-bs-4y-grid' : 'cl-bs-3y-grid'}>
            {heroPeriods.map((p) => {
              const a = p.a || 0;
              const e = Math.max(0, p.e || 0);
              return (
                <div key={p.key} className="cl-inset-well cl-bs-3y-card">
                  <div className="cl-num cl-muted-text" style={{ fontSize: '10.5px' }}>
                    {p.label}
                  </div>
                  <div
                    className="cl-num cl-nowrap-val"
                    style={{ fontSize: '12px', fontWeight: 600, marginTop: '2px' }}
                  >
                    {fmtNum(p.a, 0)}亿
                  </div>
                  <div className="cl-mini-bar-stack">
                    <div
                      className="cl-mini-bar"
                      style={{
                        width: `${Math.max(12, (a / maxA) * 100).toFixed(0)}%`,
                        background: cColor,
                        opacity: p.key === 'h1' ? 0.65 : 0.85,
                      }}
                    />
                    <div
                      className="cl-mini-bar"
                      style={{
                        width: `${Math.max(8, (e / maxA) * 100).toFixed(0)}%`,
                        background: 'var(--cl-chart-2)',
                        opacity: 0.65,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="cl-bs-hero-right">
          <div>
            <div className="cl-bar-label-row">
              <span className="cl-text-sec">
                资产配置 · 流动资产{' '}
                <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                  {curAPct.toFixed(1)}%
                </strong>{' '}
                ({fmtNum(curA25, 1)}亿)
              </span>
              <span className="cl-muted-text">
                非流动{' '}
                <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                  {nonCurAPct.toFixed(1)}%
                </strong>{' '}
                ({fmtNum(nonCurA25, 1)}亿)
              </span>
            </div>
            <div className="cl-stacked-bar">
              <div style={{ width: `${curAPct.toFixed(1)}%`, background: cColor }} />
              <div
                style={{
                  width: `${nonCurAPct.toFixed(1)}%`,
                  background: 'var(--cl-chart-4)',
                  opacity: 0.45,
                }}
              />
            </div>
          </div>

          <div>
            <div className="cl-bar-label-row">
              <span className="cl-text-sec">
                资金来源 · 流动负债{' '}
                <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                  {curLPct.toFixed(1)}%
                </strong>{' '}
                · 非流动负债{' '}
                <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                  {nonCurLPct.toFixed(1)}%
                </strong>
              </span>
              <span className="cl-muted-text">
                净资产{' '}
                <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                  {eqPct.toFixed(1)}%
                </strong>{' '}
                ({fmtNum(eq25, 1)}亿)
              </span>
            </div>
            <div className="cl-stacked-bar">
              <div
                style={{
                  width: `${curLPct.toFixed(1)}%`,
                  background: 'var(--cl-chart-5)',
                  opacity: 0.82,
                }}
              />
              <div
                style={{
                  width: `${nonCurLPct.toFixed(1)}%`,
                  background: 'var(--cl-chart-3)',
                  opacity: 0.68,
                }}
              />
              <div
                style={{
                  width: `${eqPct.toFixed(1)}%`,
                  background: 'var(--cl-chart-2)',
                  opacity: 0.88,
                }}
              />
            </div>
          </div>

          <div className="cl-inset-well cl-bs-ratios-well">
            <div>
              <span className="cl-muted-text cl-block" style={{ fontSize: '10.5px' }}>
                货币资金占比
              </span>
              <strong className="cl-num cl-block" style={{ marginTop: '2px' }}>
                {totA25 > 0 ? fmtPct((src[4]?.[3] || 0) / totA25, 1) : '—'}
              </strong>
            </div>
            <div>
              <span className="cl-muted-text cl-block" style={{ fontSize: '10.5px' }}>
                应收账款占比
              </span>
              <strong className="cl-num cl-block" style={{ marginTop: '2px' }}>
                {totA25 > 0 ? fmtPct((src[6]?.[3] || 0) / totA25, 1) : '—'}
              </strong>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span className="cl-muted-text cl-block" style={{ fontSize: '10.5px' }}>
                应付账款占比
              </span>
              <strong className="cl-num cl-block" style={{ marginTop: '2px' }}>
                {totA25 > 0 ? fmtPct((src[18]?.[3] || 0) / totA25, 1) : '—'}
              </strong>
            </div>
          </div>
        </div>
      </section>

      <section className="cl-card-surface cl-table-card">
        <div className="cl-table-toolbar">
          <div className="cl-seg-track">
            {[
              ['C', '合并报表'],
              ...(showParent
                ? [
                    ['P', '本部（母公司）'],
                    ['DIFF', '2025 本部 vs 合并对比'],
                  ]
                : []),
            ].map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setCaliber(k)}
                className={`cl-btn-spring cl-seg-pill ${caliber === k ? 'is-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <label
            className="cl-text-sec"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '12px',
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            <input type="checkbox" checked={hideEmpty} onChange={() => setHideEmpty((v) => !v)} />
            <span>隐藏各期均空项</span>
          </label>
        </div>

        <div className="cl-table-scroll cl-scroll">
          <table
            className={`cl-table ${
              density === 'compact' ? 'cl-density-compact' : 'cl-density-comfort'
            }`}
          >
            <thead>
              <tr>
                <th className="cl-col-first is-left cl-sticky-col" style={{ minWidth: '190px' }}>
                  资产负债项目（亿元）
                </th>
                {caliber === 'DIFF' ? (
                  <>
                    <th>2025 合并报表</th>
                    <th>2025 本部</th>
                    <th>本部 / 合并占比</th>
                    <th>合并 − 本部差额</th>
                    <th className="cl-col-last">母子结构观察</th>
                  </>
                ) : (
                  <>
                    <th>2023年</th>
                    <th>2024年</th>
                    <th>24年较23年</th>
                    <th style={{ color: 'var(--cl-fg)', fontWeight: 600 }}>2025年</th>
                    <th className={hasHalfYear || showIndustryAvg ? undefined : 'cl-col-last'}>
                      25年较24年
                    </th>
                    {hasHalfYear && (
                      <th
                        className={showIndustryAvg ? undefined : 'cl-col-last'}
                        style={{ color: cColor, fontWeight: 600 }}
                      >
                        {h1Label}
                      </th>
                    )}
                    {showIndustryAvg && (
                      <>
                        <th
                          style={{ color: cColor, fontWeight: 600 }}
                          title={`同链 ${industryAvg.bsSampleCount} 户有资产负债表，悬停各行查看有效样本数`}
                        >
                          25行业均值
                        </th>
                        <th
                          className="cl-col-last"
                          style={{ color: cColor, fontWeight: 600 }}
                          title="2025年合并口径 − 同链25行业均值（单位：亿元，比率项为百分点 pp）"
                        >
                          与行业均值差
                        </th>
                      </>
                    )}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {BS_GROUPS.map((g) => {
                const isCollapsed = Boolean(collapsed[g.key]);
                return (
                  <Fragment key={g.key}>
                    <tr className="cl-group-hdr-row" onClick={() => toggleGroup(g.key)}>
                      <td colSpan={colCount}>
                        <span style={{ display: 'inline-block', width: '16px', opacity: 0.65 }}>
                          {isCollapsed ? '▸' : '▾'}
                        </span>
                        {g.title}
                      </td>
                    </tr>
                    {!isCollapsed &&
                      g.rows.map((ri) => {
                        const name = schema.bs_rows?.[ri];
                        if (!name) return null;
                        const isRatio = ri === 2;
                        const arrC = company.bsC?.[ri] || [];
                        const arrP = company.bsP?.[ri] || [];
                        const arr = caliber === 'P' ? arrP : arrC;
                        const h1Val = hasHalfYear ? h1Arr?.[ri] : null;
                        const allNull =
                          caliber === 'DIFF'
                            ? arrC[3] == null && arrP[3] == null
                            : arr[0] == null &&
                              arr[1] == null &&
                              arr[3] == null &&
                              (!hasHalfYear || h1Val == null);
                        if (hideEmpty && allNull) return null;
                        const isStrong = g.strongRows.includes(ri);
                        const rowCls = isStrong ? 'cl-row-key' : 'cl-row-hover';

                        if (caliber === 'DIFF') {
                          const vc = arrC[3];
                          const vp = arrP[3];
                          const ratio =
                            isValidNum(vc) && Math.abs(vc) > 1e-9 && isValidNum(vp) && !isRatio
                              ? vp / vc
                              : null;
                          const diff = isValidNum(vc) && isValidNum(vp) ? vc - vp : null;
                          let hint = null;
                          if (ratio !== null && ratio > 1.2) {
                            hint = (
                              <span
                                className="cl-delta-pill cl-pill-pos"
                                style={{ fontSize: '10.5px' }}
                              >
                                本部高于合并（内部往来）
                              </span>
                            );
                          } else if (ratio !== null && ratio < 0.25 && isValidNum(vc) && vc > 5) {
                            hint = (
                              <span
                                className="cl-delta-pill cl-pill-neutral"
                                style={{ fontSize: '10.5px' }}
                              >
                                主要沉淀于子公司
                              </span>
                            );
                          }
                          return (
                            <tr
                              key={ri}
                              className={rowCls}
                              style={isStrong ? { fontWeight: 500 } : undefined}
                            >
                              <td className="is-left cl-sticky-col" style={{ paddingLeft: '32px' }}>
                                {name}
                              </td>
                              <td className="cl-num" style={{ fontWeight: 500 }}>
                                {isRatio ? fmtPct(vc, 2) : fmtNum(vc, 2)}
                              </td>
                              <td className="cl-num cl-text-sec">
                                {isRatio ? fmtPct(vp, 2) : fmtNum(vp, 2)}
                              </td>
                              <td className="cl-num cl-muted-text">
                                {ratio !== null ? fmtPct(ratio, 1) : '—'}
                              </td>
                              <td className="cl-num">
                                {diff !== null
                                  ? isRatio
                                    ? `${(diff * 100).toFixed(2)}pp`
                                    : fmtNum(diff, 2)
                                  : '—'}
                              </td>
                              <td className="cl-col-last">
                                {hint || <span className="cl-empty-dash">—</span>}
                              </td>
                            </tr>
                          );
                        }

                        return (
                          <tr
                            key={ri}
                            className={rowCls}
                            style={isStrong ? { fontWeight: 500 } : undefined}
                          >
                            <td className="is-left cl-sticky-col" style={{ paddingLeft: '32px' }}>
                              {name}
                            </td>
                            <td className="cl-num cl-muted-text">
                              {isRatio ? fmtPct(arr[0], 2) : fmtNum(arr[0], 2)}
                            </td>
                            <td className="cl-num cl-text-sec">
                              {isRatio ? fmtPct(arr[1], 2) : fmtNum(arr[1], 2)}
                            </td>
                            <td>
                              <DeltaPill value={arr[2]} isPP={isRatio} />
                            </td>
                            <td className="cl-num" style={{ fontWeight: 600 }}>
                              {isRatio ? fmtPct(arr[3], 2) : fmtNum(arr[3], 2)}
                            </td>
                            <td
                              className={hasHalfYear || showIndustryAvg ? undefined : 'cl-col-last'}
                            >
                              <DeltaPill value={arr[4]} isPP={isRatio} />
                            </td>
                            {hasHalfYear && (
                              <td
                                className={`${showIndustryAvg ? '' : 'cl-col-last '}cl-num cl-h1-cell`}
                              >
                                {isRatio ? fmtPct(h1Val, 2) : fmtNum(h1Val, 2)}
                              </td>
                            )}
                            {showIndustryAvg && (
                              <>
                                <td
                                  className="cl-num cl-text-sec"
                                  title={industrySampleTitle(industryAvg.bsCounts?.[ri])}
                                >
                                  {isRatio ? fmtPct(bsAvgArr[ri], 2) : fmtNum(bsAvgArr[ri], 2)}
                                </td>
                                <td className="cl-col-last">
                                  <IndustryDiffPill
                                    value={arr[3]}
                                    average={bsAvgArr[ri]}
                                    isPP={isRatio}
                                  />
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* ==========================================================================
   SHEET 02: 基础报表 - 利润表（27项标准行 · 税金及附加置于期间费用之前 · 含2026H1）
   ========================================================================== */
export function SheetIS({ company, schema, industryAvg = null, density }) {
  const [caliber, setCaliber] = useState('C');
  const [periodKey, setPeriodKey] = useState(3); // 0 | 1 | 3 | 'h1'
  const [backboneOnly, setBackboneOnly] = useState(false);
  const [collapsed, setCollapsed] = useState({});

  const showParent = hasParentRows(company.isP) || hasParentRows(company.halfYear?.isP);
  const h1ArrC = company.halfYear?.isC || null;
  const h1ArrP = company.halfYear?.isP || null;
  const h1Arr = caliber === 'P' ? h1ArrP : h1ArrC;
  const hasHalfYear = Boolean(
    company.halfYear && (h1ArrC?.some(isValidNum) || h1ArrP?.some(isValidNum)),
  );
  const h1Label = formatHalfYearLabel(company.halfYear?.periodCode);
  const h1Short = formatHalfYearShort(company.halfYear?.periodCode);
  const isAvgArr = caliber === 'C' && industryAvg?.isSampleCount > 0 ? industryAvg.isAvg : null;
  const showIndustryAvg = Array.isArray(isAvgArr);

  const effectivePeriod = periodKey === 'h1' && !hasHalfYear ? 3 : periodKey;
  const yLabel =
    effectivePeriod === 'h1'
      ? h1Label
      : effectivePeriod === 0
        ? '2023年'
        : effectivePeriod === 1
          ? '2024年'
          : '2025年';
  const cColor = getChainColorVar(company.chain);

  const getHeroIsVal = (ri) =>
    effectivePeriod === 'h1' ? (h1ArrC?.[ri] ?? 0) : (company.isC?.[ri]?.[effectivePeriod] ?? 0);

  const rev = getHeroIsVal(0);
  const gp = getHeroIsVal(2);
  const taxAdd = getHeroIsVal(3);
  const exp = getHeroIsVal(4);
  const coreOp = getHeroIsVal(11);
  const nonCore = getHeroIsVal(12);
  const op = getHeroIsVal(19);
  const npParent = getHeroIsVal(25);
  const coreShare = Math.abs(op) > 1e-9 ? coreOp / op : null;

  const bridgeSteps = [
    {
      lbl: '营业收入',
      val: rev,
      sub: '基准 100%',
      pct: 100,
      col: 'var(--cl-chart-4)',
      focus: false,
    },
    {
      lbl: '毛利润',
      val: gp,
      sub: rev ? `毛利率 ${fmtPct(gp / rev, 1)}` : '—',
      pct: rev ? (Math.abs(gp) / Math.abs(rev)) * 100 : 0,
      col: 'var(--cl-chart-2)',
      focus: false,
    },
    {
      lbl: '税金+期间费用',
      val: -(exp + taxAdd),
      sub: rev ? `期间费用率 ${fmtPct(exp / rev, 1)}` : '—',
      pct: rev ? (Math.abs(exp + taxAdd) / Math.abs(rev)) * 100 : 0,
      col: 'var(--cl-chart-5)',
      focus: false,
    },
    {
      lbl: '核心经营利润',
      val: coreOp,
      sub: rev ? `核心利润率 ${fmtPct(coreOp / rev, 1)}` : '—',
      pct: rev ? Math.max(4, (Math.abs(coreOp) / Math.abs(rev)) * 100) : 0,
      col: cColor,
      focus: true,
    },
    {
      lbl: '非核心损益',
      val: nonCore,
      sub: nonCore >= 0 ? '正向增厚' : '减值拖累',
      pct: rev ? Math.min(45, (Math.abs(nonCore) / Math.abs(rev)) * 100) : 0,
      col: nonCore >= 0 ? 'var(--cl-chart-3)' : 'var(--cl-error)',
      focus: false,
    },
    {
      lbl: '归母净利润',
      val: npParent,
      sub: rev ? `归母净利率 ${fmtPct(npParent / rev, 1)}` : '—',
      pct: rev ? Math.max(4, (Math.abs(npParent) / Math.abs(rev)) * 100) : 0,
      col: 'var(--cl-success)',
      focus: false,
    },
  ];

  const hiddenChildren = new Set();
  Object.entries(IS_GROUPS_PARENT).forEach(([pIdx, kids]) => {
    if (collapsed[pIdx]) {
      kids.forEach((k) => hiddenChildren.add(k));
    }
  });

  const heroPeriodTabs = hasHalfYear ? [...YEAR_SLOTS, ['h1', h1Short]] : YEAR_SLOTS;

  return (
    <>
      <section className="cl-hero-surface cl-is-hero">
        <div className="cl-is-hero-head">
          <div>
            <div className="cl-micro-caps cl-muted-text">PROFIT PENETRATION BRIDGE · {yLabel}</div>
            <div className="cl-is-hero-title-row">
              <h2 className="cl-display-title" style={{ fontSize: '17px', fontWeight: 600 }}>
                主业盈利穿透路径（合并 · 亿元）
              </h2>
              <span className="cl-text-sec" style={{ fontSize: '12px' }}>
                核心经营利润占营业利润比{' '}
                <strong className="cl-num" style={{ color: 'var(--cl-fg)' }}>
                  {coreShare !== null ? fmtPct(coreShare, 1) : '—'}
                </strong>
              </span>
              {coreShare !== null && coreShare < 0.75 ? (
                <span className="cl-delta-pill cl-pill-neg" style={{ fontSize: '10.5px' }}>
                  非核心损益影响显著
                </span>
              ) : (
                <span className="cl-delta-pill cl-pill-neutral" style={{ fontSize: '10.5px' }}>
                  主业纯度高
                </span>
              )}
            </div>
          </div>

          <div className="cl-seg-track">
            {heroPeriodTabs.map(([pk, pl]) => (
              <button
                key={String(pk)}
                type="button"
                onClick={() => setPeriodKey(pk)}
                className={`cl-btn-spring cl-seg-pill cl-seg-pill-sm ${
                  effectivePeriod === pk ? 'is-active' : ''
                }`}
              >
                {pl}
              </button>
            ))}
          </div>
        </div>

        <div className="cl-bridge-grid">
          {bridgeSteps.map((st, idx) => (
            <div
              key={st.lbl}
              className={`cl-bridge-card ${st.focus ? 'is-focus' : 'cl-inset-well'}`}
            >
              <div
                className="cl-bridge-top"
                style={st.focus ? { color: cColor, fontWeight: 600 } : undefined}
              >
                <span>{st.lbl}</span>
                {idx < bridgeSteps.length - 1 && <span style={{ opacity: 0.35 }}>→</span>}
              </div>
              <div className="cl-display-title cl-num cl-bridge-val cl-nowrap-val">
                {st.val >= 0 && idx === 4 ? '+' : ''}
                {fmtNum(st.val, 2)}
              </div>
              <div className="cl-bridge-track">
                <div
                  style={{
                    height: '100%',
                    borderRadius: '999px',
                    width: `${Math.max(5, Math.min(100, st.pct)).toFixed(1)}%`,
                    background: st.col,
                  }}
                />
              </div>
              <div className="cl-bridge-sub cl-num">{st.sub}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="cl-card-surface cl-table-card">
        <div className="cl-table-toolbar">
          <div className="cl-seg-track">
            {[
              ['C', '合并报表'],
              ...(showParent
                ? [
                    ['P', '本部（母公司）'],
                    ['DIFF', '2025 本部 vs 合并对比'],
                  ]
                : []),
            ].map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setCaliber(k)}
                className={`cl-btn-spring cl-seg-pill ${caliber === k ? 'is-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setBackboneOnly((v) => !v)}
            className={`cl-btn-spring ${backboneOnly ? 'cl-btn-cta' : 'cl-btn-subtle cl-text-sec'}`}
            style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 500 }}
          >
            {backboneOnly ? `✓ 仅看利润主干（${IS_BACKBONE.size}行）` : '仅看利润主干'}
          </button>
        </div>

        <div className="cl-table-scroll cl-scroll">
          <table
            className={`cl-table ${
              density === 'compact' ? 'cl-density-compact' : 'cl-density-comfort'
            }`}
          >
            <thead>
              <tr>
                <th className="cl-col-first is-left cl-sticky-col" style={{ minWidth: '215px' }}>
                  利润表项目（亿元）
                </th>
                {caliber === 'DIFF' ? (
                  <>
                    <th>2025 合并报表</th>
                    <th>2025 本部</th>
                    <th>本部占比</th>
                    <th className="cl-col-last">合并 − 本部差额</th>
                  </>
                ) : (
                  <>
                    <th>2023年</th>
                    <th>2024年</th>
                    <th>24年较23年</th>
                    <th style={{ color: 'var(--cl-fg)', fontWeight: 600 }}>2025年</th>
                    <th className={hasHalfYear || showIndustryAvg ? undefined : 'cl-col-last'}>
                      25年较24年
                    </th>
                    {hasHalfYear && (
                      <th
                        className={showIndustryAvg ? undefined : 'cl-col-last'}
                        style={{ color: cColor, fontWeight: 600 }}
                      >
                        {h1Label}
                      </th>
                    )}
                    {showIndustryAvg && (
                      <>
                        <th
                          style={{ color: cColor, fontWeight: 600 }}
                          title={`同链 ${industryAvg.isSampleCount} 户有利润表，悬停各行查看有效样本数`}
                        >
                          25行业均值
                        </th>
                        <th
                          className="cl-col-last"
                          style={{ color: cColor, fontWeight: 600 }}
                          title="2025年合并口径 − 同链25行业均值（单位：亿元）"
                        >
                          与行业均值差
                        </th>
                      </>
                    )}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {(schema.is_rows || []).map(([label, indent], ri) => {
                if (backboneOnly && !IS_BACKBONE.has(ri)) return null;
                if (!backboneOnly && hiddenChildren.has(ri)) return null;

                const arrC = company.isC?.[ri] || [];
                const arrP = company.isP?.[ri] || [];
                const arr = caliber === 'P' ? arrP : arrC;
                const h1Val = hasHalfYear ? h1Arr?.[ri] : null;
                const isStrong = IS_STRONG.has(ri);
                const isHeroRow = ri === 11 || ri === 25;
                const isGroupHead = Boolean(IS_GROUPS_PARENT[ri]);
                const indentCls =
                  indent === 0 ? 'cl-indent-0' : indent >= 6 ? 'cl-indent-2' : 'cl-indent-1';
                const rowCls = isHeroRow
                  ? 'cl-row-key-strong'
                  : isStrong
                    ? 'cl-row-key'
                    : 'cl-row-hover';

                if (caliber === 'DIFF') {
                  const vc = arrC[3];
                  const vp = arrP[3];
                  const ratio =
                    isValidNum(vc) && Math.abs(vc) > 1e-9 && isValidNum(vp) ? vp / vc : null;
                  const diff = isValidNum(vc) && isValidNum(vp) ? vc - vp : null;
                  return (
                    <tr
                      key={ri}
                      className={rowCls}
                      style={
                        isHeroRow ? { fontWeight: 600 } : isStrong ? { fontWeight: 500 } : undefined
                      }
                    >
                      <td className={`is-left cl-sticky-col ${indentCls}`}>
                        {isGroupHead && !backboneOnly && (
                          <button
                            type="button"
                            onClick={() => setCollapsed((prev) => ({ ...prev, [ri]: !prev[ri] }))}
                            className="cl-tree-toggle"
                          >
                            {collapsed[ri] ? '▸' : '▾'}
                          </button>
                        )}
                        {label}
                      </td>
                      <td className="cl-num" style={{ fontWeight: 500 }}>
                        {fmtNum(vc, 2)}
                      </td>
                      <td className="cl-num cl-text-sec">{fmtNum(vp, 2)}</td>
                      <td className="cl-num cl-muted-text">
                        {ratio !== null ? fmtPct(ratio, 1) : '—'}
                      </td>
                      <td className="cl-col-last cl-num">{fmtNum(diff, 2)}</td>
                    </tr>
                  );
                }

                return (
                  <tr
                    key={ri}
                    className={rowCls}
                    style={
                      isHeroRow ? { fontWeight: 600 } : isStrong ? { fontWeight: 500 } : undefined
                    }
                  >
                    <td className={`is-left cl-sticky-col ${indentCls}`}>
                      {isGroupHead && !backboneOnly && (
                        <button
                          type="button"
                          onClick={() => setCollapsed((prev) => ({ ...prev, [ri]: !prev[ri] }))}
                          className="cl-tree-toggle"
                        >
                          {collapsed[ri] ? '▸' : '▾'}
                        </button>
                      )}
                      {label}
                    </td>
                    <td className="cl-num cl-muted-text">{fmtNum(arr[0], 2)}</td>
                    <td className="cl-num cl-text-sec">{fmtNum(arr[1], 2)}</td>
                    <td>
                      <DeltaPill value={arr[2]} isPP={false} />
                    </td>
                    <td className="cl-num" style={{ fontWeight: 600 }}>
                      {fmtNum(arr[3], 2)}
                    </td>
                    <td className={hasHalfYear || showIndustryAvg ? undefined : 'cl-col-last'}>
                      <DeltaPill value={arr[4]} isPP={false} />
                    </td>
                    {hasHalfYear && (
                      <td className={`${showIndustryAvg ? '' : 'cl-col-last '}cl-num cl-h1-cell`}>
                        {fmtNum(h1Val, 2)}
                      </td>
                    )}
                    {showIndustryAvg && (
                      <>
                        <td
                          className="cl-num cl-text-sec"
                          title={industrySampleTitle(industryAvg.isCounts?.[ri])}
                        >
                          {fmtNum(isAvgArr[ri], 2)}
                        </td>
                        <td className="cl-col-last">
                          <IndustryDiffPill value={arr[3]} average={isAvgArr[ri]} isPP={false} />
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* ==========================================================================
   SHEET 03: 基础报表 - 现金流量表（33项标准行 · 经营/投资/筹资三类 · 含2026H1）
   ========================================================================== */
export function SheetCF({ company, schema, industryAvg = null, density }) {
  const [caliber, setCaliber] = useState('C'); // 'C' | 'P' | 'DIFF'
  const [periodKey, setPeriodKey] = useState(3); // 0 | 1 | 3 | 'h1'
  const [backboneOnly, setBackboneOnly] = useState(false);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [collapsed, setCollapsed] = useState({});

  const showParent = hasParentRows(company.cfP) || hasParentRows(company.halfYear?.cfP);
  const cfC = company.cfC || [];
  const cfP = company.cfP || [];
  const src = caliber === 'P' ? cfP : cfC;
  const h1ArrC = company.halfYear?.cfC || null;
  const h1ArrP = company.halfYear?.cfP || null;
  const h1Arr = caliber === 'P' ? h1ArrP : h1ArrC;
  const hasHalfYear = Boolean(
    company.halfYear && (h1ArrC?.some(isValidNum) || h1ArrP?.some(isValidNum)),
  );
  const h1Label = formatHalfYearLabel(company.halfYear?.periodCode);
  const h1Short = formatHalfYearShort(company.halfYear?.periodCode);
  const cfAvgArr = caliber === 'C' && industryAvg?.cfSampleCount > 0 ? industryAvg.cfAvg : null;
  const showIndustryAvg = Array.isArray(cfAvgArr);

  const effectivePeriod = periodKey === 'h1' && !hasHalfYear ? 3 : periodKey;
  const yLabel =
    effectivePeriod === 'h1'
      ? h1Label
      : effectivePeriod === 0
        ? '2023年'
        : effectivePeriod === 1
          ? '2024年'
          : '2025年';
  const chgIdx = effectivePeriod === 1 ? 2 : effectivePeriod === 3 ? 4 : null;
  const cColor = getChainColorVar(company.chain);

  const getCfVal = (ri) =>
    effectivePeriod === 'h1' ? (h1Arr?.[ri] ?? null) : (src[ri]?.[effectivePeriod] ?? null);
  const getCfDelta = (ri) => (chgIdx !== null ? (src[ri]?.[chgIdx] ?? null) : null);

  const isSrc = caliber === 'P' ? company.isP || [] : company.isC || [];
  const isH1 = caliber === 'P' ? company.halfYear?.isP || null : company.halfYear?.isC || null;
  const getIsVal = (ri) =>
    effectivePeriod === 'h1' ? (isH1?.[ri] ?? null) : (isSrc[ri]?.[effectivePeriod] ?? null);

  const ocf = getCfVal(0);
  const ocfIn = getCfVal(4);
  const ocfOut = getCfVal(9);
  const salesCash = getCfVal(1);

  const icf = getCfVal(10);
  const icfIn = getCfVal(16);
  const icfOut = getCfVal(21);
  const capex = getCfVal(17);

  const fcf = getCfVal(22);
  const fcfIn = getCfVal(27);
  const fcfOut = getCfVal(32);
  const borrowIn = getCfVal(25);
  const debtRepay = getCfVal(28);

  const revCur = getIsVal(0);
  const npCur = getIsVal(24);
  const cashToRev =
    isValidNum(salesCash) && isValidNum(revCur) && Math.abs(revCur) > 1e-6
      ? salesCash / revCur
      : null;
  const cashToNp =
    isValidNum(ocf) && isValidNum(npCur) && Math.abs(npCur) > 1e-6 ? ocf / npCur : null;

  let patternTag = null;
  if (isValidNum(ocf) && isValidNum(icf) && isValidNum(fcf)) {
    if (ocf > 0 && icf < 0 && fcf < 0) {
      patternTag = { label: '造血回馈型（+ / − / −）', cls: 'cl-pill-neutral' };
    } else if (ocf > 0 && icf < 0 && fcf >= 0) {
      patternTag = { label: '造血扩张型（+ / − / +）', cls: 'cl-pill-neutral' };
    } else if (ocf > 0 && icf >= 0) {
      patternTag = { label: '现金回笼型（+ / +）', cls: 'cl-pill-neutral' };
    } else if (ocf < 0 && fcf > 0) {
      patternTag = { label: '融资投入期（− / +）', cls: 'cl-pill-neg' };
    }
  }

  const cfHeroCards = [
    {
      key: 'op',
      kicker: 'OPERATING CASH FLOW',
      title: '经营活动现金净流量',
      net: ocf,
      delta: getCfDelta(0),
      inVal: ocfIn,
      outVal: ocfOut,
      accent: cColor,
      focus: true,
      footLeft: `收现比 ${cashToRev !== null ? fmtPct(cashToRev, 1) : '—'}`,
      footRight: `净现比 ${cashToNp !== null ? `${fmtNum(cashToNp, 2)}x` : '—'}`,
    },
    {
      key: 'inv',
      kicker: 'INVESTING CASH FLOW',
      title: '投资活动现金流量净额',
      net: icf,
      delta: getCfDelta(10),
      inVal: icfIn,
      outVal: icfOut,
      accent: 'var(--cl-chart-2)',
      focus: false,
      footLeft: '购建长期资产支出',
      footRight: isValidNum(capex) ? `${fmtNum(capex, 2)} 亿` : '—',
    },
    {
      key: 'fin',
      kicker: 'FINANCING CASH FLOW',
      title: '筹资活动现金流量净额',
      net: fcf,
      delta: getCfDelta(22),
      inVal: fcfIn,
      outVal: fcfOut,
      accent: 'var(--cl-chart-3)',
      focus: false,
      footLeft: `借款 ${isValidNum(borrowIn) ? `${fmtNum(borrowIn, 1)}亿` : '—'}`,
      footRight: `偿债 ${isValidNum(debtRepay) ? `${fmtNum(debtRepay, 1)}亿` : '—'}`,
    },
  ];

  const heroPeriodTabs = hasHalfYear ? [...YEAR_SLOTS, ['h1', h1Short]] : YEAR_SLOTS;
  const colCount = caliber === 'DIFF' ? 5 : (hasHalfYear ? 7 : 6) + (showIndustryAvg ? 2 : 0);

  const toggleGroup = (key) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <>
      <section className="cl-hero-surface cl-cf-hero">
        <div className="cl-is-hero-head">
          <div>
            <div className="cl-micro-caps cl-muted-text">
              CASH FLOW ARCHITECTURE · {caliber === 'P' ? '本部' : '合并口径'} · {yLabel}
            </div>
            <div className="cl-is-hero-title-row">
              <h2 className="cl-display-title" style={{ fontSize: '17px', fontWeight: 600 }}>
                三类现金流量结构（{caliber === 'P' ? '本部' : '合并'} · 亿元）
              </h2>
              {patternTag && (
                <span className={`cl-delta-pill ${patternTag.cls}`} style={{ fontSize: '10.5px' }}>
                  {patternTag.label}
                </span>
              )}
            </div>
          </div>

          <div className="cl-seg-track">
            {heroPeriodTabs.map(([pk, pl]) => (
              <button
                key={String(pk)}
                type="button"
                onClick={() => setPeriodKey(pk)}
                className={`cl-btn-spring cl-seg-pill cl-seg-pill-sm ${
                  effectivePeriod === pk ? 'is-active' : ''
                }`}
              >
                {pl}
              </button>
            ))}
          </div>
        </div>

        <div className="cl-cf-cards-grid">
          {cfHeroCards.map((card) => {
            const inAbs = Math.max(0, card.inVal || 0);
            const outAbs = Math.max(0, card.outVal || 0);
            const ioTotal = inAbs + outAbs;
            const inPct = ioTotal > 0 ? (inAbs / ioTotal) * 100 : 50;
            return (
              <div
                key={card.key}
                className={`cl-cf-card ${card.focus ? 'is-focus' : 'cl-inset-well'}`}
              >
                <div className="cl-metric-top">
                  <span
                    className="cl-micro-caps"
                    style={card.focus ? { color: card.accent } : { color: 'var(--cl-muted)' }}
                  >
                    {card.kicker}
                  </span>
                </div>

                <div className="cl-text-sec" style={{ fontSize: '12px', marginTop: '6px' }}>
                  {card.title}
                </div>

                <div className="cl-metric-mid" style={{ marginTop: '6px' }}>
                  <span className="cl-display-hero cl-num cl-cf-val cl-nowrap-val">
                    {fmtNum(card.net, 2)}
                    <span className="cl-metric-unit">亿</span>
                  </span>
                  {chgIdx !== null && <DeltaPill value={card.delta} isPP={false} />}
                </div>

                <div className="cl-cf-io-block">
                  <div className="cl-cf-io-row cl-num">
                    <span>流入 {fmtNum(card.inVal, 2)}亿</span>
                    <span>流出 {fmtNum(card.outVal, 2)}亿</span>
                  </div>
                  <div className="cl-cf-io-bar">
                    <div
                      style={{
                        width: `${inPct.toFixed(1)}%`,
                        background: card.accent,
                        opacity: 0.82,
                      }}
                    />
                    <div
                      style={{
                        width: `${(100 - inPct).toFixed(1)}%`,
                        background: 'var(--cl-chart-4)',
                        opacity: 0.36,
                      }}
                    />
                  </div>
                </div>

                <div className="cl-cf-card-foot cl-num">
                  <span>{card.footLeft}</span>
                  <span>{card.footRight}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="cl-card-surface cl-table-card">
        <div className="cl-table-toolbar">
          <div className="cl-seg-track">
            {[
              ['C', '合并报表'],
              ...(showParent
                ? [
                    ['P', '本部（母公司）'],
                    ['DIFF', '2025 本部 vs 合并对比'],
                  ]
                : []),
            ].map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setCaliber(k)}
                className={`cl-btn-spring cl-seg-pill ${caliber === k ? 'is-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="cl-toolbar-actions">
            <button
              type="button"
              onClick={() => setBackboneOnly((v) => !v)}
              className={`cl-btn-spring ${backboneOnly ? 'cl-btn-cta' : 'cl-btn-subtle cl-text-sec'}`}
              style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 500 }}
            >
              {backboneOnly ? `✓ 仅看净额与小计（${CF_BACKBONE.size}行）` : '仅看净额与小计'}
            </button>
            <label
              className="cl-text-sec"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '12px',
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <input type="checkbox" checked={hideEmpty} onChange={() => setHideEmpty((v) => !v)} />
              <span>隐藏各期均空项</span>
            </label>
          </div>
        </div>

        <div className="cl-table-scroll cl-scroll">
          <table
            className={`cl-table ${
              density === 'compact' ? 'cl-density-compact' : 'cl-density-comfort'
            }`}
          >
            <thead>
              <tr>
                <th className="cl-col-first is-left cl-sticky-col" style={{ minWidth: '260px' }}>
                  现金流量项目（亿元）
                </th>
                {caliber === 'DIFF' ? (
                  <>
                    <th>2025 合并报表</th>
                    <th>2025 本部</th>
                    <th>本部占比</th>
                    <th className="cl-col-last">合并 − 本部差额</th>
                  </>
                ) : (
                  <>
                    <th>2023年</th>
                    <th>2024年</th>
                    <th>24年较23年</th>
                    <th style={{ color: 'var(--cl-fg)', fontWeight: 600 }}>2025年</th>
                    <th className={hasHalfYear || showIndustryAvg ? undefined : 'cl-col-last'}>
                      25年较24年
                    </th>
                    {hasHalfYear && (
                      <th
                        className={showIndustryAvg ? undefined : 'cl-col-last'}
                        style={{ color: cColor, fontWeight: 600 }}
                      >
                        {h1Label}
                      </th>
                    )}
                    {showIndustryAvg && (
                      <>
                        <th
                          style={{ color: cColor, fontWeight: 600 }}
                          title={`同链 ${industryAvg.cfSampleCount} 户有现金流量表，悬停各行查看有效样本数`}
                        >
                          25行业均值
                        </th>
                        <th
                          className="cl-col-last"
                          style={{ color: cColor, fontWeight: 600 }}
                          title="2025年合并口径 − 同链25行业均值（单位：亿元）"
                        >
                          与行业均值差
                        </th>
                      </>
                    )}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {CF_GROUPS.map((g) => {
                const isCollapsed = Boolean(collapsed[g.key]);
                return (
                  <Fragment key={g.key}>
                    <tr className="cl-group-hdr-row" onClick={() => toggleGroup(g.key)}>
                      <td colSpan={colCount}>
                        <span style={{ display: 'inline-block', width: '16px', opacity: 0.65 }}>
                          {isCollapsed ? '▸' : '▾'}
                        </span>
                        {g.title}
                      </td>
                    </tr>
                    {!isCollapsed &&
                      g.rows.map((ri) => {
                        if (backboneOnly && !CF_BACKBONE.has(ri)) return null;
                        const label = schema.cf_rows?.[ri];
                        if (!label) return null;
                        const arrC = cfC[ri] || [];
                        const arrP = cfP[ri] || [];
                        const arr = caliber === 'P' ? arrP : arrC;
                        const h1Val = hasHalfYear ? h1Arr?.[ri] : null;
                        const allNull =
                          caliber === 'DIFF'
                            ? arrC[3] == null && arrP[3] == null
                            : arr[0] == null &&
                              arr[1] == null &&
                              arr[3] == null &&
                              (!hasHalfYear || h1Val == null);
                        if (hideEmpty && allNull) return null;

                        const isHeroRow = g.heroRows.includes(ri);
                        const isStrong = g.strongRows.includes(ri);
                        const isSub = CF_SUB_INDENT.has(ri);
                        const indentCls = isStrong
                          ? 'cl-indent-0'
                          : isSub
                            ? 'cl-indent-2'
                            : 'cl-indent-1';
                        const rowCls = isHeroRow
                          ? 'cl-row-key-strong'
                          : isStrong
                            ? 'cl-row-key'
                            : 'cl-row-hover';

                        if (caliber === 'DIFF') {
                          const vc = arrC[3];
                          const vp = arrP[3];
                          const ratio =
                            isValidNum(vc) && Math.abs(vc) > 1e-9 && isValidNum(vp)
                              ? vp / vc
                              : null;
                          const diff = isValidNum(vc) && isValidNum(vp) ? vc - vp : null;
                          return (
                            <tr
                              key={ri}
                              className={rowCls}
                              style={
                                isHeroRow
                                  ? { fontWeight: 600 }
                                  : isStrong
                                    ? { fontWeight: 500 }
                                    : undefined
                              }
                            >
                              <td className={`is-left cl-sticky-col ${indentCls}`}>{label}</td>
                              <td className="cl-num" style={{ fontWeight: 500 }}>
                                {fmtNum(vc, 2)}
                              </td>
                              <td className="cl-num cl-text-sec">{fmtNum(vp, 2)}</td>
                              <td className="cl-num cl-muted-text">
                                {ratio !== null ? fmtPct(ratio, 1) : '—'}
                              </td>
                              <td className="cl-col-last cl-num">{fmtNum(diff, 2)}</td>
                            </tr>
                          );
                        }

                        return (
                          <tr
                            key={ri}
                            className={rowCls}
                            style={
                              isHeroRow
                                ? { fontWeight: 600 }
                                : isStrong
                                  ? { fontWeight: 500 }
                                  : undefined
                            }
                          >
                            <td className={`is-left cl-sticky-col ${indentCls}`}>{label}</td>
                            <td className="cl-num cl-muted-text">{fmtNum(arr[0], 2)}</td>
                            <td className="cl-num cl-text-sec">{fmtNum(arr[1], 2)}</td>
                            <td>
                              <DeltaPill value={arr[2]} isPP={false} />
                            </td>
                            <td className="cl-num" style={{ fontWeight: 600 }}>
                              {fmtNum(arr[3], 2)}
                            </td>
                            <td
                              className={hasHalfYear || showIndustryAvg ? undefined : 'cl-col-last'}
                            >
                              <DeltaPill value={arr[4]} isPP={false} />
                            </td>
                            {hasHalfYear && (
                              <td
                                className={`${showIndustryAvg ? '' : 'cl-col-last '}cl-num cl-h1-cell`}
                              >
                                {fmtNum(h1Val, 2)}
                              </td>
                            )}
                            {showIndustryAvg && (
                              <>
                                <td
                                  className="cl-num cl-text-sec"
                                  title={industrySampleTitle(industryAvg.cfCounts?.[ri])}
                                >
                                  {fmtNum(cfAvgArr[ri], 2)}
                                </td>
                                <td className="cl-col-last">
                                  <IndustryDiffPill
                                    value={arr[3]}
                                    average={cfAvgArr[ri]}
                                    isPP={false}
                                  />
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* ==========================================================================
   SHEET 04: 营业收入构成（合并口径 · 按产品线/业务分类 · 兼容2026H1）
   ========================================================================== */
export function SheetRev({ company, density }) {
  const [dim, setDim] = useState('product'); // 'product' | 'region'
  const [mode, setMode] = useState('snapshot'); // 'snapshot' | 'trend'
  const [periodKey, setPeriodKey] = useState(3); // 0 | 1 | 3 | 'h1'
  const [trendGroup, setTrendGroup] = useState('rev'); // 'rev' | 'gp' | 'cost'
  const [hideEmpty, setHideEmpty] = useState(true);

  const unfilledProd = company.unfilledProd || [];
  const h1RevRows = company.halfYear?.revProd || [];
  const prodItems = buildRevenueItems(company.revProd || [], h1RevRows);
  const regItems = buildRevenueItems(company.revReg || []);
  const hasH1Rev = h1RevRows.length > 0;
  const h1Label = formatHalfYearLabel(company.halfYear?.periodCode);
  const h1Short = formatHalfYearShort(company.halfYear?.periodCode);
  const cColor = getChainColorVar(company.chain);

  const effectiveDim = dim === 'region' && regItems.length === 0 ? 'product' : dim;
  const items = effectiveDim === 'product' ? prodItems : regItems;
  const showH1Rev = effectiveDim === 'product' && hasH1Rev;
  const effectivePeriod = periodKey === 'h1' && !showH1Rev ? 3 : periodKey;

  const yName =
    effectivePeriod === 'h1'
      ? h1Label
      : effectivePeriod === 0
        ? '2023年'
        : effectivePeriod === 1
          ? '2024年'
          : '2025年';
  const chgIdx = effectivePeriod === 1 ? 2 : effectivePeriod === 3 ? 4 : null;

  const getMetricVal = (it, field, pk) => {
    if (pk === 'h1') {
      const h1 = it.h1;
      if (!h1) return null;
      const map = {
        r: h1.revenue,
        rs: h1.revenueShare,
        c: h1.cost,
        g: h1.grossProfit,
        gm: h1.grossMargin,
        gs: h1.grossProfitShare,
      };
      return map[field] ?? null;
    }
    return it[field]?.[pk] ?? null;
  };

  const activeItems = items.filter((it) => isValidNum(getMetricVal(it, 'r', effectivePeriod)));

  const hasCaliberShift =
    items.some(
      (it) => (isValidNum(it.r?.[0]) || isValidNum(it.r?.[1])) && !isValidNum(it.r?.[3]),
    ) ||
    items.some((it) => !isValidNum(it.r?.[0]) && !isValidNum(it.r?.[1]) && isValidNum(it.r?.[3]));

  const snapshotRows = items.filter(
    (it) => !hideEmpty || isValidNum(getMetricVal(it, 'r', effectivePeriod)),
  );

  const snapRevSum = sumNullable(snapshotRows.map((it) => getMetricVal(it, 'r', effectivePeriod)));
  const snapRsSum = sumNullable(snapshotRows.map((it) => getMetricVal(it, 'rs', effectivePeriod)));
  const snapCostSum = sumNullable(snapshotRows.map((it) => getMetricVal(it, 'c', effectivePeriod)));
  const snapGpSum = sumNullable(snapshotRows.map((it) => getMetricVal(it, 'g', effectivePeriod)));
  const snapGmTotal =
    isValidNum(snapGpSum) && isValidNum(snapRevSum) && Math.abs(snapRevSum) > 1e-9
      ? snapGpSum / snapRevSum
      : null;
  const snapGsSum = sumNullable(snapshotRows.map((it) => getMetricVal(it, 'gs', effectivePeriod)));

  const trendCfg = {
    rev: {
      m1: 'r',
      l1: '营业收入（亿元）',
      isPct1: false,
      m2: 'rs',
      l2: '收入占比（%）',
      isPct2: true,
    },
    gp: { m1: 'g', l1: '毛利（亿元）', isPct1: false, m2: 'gm', l2: '毛利率（%）', isPct2: true },
    cost: {
      m1: 'c',
      l1: '营业成本（亿元）',
      isPct1: false,
      m2: 'gs',
      l2: '毛利贡献占比（%）',
      isPct2: true,
    },
  }[trendGroup];

  const periodSlots = showH1Rev
    ? [
        [0, '2023年', '23年'],
        [1, '2024年', '24年'],
        [3, '2025年', '25年'],
        ['h1', h1Label, h1Short],
      ]
    : [
        [0, '2023年', '23年'],
        [1, '2024年', '24年'],
        [3, '2025年', '25年'],
      ];

  const warnings = new Map();
  if (effectiveDim === 'product') {
    for (const [pk, label] of periodSlots) {
      const period = pk === 'h1' ? company.halfYear.periodCode : label.slice(0, 4);
      const issues = (company.reconciliation?.productDiffs || [])
        .filter((item) => item.period === period)
        .map(describeProductDiff)
        .filter(Boolean);
      if (issues.length) warnings.set(pk, `${label} ${issues.join('，')}`);
    }
  }
  const warning = warnings.size > 0 && (
    <div className="cl-rev-warning" role="alert">
      <strong>营业收入构成勾稽异常，请核对原表</strong>
      {Array.from(warnings, ([pk, message]) => (
        <div key={pk}>{message}</div>
      ))}
    </div>
  );

  if (prodItems.length === 0 && regItems.length === 0) {
    return (
      <section className="cl-card-surface cl-table-card" style={{ padding: '32px 24px' }}>
        {warning}
        <div className="cl-display-title" style={{ fontSize: '15px', fontWeight: 600 }}>
          {company.name} 年报附注未单列可拆分的分产品/业务营业收入与成本金额
        </div>
        {unfilledProd.length > 0 && (
          <div style={{ marginTop: '12px', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <span className="cl-muted-text" style={{ fontSize: '12px' }}>
              已识别业务分类标签：
            </span>
            {unfilledProd.map((lbl, i) => (
              <span
                key={i}
                className="cl-inset-well"
                style={{ fontSize: '11.5px', padding: '3px 10px', borderRadius: '7px' }}
              >
                {lbl}
              </span>
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <>
      <div className="cl-rev-dim-bar">
        {regItems.length > 0 ? (
          <div className="cl-seg-track">
            <button
              type="button"
              onClick={() => setDim('product')}
              className={`cl-btn-spring cl-seg-pill ${
                effectiveDim === 'product' ? 'is-active' : ''
              }`}
            >
              按产品线 / 业务分类 ({prodItems.length})
            </button>
            <button
              type="button"
              onClick={() => setDim('region')}
              className={`cl-btn-spring cl-seg-pill ${
                effectiveDim === 'region' ? 'is-active' : ''
              }`}
            >
              按地区分类 ({regItems.length})
            </button>
          </div>
        ) : (
          <div className="cl-seg-track">
            <span className="cl-seg-pill is-active" style={{ cursor: 'default' }}>
              按产品线 / 业务分类 ({prodItems.length}) · 合并报表
            </span>
          </div>
        )}

        {hasCaliberShift && (
          <span className="cl-inset-well cl-caliber-warn">
            跨年分类口径有调整 · 系统已自动标注并防误比
          </span>
        )}
      </div>

      {warning}
      {/* HERO: Multi-Period 100% Stacked Migration + Segment Gross Margin */}
      <section className="cl-hero-surface cl-rev-hero">
        <div className="cl-rev-col">
          <div>
            <div className="cl-micro-caps cl-muted-text">
              REVENUE MIX MIGRATION · 2023 — {showH1Rev ? h1Short : '2025'}
            </div>
            <h2
              className="cl-display-title"
              style={{ fontSize: '16px', fontWeight: 600, marginTop: '4px' }}
            >
              营业收入结构迁移（100% 堆叠）
            </h2>
          </div>

          <div className="cl-rev-bar-stack">
            {periodSlots.map(([pk, pl]) => {
              const parts = items.map((it, idx) => ({
                id: it.id,
                label: it.label,
                s: getMetricVal(it, 'rs', pk),
                r: getMetricVal(it, 'r', pk),
                col: REV_PALETTE[idx % REV_PALETTE.length],
              }));
              const totalR = sumNullable(parts.map((x) => x.r));
              const segs = parts.filter((x) => isValidNum(x.s) && x.s > 0);
              return (
                <div key={String(pk)}>
                  <div className="cl-bar-label-row" style={{ marginBottom: '6px' }}>
                    <span
                      style={
                        pk === effectivePeriod
                          ? { fontWeight: 600, color: 'var(--cl-fg)' }
                          : { color: 'var(--cl-muted)' }
                      }
                    >
                      {pl}
                    </span>
                    <span className="cl-num cl-muted-text" style={{ fontSize: '11.5px' }}>
                      {isValidNum(totalR) ? `${fmtNum(totalR, 1)} 亿元` : '当期未按此口径披露'}
                      {warnings.has(pk) && '（待核）'}
                    </span>
                  </div>
                  {segs.length ? (
                    <div className="cl-rev-100-bar">
                      {segs.map((sg) => (
                        <div
                          key={sg.id}
                          className="cl-rev-100-seg"
                          style={{ width: `${(sg.s * 100).toFixed(2)}%`, background: sg.col }}
                          title={`${sg.label}：${fmtNum(sg.r, 2)}亿 (${fmtPct(sg.s, 1)})`}
                        >
                          {sg.s > 0.15 && (
                            <span className="cl-rev-100-txt cl-truncate">
                              {sg.label.slice(0, 6)} {(sg.s * 100).toFixed(0)}%
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div
                      className="cl-inset-well"
                      style={{
                        height: '24px',
                        borderRadius: '8px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '10.5px',
                        color: 'var(--cl-muted)',
                      }}
                    >
                      年报未单列
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="cl-rev-legend">
            {items.map((it, idx) => (
              <span key={it.id} className="cl-rev-legend-item">
                <span
                  className="cl-dot"
                  style={{ background: REV_PALETTE[idx % REV_PALETTE.length] }}
                />
                <span>{it.label}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="cl-rev-col" style={{ justifyContent: 'space-between' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <div>
              <div className="cl-micro-caps cl-muted-text">PROFITABILITY BY SEGMENT</div>
              <h2
                className="cl-display-title"
                style={{ fontSize: '16px', fontWeight: 600, marginTop: '4px' }}
              >
                {yName} 各分类毛利率对比
              </h2>
            </div>
            <div className="cl-seg-track">
              {periodSlots.map(([pk, , pShort]) => (
                <button
                  key={String(pk)}
                  type="button"
                  onClick={() => setPeriodKey(pk)}
                  className={`cl-seg-pill cl-seg-pill-sm ${
                    effectivePeriod === pk ? 'is-active' : ''
                  }`}
                >
                  {pShort}
                </button>
              ))}
            </div>
          </div>

          {activeItems.length === 0 ? (
            <div
              className="cl-inset-well"
              style={{
                flex: 1,
                borderRadius: '14px',
                padding: '24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                fontSize: '12px',
                color: 'var(--cl-muted)',
              }}
            >
              {company.name} {yName} 未单列「
              {effectiveDim === 'product' ? '分产品/业务' : '分地区'}
              」明细，可切换其他报告期查看。
            </div>
          ) : (
            <div className="cl-rev-bar-stack" style={{ margin: 'auto 0' }}>
              {activeItems.map((it) => {
                const gm = getMetricVal(it, 'gm', effectivePeriod);
                const gs = getMetricVal(it, 'gs', effectivePeriod);
                const rev = getMetricVal(it, 'r', effectivePeriod);
                const col = REV_PALETTE[items.indexOf(it) % REV_PALETTE.length];
                return (
                  <div key={it.id}>
                    <div className="cl-bar-label-row" style={{ marginBottom: '6px' }}>
                      <span
                        className="cl-truncate"
                        style={{ fontWeight: 500, maxWidth: '48%' }}
                        title={it.label}
                      >
                        {it.label}
                      </span>
                      <span className="cl-num cl-muted-text" style={{ fontSize: '11.5px' }}>
                        {fmtNum(rev, 1)}亿 · 毛利率{' '}
                        <strong style={{ color: 'var(--cl-fg)' }}>
                          {isValidNum(gm) ? fmtPct(gm, 1) : '未披露'}
                        </strong>
                        {isValidNum(gs) ? ` · 贡献 ${fmtPct(gs, 0)}` : ''}
                      </span>
                    </div>
                    <div className="cl-gm-bar-track">
                      <div
                        style={{
                          height: '100%',
                          borderRadius: '999px',
                          width: `${isValidNum(gm) ? Math.min(100, Math.max(3, gm * 100)).toFixed(1) : 0}%`,
                          background: col,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Dual-Mode Table: Single-Period Zero-Scroll / Multi-Year Trend */}
      <section className="cl-card-surface cl-table-card">
        <div className="cl-table-toolbar">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
            <div className="cl-seg-track">
              <button
                type="button"
                onClick={() => setMode('snapshot')}
                className={`cl-btn-spring cl-seg-pill ${mode === 'snapshot' ? 'is-active' : ''}`}
              >
                单期全景（免横滑）
              </button>
              <button
                type="button"
                onClick={() => setMode('trend')}
                className={`cl-btn-spring cl-seg-pill ${mode === 'trend' ? 'is-active' : ''}`}
              >
                多期趋势对比
              </button>
            </div>

            {mode === 'snapshot' ? (
              <div className="cl-seg-track">
                {periodSlots.map(([pk, pl]) => (
                  <button
                    key={String(pk)}
                    type="button"
                    onClick={() => setPeriodKey(pk)}
                    className={`cl-seg-pill cl-seg-pill-sm ${
                      effectivePeriod === pk ? 'is-active' : ''
                    }`}
                  >
                    {pl}
                  </button>
                ))}
              </div>
            ) : (
              <div className="cl-seg-track">
                {[
                  ['rev', '营业收入 & 收入占比'],
                  ['gp', '毛利 & 毛利率'],
                  ['cost', '营业成本 & 毛利贡献'],
                ].map(([gk, gl]) => (
                  <button
                    key={gk}
                    type="button"
                    onClick={() => setTrendGroup(gk)}
                    className={`cl-seg-pill cl-seg-pill-sm ${trendGroup === gk ? 'is-active' : ''}`}
                  >
                    {gl}
                  </button>
                ))}
              </div>
            )}
          </div>

          {mode === 'snapshot' && (
            <label
              className="cl-text-sec"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '12px',
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <input type="checkbox" checked={hideEmpty} onChange={() => setHideEmpty((v) => !v)} />
              <span>隐藏{yName}无披露项</span>
            </label>
          )}
        </div>

        <div className="cl-table-scroll cl-scroll">
          {mode === 'snapshot' ? (
            <table
              className={`cl-table ${
                density === 'compact' ? 'cl-density-compact' : 'cl-density-comfort'
              }`}
            >
              <thead>
                <tr>
                  <th className="cl-col-first is-left cl-sticky-col" style={{ minWidth: '185px' }}>
                    {effectiveDim === 'product' ? '产品线 / 业务分类' : '地区'}（{yName}）
                  </th>
                  <th>营业收入 (亿)</th>
                  <th>收入同比</th>
                  <th>收入占比</th>
                  <th>营业成本 (亿)</th>
                  <th>毛利 (亿)</th>
                  <th style={{ color: 'var(--cl-fg)', fontWeight: 600 }}>毛利率</th>
                  <th>毛利率变动</th>
                  <th className="cl-col-last">毛利贡献占比</th>
                </tr>
              </thead>
              <tbody>
                {snapshotRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      className="is-center cl-muted-text"
                      style={{ padding: '40px 16px', fontSize: '12px' }}
                    >
                      {yName}无该维度披露数据
                    </td>
                  </tr>
                ) : (
                  <>
                    {snapshotRows.map((it) => {
                      const isNew25 =
                        !isValidNum(it.r?.[0]) && !isValidNum(it.r?.[1]) && isValidNum(it.r?.[3]);
                      const isOldOnly =
                        (isValidNum(it.r?.[0]) || isValidNum(it.r?.[1])) && !isValidNum(it.r?.[3]);
                      return (
                        <tr key={it.id} className="cl-row-hover">
                          <td
                            className="cl-col-first is-left cl-sticky-col"
                            style={{ fontWeight: 500 }}
                          >
                            <span>{it.label}</span>
                            {isNew25 && (
                              <span className="cl-pill-neutral cl-caliber-badge">25新口径</span>
                            )}
                            {isOldOnly && (
                              <span className="cl-pill-neutral cl-caliber-badge">旧口径</span>
                            )}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 600 }}>
                            {fmtNum(getMetricVal(it, 'r', effectivePeriod), 2)}
                          </td>
                          <td>
                            {chgIdx !== null ? (
                              <DeltaPill value={it.r?.[chgIdx]} isPP={false} />
                            ) : (
                              <span className="cl-empty-dash">—</span>
                            )}
                          </td>
                          <td className="cl-num cl-text-sec">
                            {fmtPct(getMetricVal(it, 'rs', effectivePeriod), 1)}
                          </td>
                          <td className="cl-num cl-muted-text">
                            {fmtNum(getMetricVal(it, 'c', effectivePeriod), 2)}
                          </td>
                          <td className="cl-num cl-text-sec">
                            {fmtNum(getMetricVal(it, 'g', effectivePeriod), 2)}
                          </td>
                          <td className="cl-num" style={{ fontWeight: 600 }}>
                            {fmtPct(getMetricVal(it, 'gm', effectivePeriod), 2)}
                          </td>
                          <td>
                            {chgIdx !== null ? (
                              <DeltaPill value={it.gm?.[chgIdx]} isPP />
                            ) : (
                              <span className="cl-empty-dash">—</span>
                            )}
                          </td>
                          <td className="cl-col-last cl-num cl-muted-text">
                            {fmtPct(getMetricVal(it, 'gs', effectivePeriod), 1)}
                          </td>
                        </tr>
                      );
                    })}
                    <tr className="cl-row-key-strong" style={{ fontWeight: 600 }}>
                      <td className="cl-col-first is-left cl-sticky-col">
                        {warnings.has(effectivePeriod) ? '分项合计（待核）' : '合计'}
                      </td>
                      <td className="cl-num">{fmtNum(snapRevSum, 2)}</td>
                      <td>
                        <span className="cl-empty-dash">—</span>
                      </td>
                      <td className="cl-num">{fmtPct(snapRsSum, 1)}</td>
                      <td className="cl-num">{fmtNum(snapCostSum, 2)}</td>
                      <td className="cl-num">{fmtNum(snapGpSum, 2)}</td>
                      <td className="cl-num">{fmtPct(snapGmTotal, 2)}</td>
                      <td>
                        <span className="cl-empty-dash">—</span>
                      </td>
                      <td className="cl-col-last cl-num">{fmtPct(snapGsSum, 1)}</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          ) : (
            <table
              className={`cl-table ${
                density === 'compact' ? 'cl-density-compact' : 'cl-density-comfort'
              }`}
            >
              <thead>
                <tr>
                  <th
                    rowSpan={2}
                    className="cl-col-first is-left cl-sticky-col"
                    style={{ minWidth: '170px', color: 'var(--cl-fg)', fontWeight: 600 }}
                  >
                    分类项目
                  </th>
                  <th
                    colSpan={showH1Rev ? 6 : 5}
                    className="is-center"
                    style={{ color: 'var(--cl-fg)', fontWeight: 600 }}
                  >
                    {trendCfg.l1}
                  </th>
                  <th
                    colSpan={showH1Rev ? 6 : 5}
                    className="is-center cl-col-last"
                    style={{ color: 'var(--cl-fg)', fontWeight: 600 }}
                  >
                    {trendCfg.l2}
                  </th>
                </tr>
                <tr>
                  <th>2023</th>
                  <th>2024</th>
                  <th>24变动</th>
                  <th style={{ color: 'var(--cl-fg)' }}>2025</th>
                  <th>25变动</th>
                  {showH1Rev && <th style={{ color: cColor }}>{h1Short}</th>}
                  <th>2023</th>
                  <th>2024</th>
                  <th>24变动</th>
                  <th style={{ color: 'var(--cl-fg)' }}>2025</th>
                  <th className={showH1Rev ? undefined : 'cl-col-last'}>25变动</th>
                  {showH1Rev && (
                    <th className="cl-col-last" style={{ color: cColor }}>
                      {h1Short}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const a1 = it[trendCfg.m1] || [];
                  const a2 = it[trendCfg.m2] || [];
                  const f1 = (v) => (trendCfg.isPct1 ? fmtPct(v, 1) : fmtNum(v, 2));
                  const f2 = (v) => (trendCfg.isPct2 ? fmtPct(v, 1) : fmtNum(v, 2));
                  return (
                    <tr key={it.id} className="cl-row-hover">
                      <td
                        className="cl-col-first is-left cl-sticky-col"
                        style={{ fontWeight: 500 }}
                      >
                        {it.label}
                      </td>
                      <td className="cl-num cl-muted-text">{f1(a1[0])}</td>
                      <td className="cl-num cl-text-sec">{f1(a1[1])}</td>
                      <td>
                        <DeltaPill value={a1[2]} isPP={trendCfg.isPct1} />
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {f1(a1[3])}
                      </td>
                      <td>
                        <DeltaPill value={a1[4]} isPP={trendCfg.isPct1} />
                      </td>
                      {showH1Rev && (
                        <td className="cl-num cl-h1-cell">
                          {f1(getMetricVal(it, trendCfg.m1, 'h1'))}
                        </td>
                      )}
                      <td className="cl-num cl-muted-text">{f2(a2[0])}</td>
                      <td className="cl-num cl-text-sec">{f2(a2[1])}</td>
                      <td>
                        <DeltaPill value={a2[2]} isPP={trendCfg.isPct2} />
                      </td>
                      <td className="cl-num" style={{ fontWeight: 600 }}>
                        {f2(a2[3])}
                      </td>
                      <td className={showH1Rev ? undefined : 'cl-col-last'}>
                        <DeltaPill value={a2[4]} isPP={trendCfg.isPct2} />
                      </td>
                      {showH1Rev && (
                        <td className="cl-col-last cl-num cl-h1-cell">
                          {f2(getMetricVal(it, trendCfg.m2, 'h1'))}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </>
  );
}
