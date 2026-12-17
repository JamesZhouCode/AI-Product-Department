// 管理员数据中心 · 行业研究报告：上传 PDF → 前端解析 → 后端落库 → 行研报告页展示。
// 删除某份报告后广播 industry-report-changed，行研报告页对应内容同步移除。
import { useCallback, useEffect, useRef, useState } from 'react';
import { industryGroupFor } from '../../chainPalette';
import {
  arrayBufferToBase64,
  extractIndustryReportPdf,
} from '../analysis/reportPdfParser';
import {
  deleteIndustryReport,
  fetchIndustryReports,
  industryReportPdfUrl,
  uploadIndustryReport,
} from './reportBackend';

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

export default function AdminIndustryReportTab({ industry }) {
  const group = industryGroupFor(industry);
  const [reports, setReports] = useState([]);
  const [latestId, setLatestId] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [stage, setStage] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await fetchIndustryReports(group);
      if (!mountedRef.current) return;
      setReports(rows);
      setLatestId(rows[0]?.id || '');
      setError('');
    } catch (failure) {
      if (!mountedRef.current) return;
      setReports([]);
      setLatestId('');
      setError(`读取行业报告失败：${failure?.message || String(failure)}`);
    } finally {
      if (mountedRef.current) {
        setLoaded(true);
        setLoading(false);
      }
    }
  }, [group]);

  useEffect(() => {
    setReports([]);
    setLatestId('');
    setLoaded(false);
    setMessage('');
    setError('');
    setConfirmId('');
    loadReports();
  }, [loadReports]);

  const handleSelect = async (event) => {
    const file = event.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) {
      setError('请上传 .pdf 格式的行业研究报告');
      return;
    }
    setUploading(true);
    setError('');
    setMessage('');
    setConfirmId('');
    try {
      setStage(`正在解析 ${file.name}（${formatSize(file.size)}）…`);
      const { parsed, buffer } = await extractIndustryReportPdf(file, ({ page, total }) => {
        if (mountedRef.current) setStage(`正在解析 PDF：第 ${page} / ${total} 页…`);
      });
      if (!mountedRef.current) return;
      setStage('正在保存解析结果与 PDF 原件…');
      const pdfBase64 = arrayBufferToBase64(buffer);
      const result = await uploadIndustryReport({
        industryGroup: group,
        fileName: file.name,
        parsed,
        pdfBase64,
      });
      if (!mountedRef.current) return;
      const chapterCount = (parsed.parts || []).reduce(
        (sum, part) => sum + (part.chapters?.length || 0),
        0,
      );
      setMessage(
        `已导入《${result?.report?.title || parsed?.meta?.title || file.name}》：` +
          `解析 ${parsed?.meta?.pages || 0} 页 / ${chapterCount} 章，行研报告页已生效。`,
      );
      await loadReports();
      window.dispatchEvent(
        new CustomEvent('industry-report-changed', { detail: { industry: group } }),
      );
    } catch (failure) {
      if (!mountedRef.current) return;
      setError(`导入失败：${failure?.message || String(failure)}`);
    } finally {
      if (mountedRef.current) {
        setUploading(false);
        setStage('');
      }
    }
  };

  const handleDelete = async (record) => {
    setDeletingId(record.id);
    setError('');
    setMessage('');
    try {
      await deleteIndustryReport(record.id);
      if (!mountedRef.current) return;
      setConfirmId('');
      setMessage(`已删除《${record.fileName}》，行研报告页对应内容已同步移除。`);
      await loadReports();
      window.dispatchEvent(
        new CustomEvent('industry-report-changed', { detail: { industry: group } }),
      );
    } catch (failure) {
      if (mountedRef.current) setError(`删除失败：${failure?.message || String(failure)}`);
    } finally {
      if (mountedRef.current) setDeletingId('');
    }
  };

  const latest = reports.find((item) => item.id === latestId) || reports[0] || null;
  const busy = uploading || Boolean(deletingId);

  return (
    <div className="admin-body" data-testid="admin-report-tab">
      <div className={`admin-source-state ${reports.length ? 'is-custom' : ''}`}>
        <span className="admin-state-dot" />
        <div>
          <b>
            {loading && !loaded
              ? '正在读取行业报告状态…'
              : reports.length
                ? `已导入 ${reports.length} 份行业研究报告`
                : '暂无行业研究报告'}
          </b>
          <small>
            {latest
              ? `当前行研报告页展示：《${latest.title}》（${latest.fileName} · ${latest.pageCount} 页 · 上传于 ${formatTime(latest.uploadedAt)}）`
              : '导入 PDF 并解析后，行研报告页展示对应结构化内容；删除后页面内容一并移除'}
          </small>
        </div>
      </div>

      <div className="admin-upload-zone">
        <input
          ref={fileRef}
          id="admin-report-pdf"
          data-testid="admin-report-pdf"
          type="file"
          accept=".pdf,application/pdf"
          onChange={handleSelect}
          disabled={busy}
        />
        <label htmlFor="admin-report-pdf">
          <strong>
            {uploading ? stage : `点击选择「${industry}」行业研究报告（.pdf）`}
          </strong>
          <span>
            仅支持带文字层的 PDF（扫描件无法解析）；导入后解析篇 / 章 / 节 / 段落并展示在
            「政策与报告 → 行研报告」页面，原件同时存档可随时查看。
          </span>
        </label>
      </div>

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

      <section className="admin-file-section" data-testid="admin-report-list">
        <div className="admin-file-section-head">
          <h3>已导入行业报告</h3>
          <span>{reports.length ? `${reports.length} 份` : '暂无记录'}</span>
        </div>
        {reports.length ? (
          <ul className="admin-file-list">
            {reports.map((record) => {
              const isLatest = record.id === latestId;
              const confirming = confirmId === record.id;
              return (
                <li key={record.id} className="admin-file-row" data-testid="admin-report-row">
                  <div className="admin-file-info">
                    <b title={record.fileName}>{record.fileName}</b>
                    <small>
                      <span className="admin-file-kind">行研报告</span>
                      {record.title} · {record.pageCount} 页 · {formatSize(record.fileSize)}
                      {isLatest ? ' · 当前展示' : ''} · {formatTime(record.uploadedAt)}
                    </small>
                  </div>
                  <div className="admin-file-actions">
                    <a
                      className="admin-file-download"
                      href={industryReportPdfUrl(record.id)}
                      target="_blank"
                      rel="noreferrer"
                      title="查看 / 下载报告原件 PDF"
                    >
                      查看原件
                    </a>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          className="admin-file-delete is-confirming"
                          data-testid="admin-report-delete-confirm"
                          disabled={busy}
                          onClick={() => handleDelete(record)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="admin-file-cancel"
                          disabled={busy}
                          onClick={() => setConfirmId('')}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="admin-file-delete"
                        data-testid="admin-report-delete"
                        disabled={busy}
                        title="删除后行研报告页对应内容一并移除"
                        onClick={() => setConfirmId(record.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="admin-file-empty">
            尚未导入行业研究报告。导入 PDF 后，行研报告页会展示解析出的篇 / 章 / 节内容；
            删除文件后页面内容同步移除。
          </p>
        )}
      </section>
    </div>
  );
}
