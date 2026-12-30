import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { publicPath } from '../../shared/publicPaths';
import { normalize } from '../../shared/text';
import { industryGroupFor } from '../../chainPalette';
import { isListedCompany, stripSystemTags } from '../map/mapTags';
import {
  appendDetailCompanies,
  appendDetailRelations,
  EMPTY_DETAILS,
  mergeMapDetailRecords,
} from '../map/mapDetailMerge';
import { applyCompanyDetails } from '../admin/atlasDataSource';
import { ensureCompanyDetails } from '../admin/atlasUploadArchive';
import { buildShareholderIndex } from '../company/companyShareholders';
import {
  BUILT_IN_INDUSTRY_CATALOG,
  EMPTY_DATA,
  industryEntryFor,
  isUploadOnlyIndustry,
  parseIndustryCatalog,
} from './industryData';
import { usePersistedCompanyEdits } from './usePersistedCompanyEdits';
import { normalizeDataSource } from './dataGuard';

// 首屏数据请求：单包 30 MB 级、服务端首次序列化要几秒，超时给足；
// 失败（超时 / 断网 / 5xx）自动重试两次，仍失败才交给错误提示 + 手动「重试」。
const DATA_TIMEOUT_MS = 45000;
const DATA_RETRY_DELAYS = [1200, 2600];
// 地图详情按视野查询：体量小、允许下次移动视野重新请求，超时不必像首屏那么长。
const MAP_DETAIL_TIMEOUT_MS = 15000;

