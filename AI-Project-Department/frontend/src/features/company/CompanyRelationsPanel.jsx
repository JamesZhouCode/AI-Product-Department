import { useMemo, useState } from 'react';

/**
 * 企业关系明细面板：实控人 / 前十大股东 / 客户 / 供应商。
 *
 * 数据只取管理员上传后挂在企业对象上的字段（topShareholders / customers / suppliers），
 * 不再读取 public/data/industries/compute-relations.json 这份内置静态明细。
 * 没有对应字段时整块不渲染，不报错、不占位。
 */

const AMOUNT_UNIT = 10000; // 万元 -> 亿元

function fmtAmount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric === 0) return '未披露金额';
  return numeric >= AMOUNT_UNIT
    ? `${(numeric / AMOUNT_UNIT).toFixed(2)} 亿元`
    : `${numeric.toFixed(0)} 万元`;
}

function fmtPct(value) {
  if (value === null || value === undefined || value === '') return '';
  return `${value}%`;
}

function ShareholderList({ items }) {
  if (!items?.length) return null;
  return (
    <ul className="equity-holder-list">
      {items.map((item, index) => (
        <li key={`${item.name}-${index}`}>
          <span className="holder-rank">{index + 1}</span>
          <span className="holder-name">{item.name}</span>
          <span className="holder-pct">{fmtPct(item.pct) || '—'}</span>
        </li>
      ))}
    </ul>
  );
}

function TradeList({ title, items, total, side }) {
  if (!items?.length) return null;
  return (
    <div className="trade-block">
      <div className="trade-head">
        <span>{title}</span>
        <em>
          共 {total} 家 · 已列 {items.length} 家
        </em>
      </div>
      <ul className="trade-list">
        {items.map((item, index) => (
          <li key={`${side}-${item.name}-${index}`}>
            <span className="trade-name">{item.name}</span>
            <span className="trade-meta">
              {fmtAmount(item.amount)}
              {item.sharePct ? ` · 占 ${item.sharePct}%` : ''}
              {item.year ? ` · ${item.year}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function pctNumber(value) {
  const numeric = Number(String(value ?? '').replace(/[%％\s]/g, ''));
  return Number.isFinite(numeric) ? numeric : 0;
}

export default function CompanyRelationsPanel({ entity }) {
  const [open, setOpen] = useState(false);

  const detail = useMemo(() => {
    if (!entity) return null;
    const shareholders = (Array.isArray(entity.topShareholders) ? entity.topShareholders : [])
      .map((item) => ({
        name: String(item?.name || '').trim(),
        pct: item?.sharePct ?? item?.pct ?? '',
      }))
      .filter((item) => item.name);
    const customers = (Array.isArray(entity.customers) ? entity.customers : [])
      .map((item) => ({
        name: String(item?.name || '').trim(),
        amount: item?.amount ?? '',
        sharePct: item?.sharePct ?? '',
        year: item?.year ?? '',
      }))
      .filter((item) => item.name);
    const suppliers = (Array.isArray(entity.suppliers) ? entity.suppliers : [])
      .map((item) => ({
        name: String(item?.name || '').trim(),
        amount: item?.amount ?? '',
        sharePct: item?.sharePct ?? '',
        year: item?.year ?? '',
      }))
      .filter((item) => item.name);
    const cr10 = shareholders.length
      ? Math.round(shareholders.slice(0, 10).reduce((sum, item) => sum + pctNumber(item.pct), 0))
      : null;
    return {
      controller: entity.controller || '',
      controllerType: entity.controllerType || '',
      controllerStake: entity.controllerStake ?? null,
      controlDepth: entity.controlDepth ?? null,
      topHolder: shareholders[0]?.name || '',
      topHolderStake: shareholders[0]?.pct ?? null,
      cr10,
      customerCr5: null,
      supplierCr5: null,
      shareholderCount: shareholders.length,
      shareholders,
      customers,
      suppliers,
      customerTotal: customers.length,
      supplierTotal: suppliers.length,
      concentrationFlag: '',
    };
  }, [entity]);

  if (!detail) return null;

  const hasEquity = Boolean(detail.controller || detail.topHolder || detail.shareholders.length);
  const hasTrade = Boolean(detail.customers.length || detail.suppliers.length);
  if (!hasEquity && !hasTrade) return null;

  const holders = open ? detail.shareholders : detail.shareholders.slice(0, 5);
  const concentrationRisk = (detail.customerCr5 ?? 0) >= 50 || (detail.supplierCr5 ?? 0) >= 50;

  return (
    <>
      {hasEquity && (
        <div className="detail-section equity-section">
          <div className="section-title">
            <span>股权与实控人</span>
            <em>{detail.shareholderCount ? `股东 ${detail.shareholderCount} 户` : '上传数据口径'}</em>
          </div>
          <div className="kv-grid equity-grid">
            <div>
              <span>实际控制人</span>
              <b>{detail.controller || '未披露'}</b>
            </div>
            <div>
              <span>实控人类型</span>
              <b>{detail.controllerType || '—'}</b>
            </div>
            <div>
              <span>实控人持股</span>
              <b>{fmtPct(detail.controllerStake) || '—'}</b>
            </div>
            <div>
              <span>控制层级</span>
              <b>{detail.controlDepth ? `${detail.controlDepth} 层` : '—'}</b>
            </div>
            <div>
              <span>第一大股东</span>
              <b>{detail.topHolder || '—'}</b>
            </div>
            <div>
              <span>第一大股东持股</span>
              <b>{fmtPct(detail.topHolderStake) || '—'}</b>
            </div>
            <div>
              <span>CR10 集中度</span>
              <b>{fmtPct(detail.cr10) || '—'}</b>
            </div>
            <div>
              <span>客户 / 供应商 CR5</span>
              <b>
                {fmtPct(detail.customerCr5) || '—'} / {fmtPct(detail.supplierCr5) || '—'}
              </b>
            </div>
          </div>
          {concentrationRisk && (
            <div className="equity-alert">集中度提示：客户或供应商集中度偏高</div>
          )}
          {detail.shareholders.length > 0 && (
            <>
              <ShareholderList items={holders} />
              {detail.shareholders.length > 5 && (
                <button type="button" className="trade-more" onClick={() => setOpen((v) => !v)}>
                  {open ? '收起股东名单' : `展开全部 ${detail.shareholders.length} 位股东`}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {hasTrade && (
        <div className="detail-section trade-section">
          <div className="section-title">
            <span>客户与供应商</span>
            <em>管理员上传口径</em>
          </div>
          <TradeList
            title="主要客户"
            items={detail.customers}
            total={detail.customerTotal}
            side="c"
          />
          <TradeList
            title="主要供应商"
            items={detail.suppliers}
            total={detail.supplierTotal}
            side="s"
          />
          <p className="trade-note">客户与供应商明细均来自管理员上传的数据，未引用内置静态档案。</p>
        </div>
      )}
    </>
  );
}
