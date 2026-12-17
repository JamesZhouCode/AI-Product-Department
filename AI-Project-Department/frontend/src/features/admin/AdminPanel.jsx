import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ADMIN_PASSWORD,
  applyCompanyDetails,
  attachTopShareholders,
  clearAtlasOverride,
  mergeAtlasPayloads,
  parseAtlasUploads,
  readAtlasOverride,
  saveAtlasOverride,
} from './atlasDataSource';
import {
  buildCompanyDetailMap,
  deleteCompanyDetails,
  deleteUploadedFile,
  getUploadedFile,
  listUploadedFiles,
  readCompanyDetails,
  saveCompanyDetails,
  saveUploadedFiles,
} from './atlasUploadArchive';
import {
  ATLAS_ZIP_TABLE_COUNT,
  ATLAS_ZIP_TABLES,
  extractZipEntry,
  readZipEntries,
  validateZipTables,
} from './atlasZipPackage';
import {
  atlasBackendAvailable,
  deleteAtlasGroup,
  fetchAtlasFileContent,
  fetchAtlasMerged,
  listAtlasFiles,
  uploadAtlasPayload,
  uploadAtlasZip,
} from './atlasBackend';
import { parseUploadsInWorker, parseWorkerSupported } from './atlasParseClient';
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

const ZIP_TYPE = 'application/zip';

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

// 大表解析是同步 CPU 操作：先让浏览器把进度渲染出来，再继续下一步。
const yieldToPaint = () =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });

// 进度权重：读目录 2 / 表名校验 7 / 解压 11 / 解析 66 / 合并 4 / 落库 7 / 同步 3。
const P_CHECK = 9;
const P_UNZIP_END = 20;
const P_PARSE_END = 86;
const P_MERGE_END = 90;
const P_UPLOAD_END = 97;

/**
 * 解析数据包：读目录 → 校验 11 张表名 → 逐张解压 → 逐张解析。
 * 表名不对直接抛错（压缩包不会被上传，库里数据一点不动）。
 */