export function useAppData(activeIndustry, dataSourceVersion = 0, options = {}) {
  // 需要完整数据包（含企业简介 / 股东 / 招投标明细与全部关系）的页签：分层分类、
  // 财报分析、流程视图与智能助手。地图 / 产业图谱默认只拉轻量点位，放大或选中
  // 企业时再走地图详情接口补全。
  const needsFullData = Boolean(options.needsFullData);
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');
  const [catalogWarning, setCatalogWarning] = useState('');
  // 手动重试：错误提示里的「重试」按钮递增这个计数，复用下面同一个 effect。
  const [reloadToken, setReloadToken] = useState(0);
  const {
    bankRelationOverrides,
    companyTagOverrides,
    marketingRecords,
    setBankRelationOverrides,
    setCompanyTagOverrides,
    setMarketingRecords,
  } = usePersistedCompanyEdits();

  // 分片目录由 prepare-new-industries 生成，记录每条一级链的数据文件位置。
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    fetch(publicPath('data/industries/index.json'), { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (cancelled) return;
        setCatalog(parseIndustryCatalog(payload));
        setCatalogWarning('');
      })
      .catch((error) => {
        if (cancelled || error.name === 'AbortError') return;
        setCatalog(BUILT_IN_INDUSTRY_CATALOG);
        setCatalogWarning('产业链目录加载失败，已使用内置目录。');
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const activeEntry = useMemo(() => {
    return industryEntryFor(catalog, activeIndustry);
  }, [catalog, activeIndustry]);
  const currentGroup = activeEntry ? industryGroupFor(activeEntry.id) : '';
  const currentGroupRef = useRef(currentGroup);
  currentGroupRef.current = currentGroup;
  const industryOptions = useMemo(
    () =>
      (catalog?.industries?.length ? catalog.industries : BUILT_IN_INDUSTRY_CATALOG).map(
        (entry) => entry.label,
      ),
    [catalog],
  );

  // ---- 首屏轻量点位：/api/map/points --------------------------------
  // 只带地图 / 图谱 / 筛选需要的小字段与精简关系（id / from / to / relationType），
  // 不再把几十 MB 的完整数据包一次性下发到前端。
  const [litePayload, setLitePayload] = useState(null);
  const [liteStatus, setLiteStatus] = useState('idle');
  const [liteGroup, setLiteGroup] = useState('');
  useEffect(() => {
    if (!currentGroup) {
      setLitePayload(null);
      setLiteStatus('idle');
      setLiteGroup('');
      return undefined;
    }
    let cancelled = false;
    let controller = null;
    setLiteGroup(currentGroup);
    // 同一产业重试时保留上一轮数据（避免一次抖动把整屏清空）；换产业才清空。
    setLitePayload((previous) =>
      previous && previous.industryId === currentGroup ? previous : null,
    );
    setLiteStatus('loading');
    let attempt = 0;
    const load = async () => {
      for (;;) {
        if (cancelled) return;
        controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), DATA_TIMEOUT_MS);
        try {
          const response = await fetch(
            `/api/map/points?industry=${encodeURIComponent(currentGroup)}`,
            { signal: controller.signal },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          if (cancelled) return;
          if (payload?.data && Array.isArray(payload.data.companies)) {
            setLitePayload(payload);
            setLiteStatus('ready');
          } else {
            setLitePayload(null);
            setLiteStatus('empty');
          }
          return;
        } catch {
          if (cancelled) return;
          const delay = DATA_RETRY_DELAYS[attempt];
          if (delay === undefined) {
            setLiteStatus('error');
            return;
          }
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, delay));
        } finally {
          clearTimeout(timer);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [currentGroup, dataSourceVersion, reloadToken]);

  // ---- 完整数据包：只在需要的页签懒加载 ------------------------------
  // 首次进入地图 / 产业图谱不请求它；切到分层分类 / 财报分析等页签才回源。
  const [fullPayload, setFullPayload] = useState(null);
  const [fullStatus, setFullStatus] = useState('idle');
  const [fullGroup, setFullGroup] = useState('');
  const fullPayloadRef = useRef(null);
  fullPayloadRef.current = fullPayload;
  useEffect(() => {
    if (!needsFullData || !currentGroup) return undefined;
    // 同一产业已加载过完整数据包：直接复用，不重复请求。
    const existing = fullPayloadRef.current;
    if (existing && existing.industryId === currentGroup && existing.data) {
      setFullGroup(currentGroup);
      setFullStatus('ready');
      return undefined;
    }
    let cancelled = false;
    let controller = null;
    setFullGroup(currentGroup);
    setFullPayload((previous) =>
      previous && previous.industryId === currentGroup ? previous : null,
    );
    setFullStatus('loading');
    let attempt = 0;
    const load = async () => {
      for (;;) {
        if (cancelled) return;
        controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), DATA_TIMEOUT_MS);
        try {
          const response = await fetch(
            `/api/atlas/data?industry=${encodeURIComponent(currentGroup)}&trim=1`,
            { signal: controller.signal },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          if (cancelled) return;
          if (payload?.data && Array.isArray(payload.data.companies)) {
            setFullPayload(payload);
            setFullStatus('ready');
          } else {
            setFullPayload(null);
            setFullStatus('empty');
          }
          return;
        } catch {
          if (cancelled) return;
          // 完整数据包只在需要的页签才请求，失败自动重试一次即可。
          if (attempt >= 1) {
            setFullStatus('error');
            return;
          }
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, 900));
        } finally {
          clearTimeout(timer);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [needsFullData, currentGroup, dataSourceVersion, reloadToken]);

  const liteMatches =
    Boolean(currentGroup) &&
    Boolean(litePayload) &&
    litePayload.industryId === currentGroup &&
    Boolean(litePayload.data);
  const fullMatches =
    Boolean(currentGroup) &&
    Boolean(fullPayload) &&
    fullPayload.industryId === currentGroup &&
    Boolean(fullPayload.data);
  const liteSettled =
    Boolean(currentGroup) &&
    liteGroup === currentGroup &&
    liteStatus !== 'idle' &&
    liteStatus !== 'loading';
  const fullFailed =
    needsFullData && Boolean(currentGroup) && fullGroup === currentGroup && fullStatus === 'error';
  const uploadOnly = Boolean(
    activeEntry && (isUploadOnlyIndustry(activeEntry.id) || isUploadOnlyIndustry(activeIndustry)),
  );

  const atlasOverride = useMemo(() => {
    if (!currentGroup) return null;
    // 完整数据包在场时以它为准；否则用首屏轻量点位，详情由地图接口按需合入。
    const full =
      fullPayload && fullPayload.industryId === currentGroup && fullPayload.data
        ? fullPayload
        : null;
    const lite =
      litePayload && litePayload.industryId === currentGroup && litePayload.data
        ? litePayload
        : null;
    const remote = full || lite;
    // versionTag 让 memo 随上传版本号更新，确保覆盖数据源立即生效。
    return remote ? { ...remote, versionTag: dataSourceVersion } : null;
  }, [currentGroup, dataSourceVersion, fullPayload, litePayload]);
  const baseReady = Boolean(atlasOverride);

  // ---- 地图详情缓存：放大的视野 / 选中的企业 --------------------------
  // 首屏点位只带精简字段；完整企业记录（简介 / 股东 / 招投标明细）与完整关系
  // 通过 /api/map/details 与 /api/map/company 查询后并入当前数据源。
  const [detailState, setDetailState] = useState(EMPTY_DETAILS);
  const detailStateRef = useRef(detailState);
  detailStateRef.current = detailState;
  const detailAbortRef = useRef(null);
  const requestedCompanyRef = useRef(new Set());
  useEffect(() => {
    detailAbortRef.current?.abort();
    requestedCompanyRef.current = new Set();
    setDetailState(EMPTY_DETAILS);
  }, [currentGroup, dataSourceVersion]);

  const applyDetailRecords = useCallback((group, companies, relations) => {
    if (!group) return;
    setDetailState((previous) => {
      const base = previous.group === group ? previous : { group, byId: {}, relations: [] };
      const byId = appendDetailCompanies(base.byId, companies);
      const nextRelations = appendDetailRelations(base.relations, relations);
      if (byId === base.byId && nextRelations === base.relations) return previous;
      return { group, byId, relations: nextRelations };
    });
  }, []);

  const loadMapDetails = useCallback(
    async ({ bbox, zoom } = {}) => {
      const group = currentGroupRef.current;
      if (!group || !Array.isArray(bbox) || bbox.length !== 2) return null;
      const [[west, south], [east, north]] = bbox;
      const coords = [west, south, east, north].map(Number);
      if (!coords.every(Number.isFinite)) return null;
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const timer = setTimeout(() => controller.abort(), MAP_DETAIL_TIMEOUT_MS);
      try {
        const query = new URLSearchParams({
          industry: group,
          bbox: coords.join(','),
          zoom: String(zoom ?? ''),
        });
        const response = await fetch(`/api/map/details?${query.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) return null;
        const payload = await response.json();
        if (currentGroupRef.current !== group) return null;
        applyDetailRecords(group, payload?.companies, payload?.relations);
        return payload;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        if (detailAbortRef.current === controller) detailAbortRef.current = null;
      }
    },
    [applyDetailRecords],
  );

  const ensureCompanyDetail = useCallback(
    async (company) => {
      const group = currentGroupRef.current;
      const companyId = String(company?.id || '').trim();
      const companyName = String(company?.name || '').trim();
      if (!group || (!companyId && !companyName)) return null;
      const state = detailStateRef.current;
      if (state.group === group && (state.byId[companyId] || state.byId[companyName])) {
        return null;
      }
      const full = fullPayloadRef.current;
      if (full && full.industryId === group && full.data) return null;
      const key = companyId || companyName;
      const requested = requestedCompanyRef.current;
      if (requested.has(key)) return null;
      requested.add(key);
      try {
        const query = new URLSearchParams({ industry: group });
        if (companyId) query.set('id', companyId);
        if (companyName) query.set('name', companyName);
        const response = await fetch(`/api/map/company?${query.toString()}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        if (currentGroupRef.current !== group) return null;
        if (payload?.company) {
          applyDetailRecords(group, [payload.company], payload?.relations || []);
          return payload;
        }
        return null;
      } catch {
        // 请求失败允许下次选中时重试。
        requested.delete(key);
        return null;
      }
    },
    [applyDetailRecords],
  );

  // 管理员上传的公司简介 / 主营业务 / 实控人 / 高管任职文本量大，
  // 单独存 IndexedDB；读取后补回企业对象，供详情卡片展示。
  // detailsSettled 供首屏进度条使用：详情是「可选增强」，读失败也算就绪，
  // 否则一条 IndexedDB 异常会让进度条永远停在 99%。
  const [companyDetails, setCompanyDetails] = useState({});
  // 初始为 false：宁可少算一档让进度慢慢涨，也不要先涨后跌（见下面 effect 的说明）。
  const [detailsSettled, setDetailsSettled] = useState(false);
  useEffect(() => {
    let active = true;
    if (!baseReady || !activeEntry) {
      setCompanyDetails({});
      // 数据还在路上时不能说「详情已就绪」——否则进度会先是 +16 再 −16 来回跳。
      // 只有「确实没有详情可等」（产业不存在 / 从未上传 / 加载失败）才算结束。
      setDetailsSettled(!activeEntry || liteStatus === 'empty' || liteStatus === 'error');
      return () => {
        active = false;
      };
    }
    setDetailsSettled(false);
    ensureCompanyDetails(activeEntry.id)
      .then((details) => {
        if (!active) return;
        setCompanyDetails(details || {});
        setDetailsSettled(true);
      })
      .catch(() => {
        if (!active) return;
        setCompanyDetails({});
        setDetailsSettled(true);
      });
    return () => {
      active = false;
    };
  }, [activeEntry, baseReady, liteGroup, liteStatus]);

  // 加载 / 错误状态：轻量点位就绪即可放开地图与图谱；需要完整数据包的页签等它到齐。
  useEffect(() => {
    if (!catalog) return;
    if (!activeEntry) {
      setLoading(false);
      setDataError(`未找到“${activeIndustry}”的数据入口。`);
      return;
    }
    if (!liteSettled) {
      setLoading(true);
      setDataError('');
      return;
    }
    if (!liteMatches) {
      // 「从未上传」不是加载失败，用提示条（dataWarning）表达；只有后端不可用才算错误。
      const label = activeEntry.label || activeIndustry;
      setLoading(false);
      setDataError(
        liteStatus === 'error'
          ? `${label}暂无可用数据：已自动重试 2 次仍失败，可点击「重试」重新拉取，或确认数据服务已启动。`
          : '',
      );
      return;
    }
    setLoading(needsFullData && !fullMatches && fullStatus !== 'error');
    setDataError('');
  }, [
    activeEntry,
    activeIndustry,
    catalog,
    fullMatches,
    fullStatus,
    liteMatches,
    liteSettled,
    liteStatus,
    needsFullData,
  ]);

  // 省界 geojson 只加载一次，进度条要等它落地才算首屏就绪：
  // 边界晚到会让地图先画一版没有边界的底图，视觉上像「加载不完整」。
  // 用计数而非布尔：失败也计入（缺边界只是少一层描边，不该卡住进度）。
  const [geoSettled, setGeoSettled] = useState(false);
  const geoPendingRef = useRef(1);
  const settleGeo = useCallback(() => {
    geoPendingRef.current = Math.max(0, geoPendingRef.current - 1);
    if (geoPendingRef.current === 0) setGeoSettled(true);
  }, []);

  // 34 个省级行政区边界（DataV 100000_full，properties.name 为惯用短名）：
  // 顶栏区域切换选中省份后用于地图高亮与视野聚焦。
  const [provinceRegions, setProvinceRegions] = useState([]);
  useEffect(() => {
    const controller = new AbortController();
    fetch(publicPath('data/basemap/provinces.geojson'), { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { features: [] }))
      .then((payload) => {
        setProvinceRegions(payload.features || []);
        settleGeo();
      })
      .catch((error) => {
        if (error.name === 'AbortError') return;
        setProvinceRegions([]);
        settleGeo();
      });
    return () => controller.abort();
  }, [settleGeo]);

  const sourceData = atlasOverride?.data || EMPTY_DATA;
  // 上传表是外部输入：字段缺失/类型错乱会让页面在渲染时抛错白屏。
  // 统一整形一次（列表补成数组、坐标校验、丢弃两端缺失的关系），后续各页面
  // 都按稳定形状取值。整形成本是一次浅拷贝，比页面崩溃的代价低得多。
  const guardedData = useMemo(
    () => normalizeDataSource(sourceData, { industry: activeEntry?.label || activeIndustry }).data,
    [sourceData, activeEntry, activeIndustry],
  );
  // 地图详情（完整企业记录 / 完整关系）只在当前产业且已加载时并入数据源。
  const currentDetails = detailState.group === currentGroup ? detailState : EMPTY_DETAILS;
  const enrichedData = useMemo(
    () => mergeMapDetailRecords(guardedData, currentDetails.byId, currentDetails.relations),
    [guardedData, currentDetails],
  );
  // applyCompanyDetails 在有详情数据时会重建整个 companies 数组，必须 memo 化——
  // 否则每次渲染都产生新的 data 引用，下游所有 useMemo/useEffect 全部失效重算，
  // 并会让 useMarketingData 的 fetch effect 无限循环（页面持续卡顿的根因）。
  const data = useMemo(
    () => applyCompanyDetails(enrichedData, companyDetails),
    [enrichedData, companyDetails],
  );

  // 股东索引：只在关系数据变化时重建一次，标签编辑等不会触发重算。
  // 单独从**原始**关系里建 —— 下面的关系口径要求两端都在本链，而大股东常常是
  // 自然人 / 链外机构，会被那条口径滤掉，导致详情卡「股东信息」缺人。
  // 索引只服务企业详情，不参与地图线与关系统计。
  const shareholderIndex = useMemo(
    () => buildShareholderIndex(data.relations || []),
    [data.relations],
  );

  const resolvedData = useMemo(() => {
    const companies = Object.keys(companyTagOverrides).length
      ? data.companies.map((company) => {
          if (!Object.prototype.hasOwnProperty.call(companyTagOverrides, company.id)) {
            return company;
          }
          const tags = stripSystemTags(companyTagOverrides[company.id]);
          return {
            ...company,
            tags,
            tagStatus: tags.length ? '已编辑' : '已生成',
            tagSource: '本地人工维护',
          };
        })
      : data.companies;
    const listedNames = new Set(
      companies.filter(isListedCompany).map((company) => normalize(company.name)),
    );
    // 关系口径：两端都在本链在链主体内即可，不要求都是上市企业 ——
    // 算力链 2,108 家中有 1,722 家非上市（已去除算力需求环节），供应链关系（如「中科曙光 → 某非上市整机厂」）
    // 同样成立；旧口径只留上市-上市边会把这类关系全部丢掉。
    const chainNames = new Set(companies.map((company) => normalize(company.name)));
    const relations = (data.relations || []).filter(
      (relation) =>
        chainNames.has(normalize(relation.from)) && chainNames.has(normalize(relation.to)),
    );
    const relationCompanies = new Set(
      relations.flatMap((relation) => [normalize(relation.from), normalize(relation.to)]),
    );
    return {
      ...data,
      counts: {
        ...data.counts,
        listed: listedNames.size,
        relationCount: relations.length,
        relationCompanies: relationCompanies.size,
      },
      companies,
      relations,
      shareholderIndex,
    };
  }, [companyTagOverrides, data, shareholderIndex]);

  const updateCompanyTags = useCallback(
    (companyId, tags) => {
      if (!companyId) return;
      const nextTags = stripSystemTags(tags).filter(Boolean);
      if (!nextTags.length) return;
      setCompanyTagOverrides((current) => ({ ...current, [companyId]: nextTags }));
    },
    [setCompanyTagOverrides],
  );

  const uploadOnlyLabel = activeEntry?.label || activeIndustry;
  const liteWarning =
    uploadOnly && liteSettled && liteStatus === 'empty'
      ? `${uploadOnlyLabel}暂无上传数据，请在「数据管理」上传企业信息表（可连同营销表、产业链骨架表一起上传）。`
      : '';
  const fullWarning = fullFailed
    ? '完整企业详情加载失败，当前页面仅显示轻量数据，请点击「重试」重新拉取。'
    : '';
  // 加载失败的文案只由 dataError 统一表达（带「重试」按钮），这里不再重复一条
  // 「数据服务未连接」，否则同一次失败会并排弹两条提示。
  const dataWarning = catalogWarning || liteWarning || fullWarning;

  const reloadData = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  // 首屏进度条的分阶段信号（App 侧按权重合成 0-100）：
  //   catalogReady  —— 产业链目录已解析（决定有哪些一级链）
  //   dataSettled   —— 轻量点位已有明确结论（有数据 / 从未上传 / 加载失败都算结束）
  //   detailsSettled —— IndexedDB 里的简介、主营业务已合并回企业对象
  //   geoSettled    —— 上海区界 + 省界两份 geojson 已落地
  // 四个都为 true 才说明「首屏能看到的数字和形状都是最终值」。
  const catalogReady = Boolean(catalog);
  const dataSettled = catalogReady && (!activeEntry || liteSettled);

  return {
    bankRelationOverrides,
    catalogReady,
    data: resolvedData,
    dataError,
    dataSettled,
    dataWarning,
    detailsSettled,
    ensureCompanyDetail,
    geoSettled,
    industryOptions,
    loadMapDetails,
    loading,
    marketingRecords,
    provinceRegions,
    reloadData,
    setBankRelationOverrides,
    setMarketingRecords,
    updateCompanyTags,
  };
}
