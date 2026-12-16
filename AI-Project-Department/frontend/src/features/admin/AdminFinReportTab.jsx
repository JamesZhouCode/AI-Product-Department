import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReportReview, ReportHistory } from './AdminReportReview';
import { importStatus } from './finreportReview';
import { invalidateFinReportCache } from '../finreport/useFinReportData';
import {
  clearChainFinReports,
  decideFinReportReview,
  restoreFinReportVersion,
  fetchFinReportAdminSummary,
  fetchFinReportImportJob,
  isFinReportSupportedIndustry,
  startFinReportZipReplace,
} from './finreportBackend';

const POLL_INTERVAL_MS = 450;
const PREVIEW_LIMIT = 100;

const formatTime = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { hour12: false });
};

const formatSize = (bytes) => {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

const computeProgressPercent = (job) => {
  if (!job) return 0;
  if (job.status === 'done' || job.status === 'review') return 100;
  if (job.phase === 'saving') return 94;
  if (job.phase === 'parsing' && job.total > 0) {
    return Math.min(90, Math.max(6, Math.round(6 + (job.processed / job.total) * 84)));
  }
  return 5;
};

export default function AdminFinReportTab(props) {
  return <FinReportTab key={props.industry} {...props} />;
}

function FinReportTab({ industry, onFinReportChange }) {
  const supported = isFinReportSupportedIndustry(industry);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [job, setJob] = useState(null);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const pollTimerRef = useRef(null);
  const mountedRef = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadSummary = useCallback(async () => {
    if (!supported) {
      setSummary(null);
      return;
    }
    setLoading(true);
    try {
      const payload = await fetchFinReportAdminSummary(industry);
      if (mountedRef.current) {
        setSummary(payload);
      }
    } catch (failure) {
      if (mountedRef.current) {
        setError(`读取财报状态失败：${failure?.message || String(failure)}`);
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [industry, supported]);

  useEffect(() => {
    mountedRef.current = true;
    stopPolling();
    setJob(null);
    setMessage('');
    setError('');
    setQuery('');
    setConfirmClear(false);
    setUploading(false);
    loadSummary();
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [industry, loadSummary, stopPolling]);

  const pollJob = useCallback(
    (jobId) => {
      stopPolling();
      const tick = async () => {
        try {
          const latest = await fetchFinReportImportJob(jobId);
          if (!mountedRef.current) return;
          setJob(latest);
          if (latest.status === 'running') {
            pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
            return;
          }
          setUploading(false);
          if (latest.status === 'review') return;
          if (latest.status === 'done') {
            const count = latest.result?.companyCount ?? latest.succeeded ?? 0;
            const passed = latest.result?.checksPassed ?? 0;
            const totalChecks = latest.result?.checksTotal ?? 0;
            const passText =
              totalChecks > 0 ? `，勾稽通过率 ${((passed / totalChecks) * 100).toFixed(1)}%` : '';
            const counts = latest.result?.reviewCounts;
            const impact =
              counts && (latest.result.versionCount || counts.protected || counts.precision)
                ? `已同步更新已有财报 ${latest.result.versionCount} 家，保护空值 ${counts.protected} 项，保留尾差 ${counts.precision} 项。`
                : '';
            const removals = latest.result?.unlinked
              ? `已从本链移除 ${latest.result.unlinked} 家，其中 ${latest.result.removedOrphans} 家的历史财报已删除。`
              : '';
            if (latest.failed > 0) {
              setError(
                `本批已写入 ${count} 家，但有 ${latest.failed} 份解析失败，请核对企业名册及历史财报。`,
              );
            } else {
              setMessage(
                `整链批量替换完成：「${industry}」已入库 ${count} 家企业财报` +
                  `${latest.skipped ? `（跳过非财报表 ${latest.skipped} 份）` : ''}` +
                  `${passText}。${removals}${impact}财报页已自动刷新。`,
              );
            }
            invalidateFinReportCache();
            onFinReportChange?.();
            await loadSummary();
          } else {
            setError(latest.error || '导入任务异常中止，原数据未变动。');
          }
        } catch (failure) {
          if (!mountedRef.current) return;
          setUploading(false);
          setError(`查询导入进度失败：${failure?.message || String(failure)}`);
        }
      };
      pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
    },
    [industry, loadSummary, onFinReportChange, stopPolling],
  );

  // 关闭面板不会取消后台任务。返回同一产业链时重新接上该任务。
  useEffect(() => {
    const id = summary?.pendingJobId;
    if (!id || job || uploading || deciding) return;
    setUploading(true);
    setJob({
      jobId: id,
      status: 'running',
      phase: 'scanning',
      currentFile: '正在读取未完成的导入…',
    });
    pollJob(id);
  }, [summary?.pendingJobId, job, uploading, deciding, pollJob]);

  const handleZipSelect = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setError('请上传 .zip 格式的财报压缩包（支持含多层子目录的整链财报包）。');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploading(true);
    setError('');
    setMessage('');
    setConfirmClear(false);
    setJob({
      status: 'running',
      phase: 'scanning',
      total: 0,
      processed: 0,
      succeeded: 0,
      skipped: 0,
      failed: 0,
      fileName: file.name,
      fileSize: file.size,
      currentFile: `正在上传 ${file.name}（${formatSize(file.size)}）…`,
      skippedFiles: [],
      errors: [],
    });
    try {
      const started = await startFinReportZipReplace(industry, file);
      if (!mountedRef.current) return;
      setJob(started);
      pollJob(started.jobId);
    } catch (failure) {
      if (!mountedRef.current) return;
      setUploading(false);
      setJob(null);
      setError(`上传失败：${failure?.message || String(failure)}`);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleReview = async (action, approvals) => {
    setDeciding(true);
    setError('');
    try {
      const next = await decideFinReportReview(industry, job, action, approvals);
      if (!mountedRef.current) return;
      setSummary((prev) => prev && { ...prev, pendingJobId: null });
      if (action === 'cancel') {
        setJob(null);
        setMessage('已取消导入，原数据未变动。');
      } else {
        setJob(next);
        setUploading(true);
        pollJob(next.jobId);
      }
    } catch (failure) {
      if (!mountedRef.current) return;
      setError(failure.message);
      setJob(null);
      await loadSummary();
    } finally {
      if (mountedRef.current) setDeciding(false);
    }
  };

  const handleRestore = async (batchId) => {
    setDeciding(true);
    setMessage('');
    setError('');
    try {
      const result = await restoreFinReportVersion(batchId);
      invalidateFinReportCache();
      onFinReportChange?.();
      if (!mountedRef.current) return;
      setJob(null);
      setMessage(
        `已恢复批次 ${batchId} 更新前的 ${result.restored} 家财报，所有相关产业链同步生效。`,
      );
      await loadSummary();
    } catch (failure) {
      if (mountedRef.current) setError(failure.message);
    } finally {
      if (mountedRef.current) setDeciding(false);
    }
  };

  const handleClearChain = async () => {
    setClearing(true);
    setError('');
    setMessage('');
    try {
      const res = await clearChainFinReports(industry);
      if (!mountedRef.current) return;
      setConfirmClear(false);
      setJob(null);
      invalidateFinReportCache();
      onFinReportChange?.();
      await loadSummary();
      setMessage(
        `已清空「${industry}」财报数据（解绑 ${res?.unlinked ?? 0} 家企业，清理孤儿记录 ${res?.removedOrphans ?? 0} 条），其他产业链数据未受影响。`,
      );
    } catch (failure) {
      if (!mountedRef.current) return;
      setError(`清空失败：${failure?.message || String(failure)}`);
    } finally {
      if (mountedRef.current) setClearing(false);
    }
  };

  const filteredCompanies = useMemo(() => {
    const list = summary?.companies || [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        String(item.stockCode || '')
          .toLowerCase()
          .includes(q) ||
        String(item.shortName || '')
          .toLowerCase()
          .includes(q) ||
        String(item.fullName || '')
          .toLowerCase()
          .includes(q) ||
        String(item.seg || '')
          .toLowerCase()
          .includes(q),
    );
  }, [summary, query]);

  if (!supported) {
    return (
      <div className="admin-body" data-testid="admin-finreport-unsupported">
        <div className="admin-source-state">
          <span className="admin-state-dot" />
          <div>
            <b>「{industry}」暂未开通财报分析模块</b>
            <small>
              财报批量导入严格绑定当前选中的产业链，当前支持「集成电路」「储能产业」「算力产业」。请先在顶栏切换至对应产业链。
            </small>
          </div>
        </div>
      </div>
    );
  }

  const companyCount = summary?.companyCount || 0;
  const periodsText = (summary?.periods || []).join(' / ');
  const passRateText =
    summary?.passRate !== null && summary?.passRate !== undefined
      ? `勾稽通过率 ${(summary.passRate * 100).toFixed(1)}%`
      : '';
  const reviewing = job?.status === 'review';
  const busy = uploading || clearing || deciding || reviewing || job?.status === 'running';
  const progressPct = computeProgressPercent(job);
  const status = job && importStatus(job, progressPct);

  return (
    <div className="admin-body" data-testid="admin-finreport-tab">
      <div className={`admin-source-state ${companyCount > 0 ? 'is-custom' : ''}`}>
        <span className="admin-state-dot" />
        <div>
          <b>
            {loading && !summary
              ? '正在读取财报库状态…'
              : companyCount > 0
                ? `${industry} · 已入库 ${companyCount} 家企业财报`
                : `${industry} · 暂无已入库财报`}
          </b>
          <small>
            {companyCount > 0
              ? [
                  periodsText ? `覆盖期次：${periodsText}` : '',
                  passRateText,
                  summary?.lastBatch?.fileName ? `最近批次：${summary.lastBatch.fileName}` : '',
                  summary?.latestUpdatedAt ? `更新于 ${formatTime(summary.latestUpdatedAt)}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : '上传整链 ZIP。已有企业的报表发生变化时，需先复核。'}
          </small>
        </div>
      </div>

      <div className="admin-upload-zone">
        <input
          ref={fileRef}
          id="admin-finreport-zip"
          data-testid="admin-finreport-zip"
          type="file"
          accept=".zip,application/zip"
          onChange={handleZipSelect}
          disabled={busy}
        />
        <label htmlFor="admin-finreport-zip">
          <strong>
            {uploading
              ? job?.phase === 'saving'
                ? '正在写入数据库并执行勾稽校验…'
                : job?.total > 0
                  ? `正在解析压缩包（${job.processed} / ${job.total}）…`
                  : '正在上传并扫描压缩包…'
              : `点击选择「${industry}」财报 ZIP 压缩包（整链批量替换）`}
          </strong>
          <span>请上传完整名册。企业报表解析失败时整包不写入，移除企业前须单独确认。</span>
        </label>
      </div>

      {job && (
        <section className="admin-job-card" data-testid="admin-finreport-job">
          <div className="admin-job-head">
            <b title={job.fileName}>{job.fileName}</b>
            <span className={`admin-job-badge is-${status.state}`}>{status.label}</span>
          </div>
          <div className="admin-progress-track" aria-hidden="true">
            <div
              className={`admin-progress-fill is-${status.state}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="admin-job-meta">
            <span>
              已解析 {job.processed || 0} / {job.total || 0} · 有效 {job.succeeded || 0} 家
              {job.skipped ? ` · 跳过 ${job.skipped}` : ''}
              {job.failed ? ` · 异常 ${job.failed}` : ''}
            </span>
            {job.currentFile && <small title={job.currentFile}>{job.currentFile}</small>}
          </div>
          {((job.skippedFiles && job.skippedFiles.length > 0) ||
            (job.errors && job.errors.length > 0)) && (
            <details className="admin-job-details">
              <summary>
                查看跳过 / 异常明细（跳过 {job.skipped || 0} · 异常 {job.failed || 0}）
              </summary>
              <ul>
                {(job.errors || []).map((item, idx) => (
                  <li key={`err-${idx}`} className="is-error">
                    <b>{item.file}</b>：{item.error}
                  </li>
                ))}
                {(job.skippedFiles || []).map((name, idx) => (
                  <li key={`skip-${idx}`}>
                    <span>跳过（非五页基础财报表）</span>：{name}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {reviewing && (
        <ReportReview
          key={job.jobId}
          review={job.review}
          busy={deciding}
          onDecision={handleReview}
        />
      )}
      {message && (
        <p className="admin-success" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {job?.status === 'running' && !uploading && job.jobId && (
        <button
          type="button"
          className="admin-ghost"
          onClick={() => {
            setUploading(true);
            setError('');
            pollJob(job.jobId);
          }}
        >
          重新查询本次导入
        </button>
      )}
      <ReportHistory versions={summary?.versions} busy={busy} onRestore={handleRestore} />
      <section className="admin-file-section" data-testid="admin-finreport-list">
        <div className="admin-file-section-head">
          <h3>当前链已入库财报企业</h3>
          <span>{companyCount ? `${companyCount} 家` : '暂无数据'}</span>
        </div>
        {companyCount > 0 ? (
          <>
            <div className="admin-search-bar">
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索股票代码、简称、全称或环节…"
                aria-label="筛选已入库财报企业"
              />
            </div>
            <ul className="admin-file-list">
              {filteredCompanies.slice(0, PREVIEW_LIMIT).map((item) => (
                <li className="admin-file-row" key={item.companyId}>
                  <div className="admin-file-info">
                    <b title={item.fullName}>
                      {item.shortName}
                      {item.stockCode ? ` (${item.stockCode})` : ''}
                    </b>
                    <small>
                      {item.seg && <span className="admin-file-kind">{item.seg}</span>}
                      {item.periods?.length ? item.periods.join(' / ') : '无期次'}
                      {item.checksTotal > 0
                        ? ` · 勾稽 ${item.checksPassed}/${item.checksTotal}`
                        : ''}
                    </small>
                  </div>
                </li>
              ))}
              {filteredCompanies.length > PREVIEW_LIMIT && (
                <li className="admin-file-more">
                  仅展示前 {PREVIEW_LIMIT} 家（共匹配 {filteredCompanies.length}{' '}
                  家），请用上方搜索框精确查找
                </li>
              )}
              {filteredCompanies.length === 0 && (
                <li className="admin-file-more">没有匹配「{query}」的已入库企业</li>
              )}
            </ul>
          </>
        ) : (
          <p className="admin-file-empty">
            当前产业链尚未入库财报，上传包含五页基础分析表的 .zip 压缩包即可批量替换加载。
          </p>
        )}
      </section>

      <div className="admin-actions">
        <button
          type="button"
          className="admin-ghost"
          onClick={loadSummary}
          disabled={busy || loading}
        >
          刷新状态
        </button>
        {confirmClear ? (
          <>
            <button
              type="button"
              className="admin-ghost danger is-confirming"
              data-testid="admin-finreport-clear-confirm"
              onClick={handleClearChain}
              disabled={busy}
            >
              {clearing ? '清空中…' : `确认清空「${industry}」`}
            </button>
            <button
              type="button"
              className="admin-ghost"
              onClick={() => setConfirmClear(false)}
              disabled={busy}
            >
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            className="admin-ghost danger"
            data-testid="admin-finreport-clear"
            onClick={() => setConfirmClear(true)}
            disabled={busy || companyCount === 0}
          >
            清空当前链财报
          </button>
        )}
      </div>

      <p className="admin-hint">
        同一家企业在各链共用一份财报。确认移除后，无其他产业链归属的企业及历史财报将被删除，
        版本回退无法恢复被移除的企业。系统不保存上传的 ZIP 原件。
      </p>
    </div>
  );
}
