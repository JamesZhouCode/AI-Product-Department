import { useCallback, useEffect, useRef, useState } from 'react';
import { ADMIN_PASSWORD } from './atlasDataSource';
import {
  deleteCompanyDetails,
  deleteUploadedFile,
  getUploadedFile,
  listUploadedFiles,
  saveCompanyDetails,
} from './atlasUploadArchive';
import {
  ATLAS_ZIP_TABLE_COUNT,
  ATLAS_ZIP_TABLES,
  readZipEntries,
  validateZipTables,
} from './atlasZipPackage';
import {
  atlasBackendAvailable,
  deleteAtlasGroup,
  fetchAtlasFileContent,
  fetchAtlasMerged,
  listAtlasFiles,
  uploadAtlasZip,
} from './atlasBackend';
import AdminFinReportTab from './AdminFinReportTab';
import AdminIndustryReportTab from './AdminIndustryReportTab';
import UploadHistoryModal, { UploadHistoryAuthModal } from './UploadHistoryModal';
import PolicyAdminPanel from '../policyNew/PolicyAdminPanel';

// 顶层产业名 → 政策赛道（与政策页口径一致）。
const POLICY_CHAIN_BY_INDUSTRY = {
  储能产业: '储能',
  '电力装备（含储能）': '储能',
  算力产业: '算力',
  集成电路: '集成电路',
};
import './AdminPanel.css';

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

const triggerDownload = (blob, fileName) => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 不能立即 revoke：点击只是把下载排入队列，浏览器异步读取 blob URL 时若已被释放，
  // 下载会无提示失败（大文件更明显）。延后释放，保证下载真正开始。
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

