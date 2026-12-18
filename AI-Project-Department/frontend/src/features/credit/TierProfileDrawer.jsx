import { useEffect } from 'react';
import { MODEL_VERSION, TIER_META, formatInclusiveLimit } from './tieringModel';

function formatPercent(value) {
  return `${value}%`;
}

export default function TierProfileDrawer({
  entry,
  onClose,
  industryLabel,
  dimensions,
  thresholds,
  follow,
}) {
  useEffect(() => {
    if (!entry) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [entry, onClose]);

  if (!entry) return null;
  const { company, evaluation } = entry;
  const tierMeta = TIER_META[evaluation.badgeTier];
  const weightNote = (dimensions || evaluation.dims)
    .map((dim) => `${dim.name} ${dim.weight}`)
    .join(' · ');

  return (
    <div className="credit-drawer-overlay" role="presentation" onClick={onClose}>
      <aside
        className="credit-drawer tier-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${company.name} 分层分类明细`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="credit-drawer-head">
          <div className="credit-drawer-title">
            <div>
              <h3>{company.name}</h3>
              {company.stockShort && <span className="muted">{company.stockShort}</span>}
            </div>
            <div className="tier-drawer-actions">
              {follow && (
                <button
                  type="button"
                  className={`tier-follow-button ${follow.followed ? 'active' : ''}`}
                  onClick={follow.onToggle}
                >
                  {follow.followed ? '★ 已关注' : '☆ 关注'}
                </button>
              )}
              <button
                type="button"
                className="credit-drawer-close"
                onClick={onClose}
                aria-label="关闭"
              >
                ✕
              </button>
            </div>
          </div>
          <div className="credit-drawer-sub">
            <span className="credit-chip chain">{company.chain || '环节未归类'}</span>
            {company.sector && <span className="credit-chip">{company.sector}</span>}
            <span className="credit-chip">{company.region?.province || '地区未知'}</span>
            <span className="credit-chip">
              {evaluation.facts.listed ? '上市企业' : '非上市企业'}
            </span>
            <span className="credit-chip">{evaluation.valueTier}环节</span>
          </div>
          <div className="tier-drawer-score">
            <div>
              <b className="tier-drawer-score-value">
                {evaluation.score == null ? '—' : evaluation.score}
                <em>/100</em>
              </b>
              <span className="credit-score-caption">
                {evaluation.scoreSource === 'table'
                  ? '七维得分取自上传表格，未重新测算'
                  : '七维加权得分（表内无分数列，按模型测算）'}
                {' · '}档位取表内「{evaluation.facts.tierLabel}」
                {thresholds?.calibrated
                  ? `（未标注分层企业按 ${thresholds.waist} / ${thresholds.head} 兜底）`
                  : ''}
              </span>
            </div>
            <span
              className={`tier-badge tier-badge-${evaluation.badgeTier} tier-badge-lg`}
              style={{ '--tier-color': tierMeta.color }}
            >
              {tierMeta.label}
              <em>{tierMeta.note}</em>
            </span>
          </div>
          {evaluation.veto && (
            <div className="tier-veto-banner">
              <b>命中一票否决 · {evaluation.veto.label}</b>
              <span>
                关键词「{evaluation.veto.keyword}」：{evaluation.veto.evidence}
              </span>
              <span>
                按模型规则标记为「禁入」；分数仍取上传表格原值、不做调整，仍计入尾部（表内长尾）。
              </span>
            </div>
          )}
        </div>

        <div className="credit-drawer-body">
          <section className="tier-drawer-section">
            <h4>
              七维评分明细
              {evaluation.veto && (
                <span className="tier-drawer-note">命中一票否决，以下为参考测算，不计入分层</span>
              )}
            </h4>
            <ul className="tier-dim-list">
              {evaluation.dims.map((dim) => (
                <li key={dim.key}>
                  <div className="tier-dim-head">
                    <i style={{ background: dim.tone }} />
                    <b>{dim.name}</b>
                    <span className="tier-dim-weight">满分 {dim.max}</span>
                    <strong>
                      {dim.score == null ? '—' : dim.score}
                      <em>/{dim.max}</em>
                    </strong>
                  </div>
                  <span className="tier-dim-track">
                    <i
                      style={{
                        width: `${dim.score == null ? 0 : Math.min(100, (dim.score / dim.max) * 100)}%`,
                        background: dim.tone,
                      }}
                    />
                  </span>
                  <p>{dim.reason}</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="tier-drawer-section">
            <h4>企业事实</h4>
            <dl className="tier-facts">
              <div>
                <dt>企业地位</dt>
                <dd>{evaluation.facts.tierLabel}</dd>
              </div>
              <div>
                <dt>注册资本</dt>
                <dd>
                  {evaluation.facts.capital == null
                    ? '未提供'
                    : evaluation.facts.capital >= 1e8
                      ? `${Math.round((evaluation.facts.capital / 1e8) * 10) / 10} 亿元`
                      : `${Math.round(evaluation.facts.capital / 1e4).toLocaleString('zh-CN')} 万元`}
                </dd>
              </div>
              <div>
                <dt>成立年份</dt>
                <dd>
                  {evaluation.facts.foundedYear || '未提供'}
                  {evaluation.facts.age != null ? `（${evaluation.facts.age} 年）` : ''}
                </dd>
              </div>
              <div>
                <dt>经营环节数</dt>
                <dd>{evaluation.facts.sectorCount} 个二级环节</dd>
              </div>
              <div>
                <dt>环节价值</dt>
                <dd>{evaluation.valueTier}</dd>
              </div>
              <div>
                <dt>科技型企业“1+N”综合评级</dt>
                <dd>{evaluation.techRating || '—'}</dd>
              </div>
              <div>
                <dt>科技型企业“1+N”综合评分</dt>
                <dd>{evaluation.techRatingScore == null ? '—' : evaluation.techRatingScore}</dd>
              </div>
              <div>
                <dt>对公主动授信</dt>
                <dd>
                  {formatInclusiveLimit(evaluation.corporateLimit)}
                  <span className="muted">
                    {evaluation.corporateLimit == null
                      ? '（《普惠授信额度》表里没有该企业对公主动授信，不做测算）'
                      : '（取自《普惠授信额度》表，参考值）'}
                  </span>
                </dd>
              </div>
              <div>
                <dt>普惠主动授信</dt>
                <dd>
                  {formatInclusiveLimit(evaluation.inclusiveLimit)}
                  <span className="muted">
                    {evaluation.inclusiveLimit == null
                      ? '（《普惠授信额度》表里没有该企业普惠主动授信，不做测算）'
                      : '（取自《普惠授信额度》表，参考值）'}
                  </span>
                </dd>
              </div>
              <div>
                <dt>数据完整度</dt>
                <dd>{formatPercent(evaluation.completeness)}</dd>
              </div>
            </dl>
            {evaluation.missing.length > 0 && (
              <p className="tier-missing">待补齐：{evaluation.missing.join('、')}</p>
            )}
          </section>

          <section className="tier-drawer-section">
            <h4>模型出处</h4>
            <p className="tier-source-note">
              {industryLabel} · 通用分层分类模型 {MODEL_VERSION} · 档位取表内「分层」列（1:1
              对齐上传数据）+ 七维得分直接取上传表格同名列（满分 {weightNote}，合计 100 分），
              未重新测算。表格填「—」的维度显示「—」，不做推断。科技型企业“1+N”综合评级 /
              综合评分取自上传的《科技型企业评级》表；对公主动授信、普惠主动授信取自上传的《普惠授信额度》表
              （单位万元），不再按分层基准测算，表里没有的企业显示「—」。
            </p>
          </section>
        </div>

        <div className="credit-drawer-footer">
          分层与得分均由上传数据直接读取，为参考值，不构成授信审批结论。
        </div>
      </aside>
    </div>
  );
}
