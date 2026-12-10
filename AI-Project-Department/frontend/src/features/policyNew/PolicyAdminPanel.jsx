// 政策库管理：作为「管理员数据中心」的第三个页签嵌入。
// 布局对齐财报/产业图谱：状态条 → 大上传区 → 进度卡 → 政策列表 → 底部操作区（含清空）。
// 口令沿用外层管理面板解锁后的 password，写操作时后端仍会校验。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchPolicyStats, fetchPolicies, startPolicyZipReplace, fetchPolicyImportJob,
  clearAllPolicies,
} from './policyBackend';

const POLL_INTERVAL_MS = 450;
const PREVIEW_LIMIT = 20;

const formatTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
};
const formatSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};
const computeProgress = (job) => {
  if (!job) return 0;
  if (job.status === 'done') return 100;
  if (job.phase === 'saving') return 94;
  if (job.phase === 'parsing' && job.total > 0) {
    return Math.min(90, Math.max(6, Math.round(6 + (job.processed / job.total) * 84)));
  }
  return 5;
};

export default function PolicyAdminPanel({ password = '', chain = '', industry = '' }) {
  const [stats, setStats] = useState(null);
  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [job, setJob] = useState(null);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const pollRef = useRef(null);
  const mountedRef = useRef(true);
  const notifyRef = useRef(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, []);

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const [st, rows] = await Promise.all([fetchPolicyStats(), fetchPolicies()]);
      if (!mountedRef.current) return;
      setStats(st || null);
      setPolicies(Array.isArray(rows) ? rows : []);
    } catch (e) {
      if (mountedRef.current) setError(`读取政策库状态失败：${e?.message || e}`);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);
  useEffect(() => { loadState(); }, [loadState, chain, industry]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; }
  }, []);

  const pollJob = useCallback((jobId) => {
    stopPolling();
    const tick = async () => {
      try {
        const latest = await fetchPolicyImportJob(jobId);
        if (!mountedRef.current) return;
        setJob(latest);
        if (latest.status === 'running') {
          pollRef.current = setTimeout(tick, POLL_INTERVAL_MS);
          return;
        }
        setUploading(false);
        if (latest.status === 'done') {
          setConfirmClear(false);
          window.dispatchEvent(new CustomEvent('policy-changed'));
          await loadState();
          setMessage(
            `整包替换完成：入库 ${latest.succeeded || 0} 条政策、${latest.result?.pdfs || 0} 份原文` +
            `${latest.skipped ? `，跳过 ${latest.skipped} 条（已到期/缺原文）` : ''}。`,
          );
        } else {
          setError(latest.error || '导入任务异常中止，原库未变动。');
        }
      } catch (e) {
        if (!mountedRef.current) return;
        setUploading(false);
        setError(`查询导入进度失败：${e?.message || e}`);
      }
    };
    pollRef.current = setTimeout(tick, POLL_INTERVAL_MS);
  }, [loadState, stopPolling]);

  const handleZipSelect = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setError('请上传 .zip 格式的政策整包（Excel 台账 + PDF 原件）。');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploading(true); setError(''); setMessage(''); setConfirmClear(false);
    setJob({
      status: 'running', phase: 'uploading', total: 0, processed: 0,
      succeeded: 0, skipped: 0, failed: 0, fileName: file.name, fileSize: file.size,
      currentFile: `正在上传 ${file.name}（${formatSize(file.size)}）…`,
      skippedFiles: [], errors: [],
    });
    try {
      const started = await startPolicyZipReplace(file, password);
      if (!mountedRef.current) return;
      setJob(started);
      if (started.status === 'running') pollJob(started.jobId);
      else setUploading(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setUploading(false); setJob(null);
      setError(`上传失败：${e?.message || e}`);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleClearAll = async () => {
    if (!window.confirm('危险操作：将清空全部政策与原文 PDF，不可恢复。确认继续？')) return;
    const typed = window.prompt('再次确认：请输入 CLEAR 两个字（区分大小写）');
    if (typed !== 'CLEAR') { setMessage('已取消：确认字串不正确'); return; }
    setClearing(true); setError(''); setMessage('');
    try {
      const res = await clearAllPolicies(password);
      if (!mountedRef.current) return;
      setConfirmClear(false); setJob(null);
      window.dispatchEvent(new CustomEvent('policy-changed'));
      await loadState();
      setMessage(res?.message || '已清空政策库');
    } catch (e) {
      if (mountedRef.current) setError(`清空失败：${e?.message || e}`);
    } finally {
      if (mountedRef.current) setClearing(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return policies;
    return policies.filter((p) =>
      String(p.title || '').toLowerCase().includes(q) ||
      String(p.id || '').toLowerCase().includes(q) ||
      String(p.issuer || '').toLowerCase().includes(q),
    );
  }, [policies, query]);

  const total = stats?.total ?? policies.length;
  const byChain = stats?.byChain || {};
  const chainText = Object.entries(byChain).map(([k, v]) => `${k} ${v}`).join(' / ');
  const busy = uploading || clearing;
  const progress = computeProgress(job);

  return (
    <div className="admin-body" data-testid="admin-policy-tab">
      <div className={`admin-source-state ${total > 0 ? 'is-custom' : ''}`}>
        <span className="admin-state-dot" />
        <div>
          <b>
            {loading && !stats
              ? '正在读取政策库状态…'
              : total > 0
                ? `政策库已入库 ${total} 条政策`
                : '政策库暂无数据'}
          </b>
          <small>
            {total > 0
              ? [chainText ? `分布：${chainText}` : '', stats?.pdfs ? `原文 ${stats.pdfs} 份` : '']
                  .filter(Boolean).join(' · ')
              : '上传政策整包 ZIP（Excel 台账 + PDF 原件），将自动解析并整库替换'}
          </small>
        </div>
      </div>

      <div className="admin-upload-zone">
        <input
          ref={fileRef}
          id="admin-policy-zip"
          data-testid="admin-policy-zip"
          type="file"
          accept=".zip,application/zip"
          onChange={handleZipSelect}
          disabled={busy}
        />
        <label htmlFor="admin-policy-zip">
          <strong>
            {uploading
              ? job?.phase === 'saving'
                ? '正在写入数据库…'
                : job?.total > 0
                  ? `正在解析台账（${job.processed} / ${job.total}）…`
                  : '正在上传并扫描压缩包…'
              : '点击选择政策整包 ZIP（Excel 台账 + PDF，整库替换）'}
          </strong>
          <span>
            压缩包内含 1 个 Excel 政策台账（一行一条，中文表头）与 PDF
            原件；按「PDF文件名」列配对原文，已到期与缺原文的政策自动跳过，全部解析通过后单事务替换整库。
          </span>
        </label>
      </div>

      {job && (
        <section className="admin-job-card" data-testid="admin-policy-job">
          <div className="admin-job-head">
            <b title={job.fileName}>{job.fileName}</b>
            <span className={`admin-job-badge is-${job.status}`}>
              {job.status === 'running' ? `${progress}%` : job.status === 'done' ? '替换完成' : '导入失败'}
            </span>
          </div>
          <div className="admin-progress-track" aria-hidden="true">
            <div className={`admin-progress-fill is-${job.status}`} style={{ width: `${progress}%` }} />
          </div>
          <div className="admin-job-meta">
            <span>
              已处理 {job.processed || 0} / {job.total || 0} · 有效 {job.succeeded || 0} 条
              {job.skipped ? ` · 跳过 ${job.skipped}` : ''}
              {job.failed ? ` · 异常 ${job.failed}` : ''}
            </span>
            {job.currentFile && <small title={job.currentFile}>{job.currentFile}</small>}
          </div>
          {((job.skippedFiles || []).length > 0 || (job.errors || []).length > 0) && (
            <details className="admin-job-details">
              <summary>查看跳过 / 异常明细（跳过 {job.skipped || 0}）</summary>
              <ul>
                {(job.errors || []).map((item, idx) => (
                  <li key={`err-${idx}`} className="is-error"><b>{item.file}</b>：{item.error}</li>
                ))}
                {(job.skippedFiles || []).map((name, idx) => (
                  <li key={`skip-${idx}`}><span>跳过（已到期/缺原文）</span>：{name}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      <section className="admin-file-section" data-testid="admin-policy-list">
        <div className="admin-file-section-head">
          <h3>当前政策库</h3>
          <span>{total ? `${total} 条` : '暂无数据'}</span>
        </div>
        {policies.length > 0 ? (
          <>
            <div className="admin-search-bar">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索政策标题、编号或发文单位…"
                aria-label="筛选已入库政策"
              />
            </div>
            <ul className="admin-file-list">
              {filtered.slice(0, PREVIEW_LIMIT).map((p) => (
                <li className="admin-file-row" key={p.id}>
                  <div className="admin-file-info">
                    <b title={p.title}>{p.title}</b>
                    <small>
                      {p.chain && <span className="admin-file-kind">{p.chain}</span>}
                      {p.id} · {p.issuer || '—'}
                    </small>
                  </div>
                </li>
              ))}
              {filtered.length > PREVIEW_LIMIT && (
                <li className="admin-file-more">仅展示前 {PREVIEW_LIMIT} 条（共匹配 {filtered.length} 条），请用搜索框精确查找</li>
              )}
              {filtered.length === 0 && <li className="admin-file-more">没有匹配「{query}」的政策</li>}
            </ul>
          </>
        ) : (
          <p className="admin-file-empty">政策库暂无数据，上传政策整包 ZIP 即可批量入库。</p>
        )}
      </section>

      <div className="admin-actions">
        <button type="button" className="admin-ghost" onClick={loadState} disabled={busy || loading}>
          刷新状态
        </button>
        {confirmClear ? (
          <>
            <button type="button" className="admin-ghost danger is-confirming" onClick={handleClearAll} disabled={busy}>
              {clearing ? '清空中…' : '确认清空整个政策库'}
            </button>
            <button type="button" className="admin-ghost" onClick={() => setConfirmClear(false)} disabled={busy}>取消</button>
          </>
        ) : (
          <button
            type="button"
            className="admin-ghost danger"
            onClick={() => setConfirmClear(true)}
            disabled={busy || total === 0}
          >
            清空政策库
          </button>
        )}
      </div>

      {message && <p className="admin-success" role="status">{message}</p>}
      {error && <p className="admin-error" role="alert">{error}</p>}

      <p className="admin-hint">
        整库替换口径：先在后台完成压缩包内政策台账的解析与原文配对，确认至少 1 条有效政策后，再单事务替换整个政策库；
        已到期政策、无原文 PDF 的政策自动跳过，其余数据不受影响。
      </p>
    </div>
  );
}