export default function AdminPanel({
  industry,
  initialSection = 'atlas',
  onClose,
  onDataSourceChange,
  onFinReportChange,
}) {
  const [unlocked, setUnlocked] = useState(false);
  const [section, setSection] = useState(initialSection === 'finreport' ? 'finreport' : 'atlas');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState(null);
  const [status, setStatus] = useState(null);
  const [archiveFiles, setArchiveFiles] = useState([]);
  const [backendFiles, setBackendFiles] = useState(null);
  const [backendHint, setBackendHint] = useState('');
  const [archiveError, setArchiveError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [syncing, setSyncing] = useState('');
  // 仅本浏览器：后端上传失败/超时后只写了 localStorage，前台页面不会展示。
  const [localOnly, setLocalOnly] = useState(false);
  // 底部「本地存储」入口：closed → auth（输入查看密码）→ open（上传记录弹窗）。
  const [historyStage, setHistoryStage] = useState('closed');
  const fileRef = useRef(null);

  // 进度只增不减：异步阶段乱序回来时不会出现数字倒退。
  const applyStage = useCallback((patch = {}) => {
    setJob((prev) => {
      if (!prev) return prev;
      const percent =
        patch.percent === undefined
          ? prev.percent
          : Math.max(prev.percent || 0, Math.min(100, patch.percent));
      return { ...prev, ...patch, percent };
    });
  }, []);

  // 按后端合并结果刷新本地缓存与面板状态，返回剩余数据规模（删除/同步共用）。
  const reloadFromBackend = useCallback(async () => {
    const merged = await fetchAtlasMerged(industry);
    if (merged?.data) {
      const cleared = Boolean(merged.cleared);
      const companies = merged.data.companies || [];
      await saveCompanyDetails(industry, companies);
      setStatus({
        fileName: cleared ? '' : merged.fileName || '（剩余上传文件）',
        cleared,
        uploadedAt: merged.uploadedAt,
        data: merged.data,
      });
      // 关系数按展示口径统计：两端都在剩余企业里的关系才会上图。
      const names = new Set(companies.map((company) => String(company.name || '').trim()));
      const relations = (merged.data.relations || []).filter(
        (relation) =>
          names.has(String(relation.from || '').trim()) &&
          names.has(String(relation.to || '').trim()),
      ).length;
      return { companies: companies.length, relations, files: (merged.files || []).length };
    }
    // 后端没有任何文件（已恢复默认）：清掉本浏览器详情归档，回到内置静态数据。
    await deleteCompanyDetails(industry);
    setStatus(null);
    return { companies: 0, relations: 0, files: 0 };
  }, [industry]);

  useEffect(() => {
    setUnlocked(false);
    setPassword('');
    setError('');
    setMessage('');
    setArchiveFiles([]);
    setBackendFiles(null);
    setBackendHint('');
    setArchiveError('');
    setJob(null);
    setConfirmDelete(false);
    setSyncing('');
    setLocalOnly(false);
  }, [industry]);

  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    listUploadedFiles(industry)
      .then((files) => active && setArchiveFiles(files))
      .catch(
        (failure) => active && setArchiveError(`读取本地原件失败：${failure?.message || failure}`),
      );
    return () => {
      active = false;
    };
  }, [unlocked, industry]);

  // 后端数据服务可用时同步文件清单（含其他浏览器上传的），并在本地无存档时
  // 用后端合并数据补齐面板状态 —— 否则会出现「地图有数据、面板却显示系统默认数据」。
  useEffect(() => {
    if (!unlocked) return undefined;
    let active = true;
    atlasBackendAvailable().then(async (available) => {
      if (!available) {
        // 探测失败时不要静默显示空清单 —— 用户会以为数据包都没了。
        if (active) {
          setBackendFiles([]);
          setBackendHint('数据服务未响应，下面的数据包清单可能不是最新，请稍后重试或检查服务。');
        }
        return;
      }
      try {
        const files = await listAtlasFiles(industry);
        if (active) {
          setBackendFiles(files);
          setBackendHint('');
        }
        // 面板状态完全以后端合并数据为准（浏览器不保存解析结果缓存）。
        if (active) await reloadFromBackend();
        if (active) {
          setArchiveFiles(await listUploadedFiles(industry).catch(() => []));
        }
      } catch {
        if (active) setBackendFiles([]);
      }
    });
    return () => {
      active = false;
    };
  }, [unlocked, industry, reloadFromBackend]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const submitPassword = (event) => {
    event.preventDefault();
    if (password === ADMIN_PASSWORD) {
      setUnlocked(true);
      setError('');
      setPassword('');
    } else {
      setError('密码错误，请重新输入');
      setPassword('');
    }
  };

  const handleZip = async (event) => {
    const file = event.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setError(
        `请上传 .zip 格式的产业图谱数据包（${ATLAS_ZIP_TABLE_COUNT} 张 Excel 表打成一个压缩包）。`,
      );
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    setArchiveError('');
    setConfirmDelete(false);
    setLocalOnly(false);
    setJob({
      status: 'running',
      percent: 0,
      stage: '正在读取压缩包目录…',
      fileName: file.name,
      fileSize: file.size,
      tablesDone: 0,
      tablesTotal: ATLAS_ZIP_TABLE_COUNT,
      problems: [],
    });

    try {
      const raw = await file.arrayBuffer();
      if (raw.byteLength === 0) throw new Error('压缩包是空的');
      applyStage({ percent: 4, stage: '正在校验压缩包表名…' });
      const { entries } = readZipEntries(raw);
      const check = validateZipTables(entries);
      if (!check.ok) {
        const failure = new Error(check.problems.join('；'));
        failure.zipProblems = check.problems;
        failure.zipCheck = check;
        throw failure;
      }
      applyStage({
        percent: 8,
        stage: `表名校验通过：${check.tableCount} / ${ATLAS_ZIP_TABLE_COUNT} 张`,
        tablesDone: check.tableCount,
        tablesTotal: check.tableCount,
      });
      if (!(await atlasBackendAvailable())) {
        throw new Error('后端数据服务未连接，无法导入数据包（产业图谱由后端解析并落库）。');
      }
      let lastZipPercent = -1;
      applyStage({ percent: 12, stage: '正在上传压缩包… 0%' });
      const uploaded = await uploadAtlasZip(industry, {
        name: file.name,
        buffer: raw,
        tableCount: check.tableCount,
        onProgress: (ratio) => {
          const percent = Math.min(100, Math.round(ratio * 100));
          if (percent === lastZipPercent) return;
          lastZipPercent = percent;
          applyStage({
            percent: 12 + (percent / 100) * 48,
            stage: `正在上传压缩包… ${percent}%`,
          });
        },
      });
      applyStage({ percent: 62, stage: '后端正在解析数据包（约需数十秒）…' });
      applyStage({ percent: 88, stage: '正在同步前台数据…' });
      const merged = await fetchAtlasMerged(industry);
      const data = merged?.data || null;
      const companies = data?.companies || [];
      await saveCompanyDetails(industry, companies);
      // 后台数据包已成为唯一数据来源：清掉该产业旧的浏览器本地原件归档，避免与新包混淆。
      try {
        for (const local of await listUploadedFiles(industry)) {
          await deleteUploadedFile(local.id);
        }
        setArchiveFiles([]);
      } catch {
        // 本地归档清理失败不影响导入结果
      }
      setBackendFiles(await listAtlasFiles(industry));
      setStatus({
        fileName: merged?.fileName || uploaded?.fileName || file.name,
        uploadedAt: merged?.uploadedAt || new Date().toISOString(),
        data,
      });
      setLocalOnly(false);

      const summary = uploaded?.summary || {};
      const companyCount = Number(summary.companyCount ?? companies.length);
      const relationCount = Number(summary.relationCount ?? (data?.relations || []).length);
      const capitalCount = Number(summary.capitalCount ?? (data?.capitalEvents || []).length);
      const projectCount = Number(summary.projectCount ?? (data?.projectEvents || []).length);
      const biddingCount = Number(summary.biddingCount ?? (data?.biddingEvents || []).length);
      const bondCount = Number(summary.bondCount ?? (data?.bondEvents || []).length);
      const marketingCount = Number(
        summary.marketingCount ?? (data?.marketingRecords || []).length,
      );
      const emptyLine = companyCount ? '' : '数据包里没有企业信息表数据，地图暂无企业点位。';
      applyStage({ status: 'done', percent: 100, stage: '导入完成' });
      setMessage(
        `导入成功：${ATLAS_ZIP_TABLE_COUNT} 张表已由后端校验并解析，本次 ${companyCount} 家企业 / ${relationCount} 条关系${
          capitalCount ? ` / ${capitalCount} 条资本市场波动` : ''
        }${projectCount ? ` / ${projectCount} 个重大项目` : ''}${
          biddingCount ? ` / ${biddingCount} 条招投标` : ''
        }${bondCount ? ` / ${bondCount} 条债券发行` : ''}${
          marketingCount ? ` / ${marketingCount} 家营销状态` : ''
        }。已整包替换后端数据（旧数据包已永久删除），其他浏览器访问同一数据源。${emptyLine}`,
      );
      onDataSourceChange?.();
    } catch (failure) {
      const problems = failure?.zipProblems || [];
      applyStage({
        status: 'error',
        stage: problems.length ? '表名校验未通过，已停止解析' : '导入失败',
        problems,
      });
      if (problems.length) {
        setError(
          `表名校验未通过，压缩包已丢弃（未解析、未入库、原有数据未改动）：${problems.join('；')}`,
        );
      } else {
        setError(`导入失败：${failure?.message || String(failure)}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const downloadOriginal = async (record) => {
    setArchiveError('');
    try {
      if (record.source === 'backend') {
        const blob = await fetchAtlasFileContent(record.id);
        triggerDownload(blob, record.fileName || record.name);
        return;
      }
      const stored = await getUploadedFile(record.id);
      if (!stored?.blob) throw new Error('未找到原件数据');
      triggerDownload(stored.blob, stored.name || record.name);
    } catch (failure) {
      const reason = failure?.message || String(failure);
      setArchiveError(
        /HTTP 404/.test(reason)
          ? '下载失败：该文件已不在服务器上（可能已被删除或清空），已刷新清单。'
          : `下载失败：${reason}`,
      );
      // 清单里仍显示旧记录时（例如其他标签页已清空数据），顺手同步后端最新清单。
      if (/HTTP 404/.test(reason) && record.source === 'backend') {
        setBackendFiles(await listAtlasFiles(industry).catch(() => []));
      }
    }
  };

  // 删除数据包：永久删除、清空该产业链全部上传数据，不进回收站。
  const handleDeletePackage = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setArchiveError('');
    try {
      const backendUp = await atlasBackendAvailable();
      let backendNote = '';
      if (backendUp) {
        setSyncing('正在删除数据包并同步前台数据…');
        const result = await deleteAtlasGroup(industry);
        backendNote = `后端已永久删除 ${result?.deleted ?? 0} 个文件；`;
      } else {
        backendNote = '后端数据服务未连接，本次只清理了浏览器本地副本；';
      }
      for (const local of await listUploadedFiles(industry)) {
        await deleteUploadedFile(local.id);
      }
      setArchiveFiles([]);
      setConfirmDelete(false);
      if (backendUp) {
        // 用后端结果刷新：得到「已清空」的空数据（而不是回落到内置数据）。
        await reloadFromBackend();
        setBackendFiles(await listAtlasFiles(industry).catch(() => []));
      } else {
        await deleteCompanyDetails(industry);
        setStatus(null);
      }
      setMessage(
        `${backendNote}该产业链的上传数据已全部清空（永久删除，不可恢复），前台不再展示企业 / 关系数据。`,
      );
      onDataSourceChange?.();
    } catch (failure) {
      setError(`删除失败：${failure?.message || String(failure)}`);
    } finally {
      setBusy(false);
      setSyncing('');
    }
  };

  // 数据包清单：后端已落库的为权威条目（跨浏览器共享），本地 IndexedDB 条目补足差异。
  const remoteById = new Map((backendFiles || []).map((file) => [file.fileName, file]));
  const displayRows = [
    ...(backendFiles || []).map((file) => ({ ...file, source: 'backend' })),
    ...archiveFiles
      .filter((record) => !remoteById.has(record.name))
      .map((record) => ({ ...record, source: 'local' })),
  ];
  const hasFiles = displayRows.length > 0;

  // 当前上传数据源规模：企业为 0 时前台地图/图谱没有任何企业可展示。
  const statusCompanyCount = status?.data?.companies?.length || 0;
  const statusRelationCount = status?.data?.relations?.length || 0;
  const sourceEmpty = Boolean(status) && statusCompanyCount === 0;
  const tableCount = ATLAS_ZIP_TABLE_COUNT;
  const tableLabels = ATLAS_ZIP_TABLES.map((item) => item.label).join('、');

  return (
    <div
      className="admin-overlay"
      onMouseDown={(event) => event.target === event.currentTarget && onClose?.()}
    >
      <section className="admin-panel" role="dialog" aria-modal="true" aria-label="管理员数据中心">
        <header className="admin-panel-head">
          <div>
            <span className="admin-eyebrow">ADMIN / 管理员数据中心</span>
            <h2>
              {industry} ·{' '}
              {section === 'finreport'
                ? '财报分析数据源'
                : section === 'policy'
                  ? '政策库'
                  : section === 'report'
                    ? '行业研究报告'
                    : '产业图谱数据源'}
            </h2>
          </div>
          <button type="button" className="admin-close" aria-label="关闭管理面板" onClick={onClose}>
            ×
          </button>
        </header>

        {unlocked && (
          <nav className="admin-tabs" role="tablist" aria-label="管理员数据类型">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'atlas'}
              className={`admin-tab ${section === 'atlas' ? 'is-active' : ''}`}
              data-testid="admin-tab-atlas"
              onClick={() => setSection('atlas')}
            >
              产业图谱数据
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'finreport'}
              className={`admin-tab ${section === 'finreport' ? 'is-active' : ''}`}
              data-testid="admin-tab-finreport"
              onClick={() => setSection('finreport')}
            >
              财报分析数据
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'policy'}
              className={`admin-tab ${section === 'policy' ? 'is-active' : ''}`}
              data-testid="admin-tab-policy"
              onClick={() => setSection('policy')}
            >
              政策库
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'report'}
              className={`admin-tab ${section === 'report' ? 'is-active' : ''}`}
              data-testid="admin-tab-report"
              onClick={() => setSection('report')}
            >
              行业报告
            </button>
          </nav>
        )}

        {!unlocked ? (
          <form className="admin-password-form" onSubmit={submitPassword}>
            <label htmlFor="admin-password-input">管理员密码</label>
            <input
              id="admin-password-input"
              data-testid="admin-password"
              type="password"
              autoComplete="off"
              placeholder="请输入管理员密码"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoFocus
            />
            {error && (
              <p className="admin-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="admin-primary" data-testid="admin-unlock">
              确认进入
            </button>
          </form>
        ) : section === 'finreport' ? (
          <AdminFinReportTab industry={industry} onFinReportChange={onFinReportChange} />
        ) : section === 'policy' ? (
          <PolicyAdminPanel
            password={password}
            chain={POLICY_CHAIN_BY_INDUSTRY[industry] || ''}
            industry={industry}
          />
        ) : section === 'report' ? (
          <AdminIndustryReportTab industry={industry} />
        ) : (
          <div className="admin-body">
            <div
              className={`admin-source-state ${status ? 'is-custom' : ''} ${
                localOnly || status?.localOnly ? 'is-local-only' : ''
              }`}
              data-testid="admin-source-state"
            >
              <span className="admin-state-dot" />
              <div>
                <b>
                  {status
                    ? localOnly || status.localOnly
                      ? '当前使用：仅本浏览器缓存（未写入后端）'
                      : sourceEmpty
                        ? '当前使用：上传数据（企业为空）'
                        : '当前使用：管理员上传数据包'
                    : '当前使用：系统内置数据'}
                </b>
                <small>
                  {status
                    ? `${status.fileName || (status.cleared ? '数据包已删除' : '（剩余上传文件）')} · ${statusCompanyCount} 家企业${
                        statusCompanyCount
                          ? ` / 地图展示 ${statusRelationCount} 条关系（落库为全量关系）`
                          : ''
                      } · 上传于 ${formatTime(status.uploadedAt)}${
                        localOnly || status.localOnly
                          ? ' · 未写入后端，前台页面不会展示'
                          : sourceEmpty
                            ? ' · 前台无可展示的企业数据'
                            : ''
                      }`
                    : '上传数据包后将整包替换当前产业链的产业图谱数据'}
                </small>
              </div>
            </div>
            {(localOnly || status?.localOnly) && (
              <p className="admin-error" role="alert" data-testid="admin-local-only">
                该数据包只保存在当前浏览器，尚未写入后端：前台产业图谱 /
                地图不会显示这批数据，其他浏览器也看不到。请确认后端服务已启动、网络稳定后重新导入。
              </p>
            )}

            <div className="admin-upload-zone">
              <input
                ref={fileRef}
                id="admin-atlas-zip"
                data-testid="admin-atlas-zip"
                type="file"
                accept=".zip,application/zip"
                onChange={handleZip}
                disabled={busy}
              />
              <label htmlFor="admin-atlas-zip">
                <strong>
                  {busy ? '正在解析数据包…' : `点击选择「${industry}」产业图谱数据包（.zip）`}
                </strong>
                <span>
                  一个压缩包里必须正好是约定的 {tableCount} 张表：{tableLabels}
                  （文件名可带产业链前缀与日期后缀）。表名对不上会立即停止解析并丢弃压缩包，
                  原有数据不受影响；校验通过后按 {ATLAS_ZIP_TABLE_COUNT} 张表
                  解析并整包覆盖该产业链的旧数据。
                </span>
              </label>
            </div>

            {job && (
              <section
                className={`admin-job-card is-${job.status}`}
                data-testid="admin-atlas-job"
                aria-live="polite"
              >
                <div className="admin-job-head">
                  <b title={job.fileName}>{job.fileName}</b>
                  <span className={`admin-job-badge is-${job.status}`}>
                    {job.status === 'running'
                      ? `${Math.round(job.percent)}%`
                      : job.status === 'done'
                        ? '导入完成'
                        : '已停止'}
                  </span>
                </div>
                <div
                  className="admin-progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(job.percent)}
                  aria-valuetext={job.stage}
                >
                  <div
                    className={`admin-progress-fill is-${job.status}`}
                    style={{ width: `${Math.max(0, Math.min(100, job.percent))}%` }}
                  />
                </div>
                <div className="admin-job-meta">
                  <span>{job.stage}</span>
                  <small>
                    压缩包 {formatSize(job.fileSize)} · 表进度 {job.tablesDone || 0} /{' '}
                    {job.tablesTotal || tableCount}
                  </small>
                </div>
                {job.problems?.length > 0 && (
                  <ul className="admin-job-problems">
                    {job.problems.map((problem) => (
                      <li key={problem} className="is-error">
                        {problem}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            <section className="admin-file-section" data-testid="admin-file-list">
              {backendHint && (
                <p className="admin-error" role="alert" data-testid="admin-backend-hint">
                  {backendHint}
                </p>
              )}
              <div className="admin-file-section-head">
                <h3>已上传数据包</h3>
                <span>{hasFiles ? `${displayRows.length} 个文件` : '暂无记录'}</span>
              </div>
              {hasFiles ? (
                <>
                  <ul className="admin-file-list">
                    {displayRows.map((record) => (
                      <li
                        className="admin-file-row"
                        key={`${record.source}-${record.id}`}
                        data-testid="admin-file-row"
                      >
                        <div className="admin-file-info">
                          <b title={record.fileName || record.name}>
                            {record.fileName || record.name}
                          </b>
                          <small>
                            <span className="admin-file-kind">{record.kind || '数据包'}</span>
                            {record.source === 'backend' ? '已落库 · ' : '仅本浏览器 · '}
                            {formatSize(record.size)} · {formatTime(record.uploadedAt)}
                            {record.companyCount
                              ? ` · ${record.companyCount} 家企业 / ${record.relationCount} 条关系`
                              : ''}
                          </small>
                        </div>
                        <div className="admin-file-actions">
                          <button
                            type="button"
                            className="admin-file-download"
                            data-testid="admin-file-download"
                            onClick={() => downloadOriginal(record)}
                          >
                            下载
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <div className="admin-file-danger">
                    {confirmDelete ? (
                      <>
                        <button
                          type="button"
                          className="admin-file-delete is-confirming"
                          data-testid="admin-package-delete-confirm"
                          disabled={busy}
                          onClick={handleDeletePackage}
                        >
                          确认删除并清空数据
                        </button>
                        <button
                          type="button"
                          className="admin-file-cancel"
                          data-testid="admin-package-delete-cancel"
                          disabled={busy}
                          onClick={() => setConfirmDelete(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="admin-file-delete"
                        data-testid="admin-package-delete"
                        disabled={busy}
                        title="永久删除该数据包并清空这条产业链的全部上传数据，不可恢复"
                        onClick={() => setConfirmDelete(true)}
                      >
                        删除数据包（清空全部数据）
                      </button>
                    )}
                    <small>删除是永久的：不进入回收站、不可恢复。</small>
                  </div>
                </>
              ) : (
                <p className="admin-file-empty">
                  上传数据包后，文件会显示在这里并可随时下载；删除数据包会清空该产业链的全部上传数据。
                </p>
              )}
              {archiveError && (
                <p className="admin-error" role="alert">
                  {archiveError}
                </p>
              )}
            </section>

            {syncing && (
              <p className="admin-syncing" role="status" data-testid="admin-syncing">
                <span className="admin-syncing-dot" aria-hidden="true" />
                {syncing}
              </p>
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
            <p className="admin-hint">
              数据包内 11 张表及其口径：企业信息表（企业名称 / 统一社会信用代码 / 一级环节 /
              二级环节 / 三级环节（集成电路专有）/ 省 / 市 / 上市标识 / 分层 / 科技资质标识列）、
              企业关系（客户 / 供应商按「供应方 → 需求方」还原，另有股权_股东 / 股权_对外投资）、
              企业营销信息表（营销状态与各级别档位的唯一来源）、资本市场波动表（交易所 /
              资本波动类型 / 受理日期）、项目信息表（项目类型 / 项目名称 / 项目开始时间）、
              招投标信息表（角色类型 / 项目名称 / 中标金额）、债券信息表（债券名称 / 发行人 /
              受理日期）、产业链骨架表（行业 / 序号 / 一级环节 / 二级环节，决定环节展示顺序）、
              科技型企业评级 / 普惠授信额度与展会信息（随包校验与归档）；科技型企业资质 （高新技术 /
              科技型中小 /
              专精特新等）从企业信息表的“标识”列读取。后端数据服务连接时数据包原件与解析结果
              落库（整包覆盖），未连接时退回浏览器
              <button
                type="button"
                className="admin-hint-link"
                data-testid="upload-history-entry"
                onClick={() => setHistoryStage('auth')}
              >
                本地存储
              </button>
              。
            </p>
          </div>
        )}
      </section>
      {historyStage === 'auth' && (
        <UploadHistoryAuthModal
          onCancel={() => setHistoryStage('closed')}
          onVerified={() => setHistoryStage('open')}
        />
      )}
      {historyStage === 'open' && <UploadHistoryModal onClose={() => setHistoryStage('closed')} />}
    </div>
  );
}