async function parseAtlasZip(buffer, industry, onStage = () => {}) {
  const { entries } = readZipEntries(buffer);
  const check = validateZipTables(entries);
  if (!check.ok) {
    const failure = new Error(check.problems.join('；'));
    failure.zipProblems = check.problems;
    failure.zipCheck = check;
    throw failure;
  }
  onStage({
    percent: P_CHECK,
    stage: `表名校验通过：${check.tableCount} / ${ATLAS_ZIP_TABLE_COUNT} 张`,
    tablesDone: 0,
    tablesTotal: check.tableCount,
  });

  // 解压：11 张表合计几十 MB，实测 <1 秒；进度按张数推进。
  const uploads = [];
  for (let index = 0; index < check.tables.length; index += 1) {
    const table = check.tables[index];
    const bytes = await extractZipEntry(buffer, table);
    uploads.push({ name: table.shortName, buffer: bytes, size: bytes.length });
    onStage({
      percent: P_CHECK + ((P_UNZIP_END - P_CHECK) * (index + 1)) / check.tables.length,
      stage: `正在解压 ${index + 1}/${check.tables.length}：${table.shortName}`,
    });
  }

  // 解析：进度按「已完成的表体积」加权 —— 关系表 14 MB、骨架表 10 KB，
  // 按张数平均会让人误以为卡住。
  const totalBytes = uploads.reduce((sum, item) => sum + Math.max(1, item.size || 1), 0);
  const progressFor = (index, count, name) => {
    const doneBytes = uploads
      .slice(0, index)
      .reduce((sum, item) => sum + Math.max(1, item.size || 1), 0);
    onStage({
      percent: P_UNZIP_END + ((P_PARSE_END - P_UNZIP_END) * doneBytes) / totalBytes,
      stage: `正在解析 ${index + 1}/${count} 张表：${name}`,
      tablesDone: index,
      tablesTotal: count,
    });
  };

  let parsedFiles = null;
  if (parseWorkerSupported()) {
    try {
      const results = await parseUploadsInWorker(uploads, industry, {
        onProgress: ({ index, total, name }) => progressFor(index, total, name),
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
      progressFor(index, uploads.length, upload.name);
      await yieldToPaint();
      const parsed = parseAtlasUploads([upload], industry, { allowEmptyCompanies: true });
      parsedFiles.push({
        name: upload.name,
        recognized: parsed.recognized,
        data: parsed.data,
      });
    }
  }
  onStage({
    percent: P_PARSE_END,
    stage: `${ATLAS_ZIP_TABLE_COUNT} 张表解析完成`,
    tablesDone: uploads.length,
    tablesTotal: uploads.length,
  });
  return { check, parsedFiles };
}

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
  const [status, setStatus] = useState(() => readAtlasOverride(industry));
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
      applyStage({ percent: 2 });

      const { check, parsedFiles } = await parseAtlasZip(raw, industry, applyStage);

      const perFile = parsedFiles.map((result) => ({
        parsed: {
          companies: result.data?.companies || [],
          relations: result.data?.relations || [],
          capitalEvents: result.data?.capitalEvents || [],
          projectEvents: result.data?.projectEvents || [],
          biddingEvents: result.data?.biddingEvents || [],
          bondEvents: result.data?.bondEvents || [],
          marketingRecords: result.data?.marketingRecords || [],
          // 骨架表的二级 / 三级环节顺序与「普惠授信额度 / 科技型企业评级」两张表
          // 也必须带进合并，否则合并后这两类数据直接变空（图谱按行序排、评级与额度全「—」）。
          chainOrder: result.data?.chainOrder || [],
          chainSectors: result.data?.chainSectors || {},
          chainTertiary: result.data?.chainTertiary || {},
          inclusiveLimits: result.data?.inclusiveLimits || [],
          techRatings: result.data?.techRatings || [],
          recognized: result.recognized || [],
        },
        enriched: attachTopShareholders(result.data),
      }));

      // 合并多表：企业按名称去重、事件去重。
      // 落库版本保留全部关系（含对端不在链的供销关系）——后端按展示口径裁剪，
      // 选中企业时再按需取链外对端；裁过的版本只用于本地缓存与提示文案。
      applyStage({ percent: 87, stage: '正在合并企业与关系数据…' });
      await yieldToPaint();
      const parts = perFile.map((item) => item.parsed);
      const labels = perFile.map((item) => item.parsed.recognized?.[0] || '');
      const mergedStore = mergeAtlasPayloads(parts, industry, labels, {
        keepAllRelations: true,
      });
      const mergedEnriched = attachTopShareholders(mergedStore.data);
      // mergedView 是「展示口径的 payload 本体」（attachTopShareholders 返回的就是 payload，
      // 不再包一层 data），后续所有取值都直接落在它上面。
      const mergedView =
        attachTopShareholders(mergeAtlasPayloads(parts, industry, labels).data) || mergedStore.data;
      applyStage({ percent: P_MERGE_END });

      // 落后端数据库（可用时）：先整包替换（清旧包），再写入解析结果。
      let backendSaved = false;
      let backendNote = '';
      if (await atlasBackendAvailable()) {
        try {
          applyStage({ percent: 91, stage: '正在上传数据包并覆盖旧数据… 0%' });
          let lastZipPercent = -1;
          const uploaded = await uploadAtlasZip(industry, {
            name: file.name,
            buffer: raw,
            tableCount: check.tableCount,
            onProgress: (ratio) => {
              const percent = Math.min(100, Math.round(ratio * 100));
              if (percent === lastZipPercent) return;
              lastZipPercent = percent;
              // 进度只更新文案，百分比在 91→94 之间微步推进（不抢跑后续阶段）。
              applyStage({
                percent: 91 + (percent / 100) * 3,
                stage: `正在上传数据包并覆盖旧数据… ${percent}%`,
              });
            },
          });
          applyStage({ percent: 94, stage: '正在压缩并写入解析结果… 0%' });
          let lastPayloadPercent = -1;
          await uploadAtlasPayload(
            uploaded.fileId,
            {
              data: mergedEnriched,
              details: buildCompanyDetailMap(mergedEnriched.companies || []),
            },
            {
              onProgress: (ratio) => {
                const percent = Math.min(100, Math.round(ratio * 100));
                if (percent === lastPayloadPercent) return;
                lastPayloadPercent = percent;
                applyStage({
                  percent: 94 + (percent / 100) * 4,
                  stage: `正在写入解析结果… ${percent}%`,
                });
              },
            },
          );
          backendSaved = true;
        } catch (failure) {
          backendNote = `后端落库失败（${failure?.message || failure}）。`;
        }
      } else {
        backendNote = '后端数据服务未连接。';
      }
      applyStage({ percent: P_UPLOAD_END });

      // 本地缓存：后端落库成功时以后端合并数据为准，保证刷新后读到的与权威数据一致。
      let finalData;
      let finalFileName;
      let finalUploadedAt;
      if (backendSaved) {
        applyStage({ percent: 98, stage: '正在同步前台数据…' });
        const remote = await fetchAtlasMerged(industry);
        finalData = remote?.data || mergedView;
        finalFileName = remote?.fileName || file.name;
        finalUploadedAt = remote?.uploadedAt || new Date().toISOString();
        await saveCompanyDetails(
          industry,
          attachTopShareholders(finalData)?.companies || finalData?.companies || [],
        );
      } else {
        // 后端不可用：本地缓存只存展示口径（localStorage 装不下十万条关系），
        // 详情仍然写全量（IndexedDB 容量足够，详情卡要用）。
        finalData = mergedView;
        finalFileName = file.name;
        finalUploadedAt = new Date().toISOString();
        await saveCompanyDetails(industry, mergedEnriched.companies || []);
      }
      const saved = saveAtlasOverride(industry, {
        fileName: finalFileName,
        data: finalData,
        uploadedAt: finalUploadedAt,
        localOnly: !backendSaved,
      });
      setStatus({ ...saved, data: finalData });
      setLocalOnly(!backendSaved);

      // 原件归档到 IndexedDB（后端不可用时的离线回退）：一个包只存一份，旧的先清掉。
      let archiveNote = '';
      try {
        for (const local of await listUploadedFiles(industry)) {
          await deleteUploadedFile(local.id);
        }
        await saveUploadedFiles(industry, [
          {
            name: file.name,
            size: raw.byteLength,
            uploadedAt: new Date().toISOString(),
            blob: new Blob([raw], { type: ZIP_TYPE }),
          },
        ]);
        setArchiveFiles(await listUploadedFiles(industry));
      } catch (failure) {
        const reason = failure?.message || String(failure);
        setArchiveError(`原件归档失败：${reason}`);
        archiveNote = '（原件归档失败，可在下方下载由解析数据重建的文件）';
      }
      if (backendSaved) setBackendFiles(await listAtlasFiles(industry));

      const summary = {
        companies: (mergedView.companies || []).length,
        // 口径与落库一致：mergedStore 保留全部关系，summary.relationCount 只数供销关系，
        // 会少算股东 / 投资等类型，这里直接报实际写入的关系条数。
        relations: mergedStore.relations?.length ?? mergedStore.summary?.relationCount ?? 0,
        capital: (mergedView.capitalEvents || []).length,
        projects: (mergedView.projectEvents || []).length,
        bidding: (mergedView.biddingEvents || []).length,
        bond: (mergedView.bondEvents || []).length,
        marketing: (mergedView.marketingRecords || []).length,
      };
      const emptyLine = summary.companies ? '' : '数据包里没有企业信息表数据，地图暂无企业点位。';
      if (backendSaved) {
        const backendLine = '已整包替换后端数据（旧数据包已永久删除），其他浏览器访问同一数据源。';
        applyStage({ status: 'done', percent: 100, stage: '导入完成' });
        setMessage(
          `导入成功：${ATLAS_ZIP_TABLE_COUNT} 张表已校验并解析，本次 ${summary.companies} 家企业 / ${summary.relations} 条关系${
            summary.capital ? ` / ${summary.capital} 条资本市场波动` : ''
          }${summary.projects ? ` / ${summary.projects} 个重大项目` : ''}${
            summary.bidding ? ` / ${summary.bidding} 条招投标` : ''
          }${summary.bond ? ` / ${summary.bond} 条债券发行` : ''}${
            summary.marketing ? ` / ${summary.marketing} 家营销状态` : ''
          }。${backendLine}${emptyLine}${archiveNote}`,
        );
      } else {
        // 后端没写成：解析结果只落到了本浏览器 localStorage，而前台页面只读后端数据源。
        // 不能再显示「导入成功」把用户带到空白页面 —— 明确报错并保留本地副本供重试。
        applyStage({ status: 'error', percent: 100, stage: '未写入后端（仅本浏览器）' });
        setError(
          `${backendNote} 本次解析结果仅保存在当前浏览器，前台页面不会展示这批数据（其他浏览器也看不到）。请确认后端服务与网络正常、上传不超时后重新导入。`,
        );
      }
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
        clearAtlasOverride(industry);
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
