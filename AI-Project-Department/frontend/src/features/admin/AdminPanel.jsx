import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ADMIN_PASSWORD,
  applyCompanyDetails,
  attachTopShareholders,
  buildDataSourceWorkbook,
  buildTemplateWorkbook,
  clearAtlasOverride,
  mergeAtlasPayloads,
  parseAtlasUploads,
  readAtlasOverride,
  saveAtlasOverride,
  workbookToArrayBuffer,
} from './atlasDataSource';
import {
  buildCompanyDetailMap,
  buildLegacyEntries,
  classifyUploadFile,
  deleteCompanyDetails,
  deleteUploadedFile,
  getUploadedFile,
  listUploadedFiles,
  readCompanyDetails,
  saveCompanyDetails,
  saveUploadedFiles,
} from './atlasUploadArchive';
import {
  atlasBackendAvailable,
  deleteAtlasFile,
  deleteAtlasGroup,
  fetchAtlasFileContent,
  fetchAtlasMerged,
  listAtlasFiles,
  listAtlasTrash,
  purgeAtlasTrash,
  purgeAtlasTrashAll,
  restoreAtlasTrash,
  uploadAtlasFile,
} from './atlasBackend';
import { parseUploadsInWorker, parseWorkerSupported } from './atlasParseClient';
import AdminFinReportTab from './AdminFinReportTab';
import PolicyAdminPanel from '../policyNew/PolicyAdminPanel';

// 顶层产业名 → 政策赛道（与政策页口径一致）。
const POLICY_CHAIN_BY_INDUSTRY = {
  '储能产业': '储能',
  '电力装备（含储能）': '储能',
  '算力产业': '算力',
  '集成电路': '集成电路',
};
import './AdminPanel.css';

const EXCEL_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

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
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

