import { useMemo, useState } from 'react';
import {
  actions,
  canConfirmReview,
  chainNames,
  companyRemovalText,
  filterReview,
  formatValue,
  reviewCsv,
  reviewRows,
} from './finreportReview';
import './AdminReportReview.css';

const PAGE_SIZE = 12;

function FieldChanges({ rows, counts }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('main');
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => filterReview(rows, query, kind), [rows, query, kind]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  return (
    <>
      <div className="fr-review-filters">
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
          placeholder="搜企业、代码、科目或期间"
          aria-label="搜索财报差异"
        />
        <select
          aria-label="差异类型"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setPage(0);
          }}
        >
          <option value="main">全部（不含尾差）</option>
          {Object.entries(actions).map(([key, label]) => (
            <option key={key} value={key}>
              {label} · {counts[key]}
            </option>
          ))}
        </select>
      </div>
      <p>
        变值 {counts.changed} 项 · 补值 {counts.added} 项 · 空值保护 {counts.protected} 项 ·
        移除分项 {counts.removed} 项
      </p>
      {counts.precision > 0 && (
        <small>另有 {counts.precision} 项同号尾差，保留原值。可切换类型查看或导出明细。</small>
      )}
      <div className="fr-review-rows" key={page + '-' + kind + '-' + query}>
        {filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((r, index) => (
          <article key={index}>
            <strong>
              {r.name} {r.code}
            </strong>
            <small>
              {chainNames(r.chains)} · {[r.period, r.scope, r.sheet].filter(Boolean).join(' ')}
            </small>
            <div>
              {r.field}
              {r.unit === '亿元' ? '（亿元）' : ''}
            </div>
            <div className="fr-review-pair">
              <span>{formatValue(r.old, r.unit)}</span>
              <span>→</span>
              <b>{formatValue(r.new, r.unit)}</b>
              <em className={'is-' + r.action}>{actions[r.action]}</em>
            </div>
          </article>
        ))}
        {filtered.length === 0 && <p>没有符合条件的差异</p>}
      </div>
      <div className="fr-pages">
        <span>
          共 {filtered.length} 项 · {page + 1} / {pages} 页
        </span>
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>
          上一页
        </button>
        <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
          下一页
        </button>
      </div>
    </>
  );
}

function CompanyRemovals({ removals, chainCode, checked, onChange }) {
  const deleted = removals.filter((company) => company.willDelete).length;
  return (
    <div className="fr-removals">
      <strong>
        将从{chainNames([chainCode])}移除 {removals.length} 家企业
      </strong>
      <p>
        {deleted > 0
          ? `其中 ${deleted} 家没有其他产业链归属，将删除全部历史财报，版本回退无法恢复。`
          : '这些企业仍归属其他产业链，历史财报将保留。'}
        如有漏传，请取消并上传完整压缩包。
      </p>
      <ul aria-label="待移除企业">
        {removals.map((company) => (
          <li key={company.id}>
            <b>
              {company.name} {company.code}
            </b>
            <span className={company.willDelete ? 'is-delete' : undefined}>
              {companyRemovalText(company)}
            </span>
          </li>
        ))}
      </ul>
      <label>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        我已核对名单，同意移除以上 {removals.length} 家企业
        {deleted > 0 ? `并删除其中 ${deleted} 家的历史财报` : ''}。
      </label>
    </div>
  );
}

export function ReportReview({ review, busy, onDecision }) {
  const [fields, setFields] = useState(false);
  const [products, setProducts] = useState(false);
  const [companies, setCompanies] = useState(false);
  const rows = useMemo(() => reviewRows(review), [review]);
  const { counts, chains, companyRemovals = [], chainCode } = review;
  const download = () => {
    const csv = reviewCsv(rows, companyRemovals, chainCode);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '共享财报变更明细.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section className="fr-review" data-testid="finreport-review" aria-label="财报变更复核">
      <header>
        <strong>{companyRemovals.length ? '核对整链替换范围' : '核对共享财报'}</strong>
        <button type="button" onClick={download}>
          导出全部差异
        </button>
      </header>
      <p>预览保留 15 分钟，确认前不写入。</p>
      {review.unlinked?.length > companyRemovals.length && (
        <p role="alert">当前预览缺少企业移除明细，请取消并在服务更新后重新上传。</p>
      )}
      {companyRemovals.length > 0 && (
        <CompanyRemovals
          removals={companyRemovals}
          chainCode={chainCode}
          checked={companies}
          onChange={setCompanies}
        />
      )}
      {review.companies.length > 0 && (
        <>
          <p>
            {review.companies.length} 家企业有财报差异，涉及{chainNames(chains)}
            。同一家企业在各链共用一份财报。
          </p>
          <FieldChanges rows={rows} counts={counts} />
        </>
      )}
      {counts.removed > 0 && (
        <label>
          <input
            type="checkbox"
            checked={products}
            onChange={(e) => setProducts(e.target.checked)}
          />
          同意按新分类移除未列示的旧分项，涉及 {counts.removed} 个字段
        </label>
      )}
      {review.companies.length > 0 && (
        <label>
          <input type="checkbox" checked={fields} onChange={(e) => setFields(e.target.checked)} />
          已核对整个批次，同意同步更新相关产业链。上传空值保留原值。
        </label>
      )}
      <div className="admin-actions">
        <button
          type="button"
          className="admin-ghost"
          disabled={busy}
          onClick={() => onDecision('cancel')}
        >
          取消导入
        </button>
        <button
          type="button"
          className="admin-primary"
          disabled={busy || !canConfirmReview(review, { fields, products, companies })}
          onClick={() =>
            onDecision('confirm', {
              allowProductRemovals: products,
              allowCompanyRemovals: companies,
            })
          }
        >
          确认整批更新
        </button>
      </div>
    </section>
  );
}

export function ReportHistory({ versions, busy, onRestore }) {
  const [chosen, setChosen] = useState(null);
  if (!versions?.length) return null;
  return (
    <details className="fr-review fr-history" data-testid="finreport-history">
      <summary>共享财报版本记录 · {versions.length} 批</summary>
      <p>
        回退会恢复该批所有已变更企业的原财报，对各链同时生效。新增企业和名册保持不变。如已有后续变更，系统会拒绝回退。
      </p>
      {versions.map((v) => (
        <article key={v.batchId}>
          <strong>
            批次 {v.batchId} · {v.fileName}
          </strong>
          <small>
            {new Date(v.importedAt).toLocaleString('zh-CN')} · {v.subjects.length} 家企业 ·{' '}
            {chainNames([...new Set(v.subjects.flatMap((s) => s.chains))])}
          </small>
          {v.restoredAt ? (
            <p>已于 {new Date(v.restoredAt).toLocaleString('zh-CN')} 回退</p>
          ) : chosen !== v.batchId ? (
            <button type="button" disabled={busy} onClick={() => setChosen(v.batchId)}>
              查看回退范围
            </button>
          ) : (
            <>
              <ul>
                {v.subjects.map((c) => (
                  <li key={c.id}>
                    {c.name} · {chainNames(c.chains)}
                  </li>
                ))}
              </ul>
              <div className="admin-actions">
                <button
                  className="admin-ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => setChosen(null)}
                >
                  取消
                </button>
                <button
                  className="admin-ghost danger is-confirming"
                  type="button"
                  disabled={busy}
                  onClick={() => onRestore(v.batchId)}
                >
                  确认回退 {v.subjects.length} 家财报
                </button>
              </div>
            </>
          )}
        </article>
      ))}
    </details>
  );
}
