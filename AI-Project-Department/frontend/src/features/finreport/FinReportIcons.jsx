import { getDeltaMeta, getIndustryAvgDiffMeta, isValidNum } from './finreportModel';

export function ChainIcon({ chain, size = 14 }) {
  if (chain === '储能') {
    return (
      <svg
        width={size}
        height={size}
        className="cl-icon-shrink"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M13 2.5 4.5 13.5h6.5L10 21.5l8.5-11h-6.5l1-8Z" />
      </svg>
    );
  }
  if (chain === '算力') {
    return (
      <svg
        width={size}
        height={size}
        className="cl-icon-shrink"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <rect x="3.5" y="4" width="17" height="6" rx="1.8" />
        <rect x="3.5" y="14" width="17" height="6" rx="1.8" />
        <circle cx="7.5" cy="7" r="1" fill="currentColor" />
        <circle cx="7.5" cy="17" r="1" fill="currentColor" />
        <path strokeLinecap="round" d="M12 10v4" />
      </svg>
    );
  }
  // 集成电路 (default)
  return (
    <svg
      width={size}
      height={size}
      className="cl-icon-shrink"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <rect x="6" y="6" width="12" height="12" rx="2.2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" />
      <path
        strokeLinecap="round"
        d="M9 2.5v3.5M15 2.5v3.5M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5"
      />
    </svg>
  );
}

export function SearchIcon({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      className="cl-icon-shrink cl-icon-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

export function ChevronDownIcon({ rotated = false }) {
  return (
    <svg
      width={14}
      height={14}
      className={`cl-icon-shrink cl-chevron ${rotated ? 'is-open' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function CheckIcon({ color }) {
  return (
    <svg
      width={16}
      height={16}
      className="cl-icon-shrink"
      style={color ? { color } : undefined}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="m5 12.5 4.2 4.2L19 7" />
    </svg>
  );
}

export function DeltaPill({ value, isPP = false }) {
  const { text, tone } = getDeltaMeta(value, isPP);
  if (tone === 'empty') {
    return <span className="cl-empty-dash">—</span>;
  }
  return <span className={`cl-num cl-delta-pill cl-pill-${tone}`}>{text}</span>;
}

export function IndustryDiffPill({ value, average, isPP = false }) {
  const { text, tone } = getIndustryAvgDiffMeta(value, average, isPP);
  if (tone === 'empty') {
    return <span className="cl-empty-dash">—</span>;
  }
  return <span className={`cl-num cl-delta-pill cl-pill-${tone}`}>{text}</span>;
}

export function FormulaTip({ formula, align = 'left' }) {
  return (
    <span className="cl-tooltip-box" title={`计算口径：${formula}`}>
      <span className="cl-tooltip-trigger" aria-label={`计算口径：${formula}`}>
        ?
      </span>
      <span className={`cl-tooltip-pop cl-tooltip-${align}`}>
        <span className="cl-micro-caps cl-muted-text cl-block cl-mb-05">计算口径</span>
        <span className="cl-mono cl-tooltip-formula">{formula}</span>
      </span>
    </span>
  );
}

export function Sparkline({ vals, color = 'var(--cl-primary)', width = 54, height = 16 }) {
  const clean = (vals || []).map((v, i) => ({ v, i })).filter((x) => isValidNum(x.v));
  if (clean.length < 2) {
    return <span className="cl-empty-dash">—</span>;
  }
  const min = Math.min(...clean.map((x) => x.v));
  const max = Math.max(...clean.map((x) => x.v));
  const span = max - min || 1;
  const denom = Math.max(1, vals.length - 1);
  const pts = clean.map((x) => [
    3 + (x.i / denom) * (width - 6),
    height - 3 - ((x.v - min) / span) * (height - 6),
  ]);
  const d = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`)
    .join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="cl-sparkline"
      aria-hidden="true"
    >
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.88"
      />
      <circle cx={last[0].toFixed(1)} cy={last[1].toFixed(1)} r="2.2" fill={color} />
    </svg>
  );
}