// 大表解析是同步 CPU 操作：先让浏览器把进度渲染出来，再继续下一步。
const yieldToPaint = () =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });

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
  const [progress, setProgress] = useState('');
  const [status, setStatus] = useState(() => readAtlasOverride(industry));
  const [archiveFiles, setArchiveFiles] = useState([]);
  const [backendFiles, setBackendFiles] = useState(null);
  const [backendHint, setBackendHint] = useState('');
  const [archiveError, setArchiveError] = useState('');
  const [pendingDelete, setPendingDelete] = useState('');
  const [trash, setTrash] = useState({ files: [], retentionDays: 0, count: 0 });
  const [trashOpen, setTrashOpen] = useState(false);
  const [pendingPurge, setPendingPurge] = useState('');
  const [syncing, setSyncing] = useState('');
  const fileRef = useRef(null);

  // 按后端合并结果刷新本地缓存与面板状态，返回剩余数据规模（删除/同步共用）。
  const reloadFromBackend = useCallback(async () => {
    const merged = await fetchAtlasMerged(industry);
    if (merged?.data) {
      const cleared = Boolean(merged.cleared);
      const saved = saveAtlasOverride(industry, {
        fileName: cleared ? '' : merged.fileName || '（剩余上传文件）',
        cleared,
        data: merged.data,
        uploadedAt: merged.uploadedAt,
      });
      const companies = merged.data.companies || [];
      await saveCompanyDetails(industry, companies);
      setStatus({ ...saved, data: merged.data });
      // 关系数按展示口径统计：两端都在剩余企业里的关系才会上图。
      const names = new Set(companies.map((company) => String(company.name || '').trim()));
      const relations = (merged.data.relations || []).filter(
        (relation) =>
          names.has(String(relation.from || '').trim()) &&
          names.has(String(relation.to || '').trim()),
      ).length;
      return { companies: companies.length, relations, files: (merged.files || []).length };
    }
    // 后端没有任何文件（已恢复默认）：清空本地缓存，回到内置静态数据。
    clearAtlasOverride(industry);
    await deleteCompanyDetails(industry);
    setStatus(null);
    return { companies: 0, relations: 0, files: 0 };
  }, [industry]);

  // 早期上传只留下识别串；若同名原件已归档，则不再重复展示重建条目。
  // 已全部删除（cleared）时 fileName 为空，不再从识别串倒推出假文件行。
  // 后端文件对象用 fileName 字段，本地归档用 name，两者都要参与去重。
  const archivedNames = new Set(
    [...archiveFiles, ...(backendFiles || [])]
      .map((record) => record.name || record.fileName)
      .filter(Boolean),
  );
  const legacyFiles = status?.cleared
    ? []
    : buildLegacyEntries(status?.fileName).filter((entry) => !archivedNames.has(entry.name));

  useEffect(() => {
    setUnlocked(false);
    setPassword('');
    setError('');
    setMessage('');
    setArchiveFiles([]);
    setBackendFiles(null);
    setBackendHint('');
    setArchiveError('');
    setPendingDelete('');
    setTrash({ files: [], retentionDays: 0, count: 0 });
    setTrashOpen(false);
    setPendingPurge('');
    setSyncing('');
  }, [industry]);

  // 详情长文本存在 IndexedDB：读取存档后补回企业简介 / 主营业务 / 实控人 / 高管。
  useEffect(() => {
    let active = true;
    const raw = readAtlasOverride(industry);
    setStatus(raw);
    if (raw?.data) {
      readCompanyDetails(industry)
        .then((details) => {
          if (active) setStatus({ ...raw, data: applyCompanyDetails(raw.data, details) });
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [industry, unlocked]);

  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    listUploadedFiles(industry)
      .then((files) => active && setArchiveFiles(files))
      .catch(
        (failure) => active && setArchiveError(`读取文件清单失败：${failure?.message || failure}`),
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
        // 探测失败时不要静默显示空清单 —— 用户会以为文件都没了。
        if (active) {
          setBackendFiles([]);
          setBackendHint('数据服务未响应，下面的文件清单与回收站可能不是最新，请稍后重试或检查服务。');
        }
        return;
      }
      try {
        const files = await listAtlasFiles(industry);
        if (active) {
          setBackendFiles(files);
          setBackendHint('');
        }
        // 回收站条数与文件清单同源：解锁即加载，供「最近删除」区块展示。
        listAtlasTrash(industry)
          .then((result) => active && setTrash(result))
          .catch(() => {});
        // 后端文件更新时间晚于本地缓存 → 说明别处（含本机另一次上传）已重传，
        // 本地缓存的解析结果（例如旧口径的一级/二级环节）必须被覆盖。
        const latest = files.reduce(
          (max, file) => Math.max(max, Date.parse(file.uploadedAt || '') || 0),
          0,
        );
        const local = readAtlasOverride(industry);
        const localAt = Date.parse(local?.uploadedAt || '') || 0;
        if (active && (!local || latest > localAt)) {
          await reloadFromBackend();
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

  const handleFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    setBusy(true);
    setError('');
    setMessage('');
    setArchiveError('');
    try {
      // 先留存原件（Blob 复制自 ArrayBuffer），再解析，避免解析过程影响二进制内容。
      const uploads = [];
      for (const file of files) {
        uploads.push({ name: file.name, buffer: await file.arrayBuffer() });
      }

      // 逐文件解析：每个文件只整表转换一次（大表一次就要数十秒），
      // 优先放后台线程，主线程不冻结；结果在前端合并，不再重复解析全部文件。
      let parsedFiles = null;
      if (parseWorkerSupported()) {
        try {
          const results = await parseUploadsInWorker(uploads, industry, {
            onProgress: ({ index, total, name }) =>
              setProgress(
                total > 1 ? `正在解析 ${name}（${index + 1}/${total}）…` : `正在解析 ${name}…`,
              ),
          });
          parsedFiles = results.map((result) => ({
            name: result.name,
            recognized: result.recognized,
            data: result.data,
          }));
        } catch (failure) {
          // 后台线程不可用（打包/浏览器限制）→ 回退主线程解析。
          console.warn('[atlas] 回退主线程解析：', failure?.message || failure);
          parsedFiles = null;
        }
      }
      if (!parsedFiles) {
        parsedFiles = [];
        for (let index = 0; index < uploads.length; index += 1) {
          const upload = uploads[index];
          setProgress(
            uploads.length > 1
              ? `正在解析 ${upload.name}（${index + 1}/${uploads.length}）…`
              : `正在解析 ${upload.name}…`,
          );
          await yieldToPaint();
          const parsed = parseAtlasUploads([upload], industry, { allowEmptyCompanies: true });
          parsedFiles.push({
            name: upload.name,
            recognized: parsed.recognized,
            data: parsed.data,
          });
        }
      }

      const perFile = parsedFiles.map((result, index) => ({
        name: result.name,
        kind: classifyUploadFile(result.name),
        buffer: uploads[index]?.buffer,
        uploadedAt: new Date().toISOString(),
        parsed: {
          companies: result.data?.companies || [],
          relations: result.data?.relations || [],
          capitalEvents: result.data?.capitalEvents || [],
          projectEvents: result.data?.projectEvents || [],
          biddingEvents: result.data?.biddingEvents || [],
          bondEvents: result.data?.bondEvents || [],
          marketingRecords: result.data?.marketingRecords || [],
          chainOrder: result.data?.chainOrder || [],
          recognized: result.recognized || [],
        },
        enriched: attachTopShareholders(result.data),
        details: buildCompanyDetailMap(result.data?.companies || []),
      }));

      // 合并多文件：企业按名称去重、关系按两端在链裁剪，口径与整批解析一致。
      setProgress('正在合并企业与关系数据…');
      await yieldToPaint();
      const merged = mergeAtlasPayloads(
        perFile.map((item) => item.parsed),
        industry,
        perFile.map((item) => item.parsed.recognized?.[0] || item.name),
      );
      const mergedEnriched = attachTopShareholders(merged.data);

      // 落后端数据库（可用时）：PUT 原件 + POST 解析结果，同名文件整包覆盖。
      let backendSaved = false;
      let backendNote = '';
      if (await atlasBackendAvailable()) {
        try {
          setProgress('正在写入后端数据库…');
          for (const item of perFile) {
            await uploadAtlasFile(industry, item, {
              data: item.enriched,
              details: item.details,
            });
          }
          backendSaved = true;
        } catch (failure) {
          backendNote = `后端落库失败（${failure?.message || failure}），本次仅保存到本浏览器。`;
        }
      } else {
        backendNote = '后端数据服务未连接，本次仅保存到本浏览器。';
      }

      // 本地缓存：后端落库成功时以后端合并数据为准（含其他文件/其他浏览器上传的），
      // 否则用本次前端合并结果 —— 保证刷新后读到的缓存与权威数据一致。
      let finalData;
      let finalFileName;
      let finalUploadedAt;
      if (backendSaved) {
        const remote = await fetchAtlasMerged(industry);
        finalData = remote?.data || merged.data;
        finalFileName = remote?.fileName || perFile.map((item) => item.name).join(' + ');
        finalUploadedAt = remote?.uploadedAt || new Date().toISOString();
        await saveCompanyDetails(industry, attachTopShareholders(finalData).companies || []);
      } else {
        finalData = merged.data;
        finalFileName = merged.recognized.join(' + ') || uploads.map((u) => u.name).join(' + ');
        finalUploadedAt = new Date().toISOString();
        await saveCompanyDetails(industry, mergedEnriched.companies || []);
      }
      const saved = saveAtlasOverride(industry, {
        fileName: finalFileName,
        data: finalData,
        uploadedAt: finalUploadedAt,
      });
      setStatus({ ...saved, data: finalData });

      // 原件仍归档到 IndexedDB（后端不可用时的离线回退）。
      let archiveNote = '';
      try {
        await saveUploadedFiles(
          industry,
          uploads.map((upload) => ({
            name: upload.name,
            size: upload.buffer?.byteLength || 0,
            uploadedAt: new Date().toISOString(),
            blob: new Blob([upload.buffer], { type: EXCEL_TYPE }),
          })),
        );
        setArchiveFiles(await listUploadedFiles(industry));
      } catch (failure) {
        const reason = failure?.message || String(failure);
        setArchiveError(`原件归档失败：${reason}`);
        archiveNote = '（原件归档失败，可在下方下载由解析数据重建的文件）';
      }
      if (backendSaved) setBackendFiles(await listAtlasFiles(industry));

      const summary = {
        companies: (merged.data.companies || []).length,
        relations: merged.summary.relationCount,
        capital: (merged.data.capitalEvents || []).length,
        projects: (merged.data.projectEvents || []).length,
        bidding: (merged.data.biddingEvents || []).length,
        bond: (merged.data.bondEvents || []).length,
        marketing: (merged.data.marketingRecords || []).length,
      };
      const backendLine = backendSaved
        ? '已落后端数据库，同名文件自动覆盖，其他浏览器访问同一数据源。'
        : backendNote;
      const emptyLine = summary.companies
        ? ''
        : '本次没有企业信息表数据（当前只有关系表 / 事件表），地图暂无企业点位，请再上传企业信息表。';
      setMessage(
        `导入成功：本次 ${summary.companies} 家企业 / ${summary.relations} 条关系${
          summary.capital ? ` / ${summary.capital} 条资本市场波动` : ''
        }${summary.projects ? ` / ${summary.projects} 个重大项目` : ''}${
          summary.bidding ? ` / ${summary.bidding} 条招投标` : ''
        }${summary.bond ? ` / ${summary.bond} 条债券发行` : ''}${
          summary.marketing ? ` / ${summary.marketing} 家营销状态` : ''
        }。${backendLine}${emptyLine}产业图谱已切换为上传数据源。${archiveNote}`,
      );
      onDataSourceChange?.();
    } catch (failure) {
      setError(`导入失败：${failure?.message || String(failure)}`);
    } finally {
      setBusy(false);
      setProgress('');
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const downloadTemplate = () => {
    try {
      const buffer = workbookToArrayBuffer(buildTemplateWorkbook(industry));
      triggerDownload(
        new Blob([buffer], { type: EXCEL_TYPE }),
        `${industry}-产业图谱上传模板.xlsx`,
      );
    } catch (failure) {
      setError(`模板生成失败：${failure?.message || String(failure)}`);
    }
  };

  const downloadOriginal = async (record) => {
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
      setArchiveError(`下载失败：${failure?.message || String(failure)}`);
    }
  };

  const downloadLegacy = (entry) => {
    try {
      if (!status?.data) throw new Error('当前数据源已恢复默认，无可导出的上传数据');
      const workbook = buildDataSourceWorkbook(status.data, industry);
      const buffer = workbookToArrayBuffer(workbook);
      const safeName = entry.name.replace(/[\\/:*?"<>|]/g, '_');
      triggerDownload(
        new Blob([buffer], { type: EXCEL_TYPE }),
        `${safeName.replace(/\.xlsx?$/i, '')}-解析重建.xlsx`,
      );
    } catch (failure) {
      setArchiveError(`下载失败：${failure?.message || String(failure)}`);
    }
  };

  const downloadCurrentData = () => {
    try {
      if (!status?.data) throw new Error('当前数据源已恢复默认，无可导出的数据');
      const workbook = buildDataSourceWorkbook(status.data, industry);
      const buffer = workbookToArrayBuffer(workbook);
      triggerDownload(
        new Blob([buffer], { type: EXCEL_TYPE }),
        `${industry}-当前产业图谱数据源.xlsx`,
      );
    } catch (failure) {
      setArchiveError(`导出失败：${failure?.message || String(failure)}`);
    }
  };

  // 后端不可用时的本地兜底：用剩余原件重新解析，保证缓存与剩余文件一致。
  const reloadFromLocal = async () => {
    const remaining = await listUploadedFiles(industry);
    const uploads = [];
    for (const record of remaining) {
      if (record?.blob)
        uploads.push({ name: record.name, buffer: await record.blob.arrayBuffer() });
    }
    if (!uploads.length) {
      clearAtlasOverride(industry);
      await deleteCompanyDetails(industry);
      setStatus(null);
      return { companies: 0, relations: 0, files: remaining.length };
    }
    const parsed = parseAtlasUploads(uploads, industry, { allowEmptyCompanies: true });
    const enriched = attachTopShareholders(parsed.data);
    const saved = saveAtlasOverride(industry, {
      fileName: parsed.recognized.join(' + ') || uploads.map((item) => item.name).join(' + '),
      data: parsed.data,
    });
    await saveCompanyDetails(industry, enriched.companies);
    setStatus({ ...saved, data: parsed.data });
    const names = new Set(
      (parsed.data.companies || []).map((company) => String(company.name || '').trim()),
    );
    const relations = (parsed.data.relations || []).filter(
      (relation) =>
        names.has(String(relation.from || '').trim()) &&
        names.has(String(relation.to || '').trim()),
    ).length;
    return {
      companies: parsed.data.companies?.length || 0,
      relations,
      files: remaining.length,
    };
  };

  const handleDeleteFile = async (record) => {
    const name = record.fileName || record.name;
    const kind = record.kind || '';
    setBusy(true);
    setError('');
    setMessage('');
    setArchiveError('');
    try {
      if (record.source === 'backend') {
        await deleteAtlasFile(record.id);
      }
      // 同名本地原件一并移除，避免后端离线时又从 IndexedDB 读回旧文件。
      const locals = await listUploadedFiles(industry);
      for (const local of locals.filter((item) => item.name === name)) {
        await deleteUploadedFile(local.id);
      }

      const backendUp = await atlasBackendAvailable();
      // 合并数据有几十 MB，重新拉取要几秒：明确告诉用户「正在同步」，
      // 否则列表仍显示旧规模，容易被当成没删掉。
      setSyncing('正在同步前台数据…');
      const summary = backendUp ? await reloadFromBackend() : await reloadFromLocal();
      setSyncing('');

      setArchiveFiles(await listUploadedFiles(industry));
      if (backendUp) {
        setBackendFiles(await listAtlasFiles(industry));
        setTrash(await listAtlasTrash(industry).catch(() => trash));
      }
      setPendingDelete('');

      const effect =
        kind === '企业信息表'
          ? '该表带来的企业已全部清空。'
          : kind === '关系表'
            ? '该表带来的供销 / 股东等关系已移除。'
            : kind === '资本市场波动表'
              ? '该表带来的资本市场波动事件已移除（地图标签与详情卡不再显示）。'
              : kind === '项目信息表'
                ? '该表带来的重大项目信息已移除（「参与重大项目」标签与详情卡不再显示）。'
                : kind === '企业营销信息表'
                  ? '该表带来的营销状态已移除（地图营销标签条与详情卡不再显示这些企业的营销状态）。'
                  : kind === '产业链骨架'
                    ? '一级环节顺序改回按企业信息表里的行序排列（可重新上传骨架表恢复）。'
                    : '该表的数据已移除。';
      const tail = summary.files
        ? `剩余 ${summary.files} 份上传文件：${summary.companies} 家企业 / ${summary.relations} 条关系，前台已刷新。`
        : '当前产业链已无上传文件，前台不再展示企业 / 关系数据（可点「恢复默认数据」回到系统内置数据）。';
      const recoverable =
        record.source === 'backend'
          ? `该表已移入回收站，${trash.retentionDays || 30} 天内可在下方「最近删除」里恢复。`
          : '';
      setMessage(`已删除「${name}」。${effect}${tail}${recoverable}`);
      onDataSourceChange?.();
    } catch (failure) {
      setError(`删除失败：${failure?.message || String(failure)}`);
    } finally {
      setBusy(false);
      setSyncing('');
    }
  };

  // 回收站：恢复一份文件后前台要重新拉一次合并数据，与删除走同一条同步路径。
  const handleRestoreTrash = async (item) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await restoreAtlasTrash(item.id);
      setSyncing('正在同步前台数据…');
      const summary = await reloadFromBackend();
      setSyncing('');
      setBackendFiles(await listAtlasFiles(industry));
      setTrash(await listAtlasTrash(industry));
      const note = result?.overwrote
        ? '原同名文件已被这份恢复件覆盖（旧的那份转存进回收站）。'
        : '';
      setMessage(
        `已恢复「${item.fileName}」。${note}当前共 ${summary.files} 份上传文件：${summary.companies} 家企业 / ${summary.relations} 条关系，前台已刷新。`,
      );
      onDataSourceChange?.();
    } catch (failure) {
      setError(`恢复失败：${failure?.message || String(failure)}`);
    } finally {
      setBusy(false);
      setSyncing('');
    }
  };

  const handlePurgeTrash = async (item) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await purgeAtlasTrash(item.id);
      setTrash(await listAtlasTrash(industry));
      setPendingPurge('');
      setMessage(`已彻底删除「${item.fileName}」，该操作不可恢复。`);
    } catch (failure) {
      setError(`彻底删除失败：${failure?.message || String(failure)}`);
    } finally {
      setBusy(false);
    }
  };

  const handlePurgeAllTrash = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await purgeAtlasTrashAll(industry);
      setTrash(await listAtlasTrash(industry));
      setPendingPurge('');
      setMessage(`已清空回收站，彻底删除 ${result?.purged ?? 0} 份文件，该操作不可恢复。`);
    } catch (failure) {
      setError(`清空回收站失败：${failure?.message || String(failure)}`);
    } finally {
      setBusy(false);
    }
  };

  const resetDataSource = async () => {
    clearAtlasOverride(industry);
    deleteCompanyDetails(industry);
    setStatus(null);
    setError('');
    setPendingDelete('');
    setMessage('');
    let backendNote = '';
    try {
      if (await atlasBackendAvailable()) {
        const result = await deleteAtlasGroup(industry);
        backendNote = `后端已清除 ${result?.deleted ?? 0} 个文件；`;
        setBackendFiles(await listAtlasFiles(industry));
      }
    } catch {
      backendNote = '后端清除失败（服务未连接或已下线）；';
    }
    setMessage(
      `${backendNote}已恢复为系统默认数据源，前台展示内置产业链数据。浏览器本地留存的原件仍在清单中，可逐条删除。`,
    );
    onDataSourceChange?.();
  };

  // 文件清单：后端已落库的文件为权威条目（跨浏览器共享），本地 IndexedDB 条目补足差异。
  const remoteByName = new Map((backendFiles || []).map((file) => [file.fileName, file]));
  const displayRows = [
    ...(backendFiles || []).map((file) => ({ ...file, source: 'backend' })),
    ...archiveFiles
      .filter((record) => !remoteByName.has(record.name))
      .map((record) => ({ ...record, source: 'local' })),
  ];

  const hasFiles = displayRows.length > 0 || legacyFiles.length > 0;

  // 当前上传数据源规模：企业为 0 时前台地图/图谱没有任何企业可展示。
  const statusCompanyCount = status?.data?.companies?.length || 0;
  const statusRelationCount = status?.data?.relations?.length || 0;
  const sourceEmpty = Boolean(status) && statusCompanyCount === 0;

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
              {industry} · {section === 'finreport' ? '财报分析数据源' : section === 'policy' ? '政策库' : '产业图谱数据源'}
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
        ) : (
          <div className="admin-body">
            <div className={`admin-source-state ${status ? 'is-custom' : ''}`}>
              <span className="admin-state-dot" />
              <div>
                <b>
                  {status
                    ? sourceEmpty
                      ? '当前使用：上传数据（企业为空）'
                      : '当前使用：管理员上传数据'
                    : '当前使用：系统默认数据'}
                </b>
                <small>
                  {status
                    ? `${status.fileName || (status.cleared ? '上传文件已全部删除' : '（剩余上传文件）')} · ${statusCompanyCount} 家企业${
                        statusCompanyCount ? ` / ${statusRelationCount} 条关系` : ''
                      } · 上传于 ${formatTime(status.uploadedAt)}${
                        sourceEmpty ? ' · 前台无可展示的企业数据' : ''
                      }`
                    : '上传 Excel 后将覆盖当前产业链的产业图谱数据'}
                </small>
              </div>
            </div>

            <div className="admin-upload-zone">
              <input
                ref={fileRef}
                id="admin-excel-file"
                data-testid="admin-excel-file"
                type="file"
                accept=".xlsx,.xls"
                multiple
                onChange={handleFiles}
                disabled={busy}
              />
              <label htmlFor="admin-excel-file">
                <strong>
                  {busy ? progress || '正在解析文件…' : '点击选择 Excel 文件（可多选）'}
                </strong>
                <span>
                  企业信息表（企业名称 / 一级环节 / 二级环节 / 三级环节（集成电路）/ 省 / 市 /
                  上市（或上市标识）/ 分层（或客户分层））、关系表（客户 /
                  供应商）、资本市场波动表（交易所 / 资本波动类型 / 受理日期）、项目信息表（项目类型
                  / 项目名称 / 项目开始时间）、企业营销信息表（已营销 / 营销中 / 已开户 / 已存款 /
                  有存款 / 已贷款 / 有贷款 / 存在中收 / 有重点产品结算 / 重点结算产品类型 +
                  各级别或档位） 与产业链骨架表（行业 / 序号 / 一级环节 / 二级环节 /
                  三级环节）可一起或分开上传
                </span>
              </label>
            </div>

            <section className="admin-file-section" data-testid="admin-file-list">
              {backendHint && (
                <p className="admin-error" role="alert" data-testid="admin-backend-hint">
                  {backendHint}
                </p>
              )}
              <div className="admin-file-section-head">
                <h3>已上传文件清单</h3>
                <span>
                  {hasFiles ? `${displayRows.length + legacyFiles.length} 份` : '暂无记录'}
                </span>
              </div>
              {hasFiles ? (
                <ul className="admin-file-list">
                  {displayRows.map((record) => {
                    const rowKey = `${record.source}-${record.id}`;
                    return (
                      <li className="admin-file-row" key={rowKey} data-testid="admin-file-row">
                        <div className="admin-file-info">
                          <b title={record.fileName || record.name}>
                            {record.fileName || record.name}
                          </b>
                          <small>
                            <span className="admin-file-kind">{record.kind}</span>
                            {record.source === 'backend' ? '已落库 · ' : ''}
                            {formatSize(record.size)} · {formatTime(record.uploadedAt)} · 原件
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
                          {pendingDelete === rowKey ? (
                            <>
                              <button
                                type="button"
                                className="admin-file-delete is-confirming"
                                data-testid="admin-file-delete-confirm"
                                disabled={busy}
                                onClick={() => handleDeleteFile(record)}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="admin-file-cancel"
                                data-testid="admin-file-delete-cancel"
                                disabled={busy}
                                onClick={() => setPendingDelete('')}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="admin-file-delete"
                              data-testid="admin-file-delete"
                              disabled={busy}
                              title="删除该表及其解析数据（先放入回收站，可恢复），前台立即生效"
                              onClick={() => setPendingDelete(rowKey)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                  {legacyFiles.map((entry) => (
                    <li className="admin-file-row" key={entry.id} data-testid="admin-file-row">
                      <div className="admin-file-info">
                        <b title={entry.name}>{entry.name}</b>
                        <small>
                          <span className="admin-file-kind">{entry.kind}</span>
                          {entry.recognized ? `${entry.recognized} · ` : ''}早期上传未留存原件
                        </small>
                      </div>
                      <button
                        type="button"
                        className="admin-file-download"
                        data-testid="admin-file-download"
                        onClick={() => downloadLegacy(entry)}
                      >
                        下载重建
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="admin-file-empty">上传 Excel 后，文件会显示在这里并可随时下载。</p>
              )}
              {archiveError && (
                <p className="admin-error" role="alert">
                  {archiveError}
                </p>
              )}
            </section>

            <section className="admin-file-section admin-trash-section" data-testid="admin-trash">
              <div className="admin-file-section-head">
                <h3>
                  最近删除
                  {trash.count ? <span className="admin-trash-badge">{trash.count}</span> : null}
                </h3>
                <button
                  type="button"
                  className="admin-trash-toggle"
                  data-testid="admin-trash-toggle"
                  onClick={() => setTrashOpen((open) => !open)}
                  disabled={busy}
                >
                  {trashOpen ? '收起' : trash.count ? '展开' : '查看'}
                </button>
              </div>
              <p className="admin-trash-note">
                删除的文件会先放进回收站，{trash.retentionDays || 30} 天内可原样恢复（含原件与解析结果）；
                彻底删除后不可恢复。
              </p>
              {trashOpen &&
                (trash.count ? (
                  <>
                    <ul className="admin-file-list">
                      {trash.files.map((item) => (
                        <li
                          className="admin-file-row is-trash"
                          key={item.id}
                          data-testid="admin-trash-row"
                        >
                          <div className="admin-file-info">
                            <b title={item.fileName}>{item.fileName}</b>
                            <small>
                              <span className="admin-file-kind">{item.kind || '未识别类型'}</span>
                              {item.companyCount
                                ? `${item.companyCount} 家企业 / ${item.recordCount} 条记录 · `
                                : ''}
                              {formatSize(item.size)} · 删除于 {formatTime(item.deletedAt)}
                            </small>
                          </div>
                          <div className="admin-file-actions">
                            {pendingPurge === item.id ? (
                              <>
                                <button
                                  type="button"
                                  className="admin-file-delete is-confirming"
                                  data-testid="admin-trash-purge-confirm"
                                  disabled={busy}
                                  onClick={() => handlePurgeTrash(item)}
                                >
                                  确认彻底删除
                                </button>
                                <button
                                  type="button"
                                  className="admin-file-cancel"
                                  disabled={busy}
                                  onClick={() => setPendingPurge('')}
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="admin-file-restore"
                                  data-testid="admin-trash-restore"
                                  disabled={busy}
                                  onClick={() => handleRestoreTrash(item)}
                                >
                                  恢复
                                </button>
                                <button
                                  type="button"
                                  className="admin-file-delete"
                                  data-testid="admin-trash-purge"
                                  disabled={busy}
                                  title="从数据库彻底删除，不可恢复"
                                  onClick={() => setPendingPurge(item.id)}
                                >
                                  彻底删除
                                </button>
                              </>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="admin-ghost danger admin-trash-clear"
                      data-testid="admin-trash-clear"
                      disabled={busy}
                      onClick={handlePurgeAllTrash}
                    >
                      清空回收站（{trash.count} 份，不可恢复）
                    </button>
                  </>
                ) : (
                  <p className="admin-file-empty">回收站是空的。</p>
                ))}
            </section>

            {syncing && (
              <p className="admin-syncing" role="status" data-testid="admin-syncing">
                <span className="admin-syncing-dot" aria-hidden="true" />
                {syncing}
              </p>
            )}

            <div className="admin-actions">
              <button type="button" className="admin-ghost" onClick={downloadTemplate}>
                下载上传模板
              </button>
              <button
                type="button"
                className="admin-ghost"
                data-testid="admin-export-current"
                onClick={downloadCurrentData}
                disabled={!status}
              >
                导出当前数据源
              </button>
              <button
                type="button"
                className="admin-ghost danger"
                onClick={resetDataSource}
                disabled={!status}
              >
                恢复默认数据
              </button>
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
            <p className="admin-hint">
              字段口径参照《储能__企业信息表》：企业名称 / 统一社会信用代码 / 一级环节 / 二级环节 /
              三级环节（集成电路专有：企业优先挂三级环节，没填三级的才挂二级）/ 省 / 市 /
              上市（或上市标识）/ 分层（或客户分层）/
              主营技术定位（没有一级、二级环节列的老模板会回退到「主要环节 /
              全部环节」）；关系表参照《储能_企业关系表》的「客户」「供应商」分表，按「供应方 →
              需求方」统一还原。资本市场波动表按「统一社会信用代码 →
              工商全称」匹配企业，供地图拓客的
              「资本市场波动」标签筛选与企业详情卡展示；项目信息表（工商全称 / 项目类型 / 项目名称 /
              项目开始时间 /
              备注）同样按信用代码或工商全称挂到企业，供「参与重大项目」标签筛选与详情卡展示；
              企业营销信息表（企业名称 / 信用代码 / 已营销或营销中 / 已开户 / 已存款或有存款 /
              已贷款或有贷款 / 存在中收 / 有重点产品结算或重点结算产品类型 + 存款级别或档位 /
              贷款级别或档位 / 中收级别 /
              重点产品结算级别）是营销状态的唯一来源：地图「营销状态」标签条按表筛选，
              上传了营销表的产业链以表为准（算力产业也不再使用内置演示数据），
              详情卡展示各阶段与级别，表里没有的企业即「未营销」； 产业链骨架表（行业 / 序号 /
              一级环节 / 二级环节）决定一级、二级环节的展示顺序 —— 序号 1、2、3…
              就是从上游到下游的排列，企业表里的行序不再作数；
              后端数据服务连接时，文件原件与解析结果落库
              （同名文件覆盖，全站共享）；未连接时退回浏览器本地存储。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
