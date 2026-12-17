const chains = { ic: '集成电路', storage: '储能', compute: '算力' };
export const chainNames = (codes) => codes.map((c) => chains[c] || c).join('、');
export const actions = {
  changed: '变值',
  protected: '空值保护',
  removed: '移除分项',
  added: '补值',
  precision: '尾差保留',
};

export function importStatus(job, progress) {
  // 旧服务可能把部分写入也标成 done，此时不能向管理员报告全部完成。
  if (job.status === 'done' && job.failed > 0) {
    return { state: 'error', label: '部分写入，请核查' };
  }
  const labels = {
    running: progress + '%',
    done: '替换完成',
    review: '待复核，未写入',
    cancelled: '已取消',
    error: '导入失败',
  };
  return { state: job.status, label: labels[job.status] || '状态未知' };
}

export function reviewRows(review) {
  return review.companies.flatMap(({ changes, name, code, chains }) =>
    changes.map((c) => ({ ...c, name, code, chains })),
  );
}
export function filterReview(rows, query, kind) {
  const needle = query.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (kind === 'main' ? r.action !== 'precision' : r.action === kind) &&
      (!needle ||
        [r.name, r.code, r.field, r.period, r.sheet, chainNames(r.chains)].some((s) =>
          s.toLowerCase().includes(needle),
        )),
  );
}
export function formatValue(value, unit) {
  if (value == null) return '空';
  if (typeof value !== 'number') return value;
  return unit === '比率'
    ? value.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 12 })
    : String(value);
}

export function companyRemovalText(company) {
  return company.willDelete
    ? '删除企业及全部历史财报'
    : '仅从本链移除，财报保留在' + chainNames(company.remainingChains);
}

export function canConfirmReview(review, { fields = false, products = false, companies = false }) {
  const removals = review.companyRemovals?.length ?? 0;
  if (review.unlinked?.length && review.unlinked.length !== removals) return false;
  return (
    (review.companies.length > 0 || removals > 0) &&
    (!review.companies.length || fields) &&
    (!review.counts.removed || products) &&
    (!removals || companies)
  );
}

function csvCell(value) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function reviewCsv(rows, removals = [], chainCode) {
  const matrix = [
    [
      '企业名称',
      '证券代码',
      '涉及产业链',
      '期间',
      '口径',
      '报表',
      '字段',
      '单位',
      '原值',
      '上传值',
      '处理',
      '确认后数值',
    ],
  ];
  for (const company of removals) {
    matrix.push([
      company.name,
      company.code,
      chainNames([chainCode]),
      '',
      '',
      '企业名册',
      '产业链归属',
      '',
      '在册',
      '未包含',
      companyRemovalText(company),
      '',
    ]);
  }
  for (const r of rows) {
    matrix.push([
      r.name,
      r.code,
      chainNames(r.chains),
      r.period,
      r.scope,
      r.sheet,
      r.field,
      r.unit === '比率' ? '比率（小数）' : r.unit,
      r.old,
      r.new,
      actions[r.action],
      ['protected', 'precision'].includes(r.action) ? r.old : r.new,
    ]);
  }
  return '\ufeff' + matrix.map((line) => line.map(csvCell).join(',')).join('\r\n');
}
