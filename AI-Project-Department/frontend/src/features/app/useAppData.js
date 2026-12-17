import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { publicPath } from '../../shared/publicPaths';
import { normalize } from '../../shared/text';
import { industryGroupFor } from '../../chainPalette';
import { isListedCompany, stripSystemTags } from '../map/mapTags';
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

export function useAppData(activeIndustry, dataSourceVersion = 0) {
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');
  const [catalogWarning, setCatalogWarning] = useState('');
  const [shanghaiDistricts, setShanghaiDistricts] = useState([]);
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
  const industryOptions = useMemo(
    () =>
      (catalog?.industries?.length ? catalog.industries : BUILT_IN_INDUSTRY_CATALOG).map(
        (entry) => entry.label,
      ),
    [catalog],
  );

  // 管理员上传的 Excel 数据源：后端数据库为权威（跨浏览器共享），
  // 本地 localStorage 缓存作为后端不可用时的回退。dataSourceVersion 变化
  // （上传 / 恢复默认）时两边都会重新读取。
  const [serverAtlas, setServerAtlas] = useState(null);
  // idle：还没发起请求；loading：等后端应答；ready：有数据；empty：从未上传；error：后端不可用。
  // 切产业时必须先进入 loading，不能让上一轮/内置静态数据顶上来，否则会先闪一屏错数据。
  const [serverStatus, setServerStatus] = useState('idle');
  // serverStatus 属于哪个产业。切产业后、effect 还没跑的那一帧，不能拿上一轮的状态做判断。
  const [serverGroup, setServerGroup] = useState('');
  useEffect(() => {
    const group = activeEntry ? industryGroupFor(activeEntry.id) : '';
    if (!group) {
      setServerAtlas(null);
      setServerStatus('idle');
      setServerGroup('');
      return undefined;
    }
    let cancelled = false;
    let controller = null;
    setServerGroup(group);
    // 同一产业重试时保留上一轮数据（不要让一次抖动把整屏清空）；换产业才清空。
    setServerAtlas((previous) => (previous && previous.industryId === group ? previous : null));
    setServerStatus('loading');
    // 单包可达 30 MB，服务端首次序列化要几秒；一次抖动 / 慢请求不该让页面停在
    // 「数据服务未连接」不动 —— 先自动重试两次，仍失败再报错（页面另有「重试」按钮）。
    let attempt = 0;
    const load = async () => {
      for (;;) {
        if (cancelled) return;
        controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), DATA_TIMEOUT_MS);
        try {
          // trim=1：只取展示所需数据（关系裁剪到链内、详情走 IndexedDB）。
          // 关系表几十万行时不裁剪整包可达上百 MB，首屏必然拉不完。
          const response = await fetch(
            `/api/atlas/data?industry=${encodeURIComponent(group)}&trim=1`,
            { signal: controller.signal },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          if (cancelled) return;
          // 只要后端返回了 data 对象就以它为准 —— 包括「删光上传文件后的空数据」，
          // 否则会错误地回落到内置静态分片。data 为 null 才表示「从未上传」。
          if (payload?.data && Array.isArray(payload.data.companies)) {
            setServerAtlas(payload);
            setServerStatus('ready');
          } else {
            setServerAtlas(null);
            setServerStatus('empty');
          }
          return;
        } catch {
          if (cancelled) return;
          const delay = DATA_RETRY_DELAYS[attempt];
          if (delay === undefined) {
            setServerStatus('error');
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
  }, [activeEntry, dataSourceVersion, reloadToken]);

  const uploadOnly = Boolean(
    activeEntry && (isUploadOnlyIndustry(activeEntry.id) || isUploadOnlyIndustry(activeIndustry)),
  );
  const currentGroup = activeEntry ? industryGroupFor(activeEntry.id) : '';
  // 后端的结论是不是当前这个产业的：切产业瞬间 serverStatus 还是上一个产业的，不能当真。
  const serverSettled =
    Boolean(currentGroup) &&
    serverGroup === currentGroup &&
    serverStatus !== 'idle' &&
    serverStatus !== 'loading';

  const atlasOverride = useMemo(() => {
    const group = currentGroup;
    // 全站统一只认后端上传数据：未上传就是空状态，不再读取本地缓存或静态分片，
    // 避免新拉代码后先看到一份写死的企业清单。
    const remote =
      serverAtlas && serverAtlas.industryId === group && serverAtlas.data ? serverAtlas : null;
    // versionTag 让 memo 随上传版本号更新，确保覆盖数据源立即生效。
    return remote ? { ...remote, versionTag: dataSourceVersion } : null;
  }, [currentGroup, dataSourceVersion, serverAtlas]);

  // 管理员上传的公司简介 / 主营业务 / 实控人 / 高管任职文本量大，
  // 单独存 IndexedDB；读取后补回企业对象，供详情卡片展示。
  // detailsSettled 供首屏进度条使用：详情是「可选增强」，读失败也算就绪，
  // 否则一条 IndexedDB 异常会让进度条永远停在 99%。
  const [companyDetails, setCompanyDetails] = useState({});
  // 初始为 false：宁可少算一档让进度慢慢涨，也不要先涨后跌（见下面 effect 的说明）。
  const [detailsSettled, setDetailsSettled] = useState(false);
  useEffect(() => {
    let active = true;
    if (!atlasOverride || !activeEntry) {
      setCompanyDetails({});
      // 数据还在路上时不能说「详情已就绪」——否则进度会先是 +16 再 −16 来回跳。
      // 只有「确实没有详情可等」（产业不存在 / 从未上传 / 加载失败）才算结束。
      setDetailsSettled(!activeEntry || serverStatus === 'empty' || serverStatus === 'error');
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
  }, [atlasOverride, activeEntry, serverStatus]);

  useEffect(() => {
    if (!catalog) return;
    if (!activeEntry) {
      setLoading(false);
      setDataError(`未找到“${activeIndustry}”的数据入口。`);
      return undefined;
    }
    if (atlasOverride) {
      setLoading(false);
      setDataError('');
      return undefined;
    }
    if (!serverSettled) {
      // 所有产业都等后端给出明确结论：上传过就用后端数据，否则保持空状态。
      setLoading(true);
      setDataError('');
      return undefined;
    }
    const label = activeEntry.label || activeIndustry;
    setLoading(false);
    // 「从未上传」不是加载失败，用提示条（dataWarning）表达；只有后端不可用才算错误。
    // 已自动重试两次仍失败才走到这里，提示里给出「重试」入口（见 MapStage）。
    setDataError(
      serverStatus === 'error'
        ? `${label}暂无可用数据：已自动重试 2 次仍失败，可点击「重试」重新拉取，或确认数据服务已启动。`
        : '',
    );
    return undefined;
  }, [activeEntry, activeIndustry, atlasOverride, catalog, serverSettled, serverStatus]);

  // 行政区划 / 省界两个 geojson 只加载一次，进度条要等它们落地才算首屏就绪：
  // 区界晚到会让地图先画一版没有边界的底图，视觉上像「加载不完整」。
  // 用计数而非布尔：任一失败也计入（缺边界只是少一层描边，不该卡住进度）。
  const [geoSettled, setGeoSettled] = useState(false);
  const geoPendingRef = useRef(2);
  const settleGeo = useCallback(() => {
    geoPendingRef.current = Math.max(0, geoPendingRef.current - 1);
    if (geoPendingRef.current === 0) setGeoSettled(true);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(publicPath('data/shanghai-districts.geojson'), { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { features: [] }))
      .then((payload) => {
        setShanghaiDistricts(payload.features || []);
        settleGeo();
      })
      .catch((error) => {
        if (error.name === 'AbortError') return;
        setShanghaiDistricts([]);
        settleGeo();
      });
    return () => controller.abort();
  }, [settleGeo]);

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
  // applyCompanyDetails 在有详情数据时会重建整个 companies 数组，必须 memo 化——
  // 否则每次渲染都产生新的 data 引用，下游所有 useMemo/useEffect 全部失效重算，
  // 并会让 useMarketingData 的 fetch effect 无限循环（页面持续卡顿的根因）。
  const data = useMemo(
    () => applyCompanyDetails(guardedData, companyDetails),
    [guardedData, companyDetails],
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
  // 加载失败的文案只由 dataError 统一表达（带「重试」按钮），这里不再重复一条
  // 「数据服务未连接」，否则同一次失败会并排弹两条提示。
  const dataWarning =
    catalogWarning ||
    (uploadOnly && serverSettled && serverStatus === 'empty'
      ? `${uploadOnlyLabel}暂无上传数据，请在「数据管理」上传企业信息表（可连同营销表、产业链骨架表一起上传）。`
      : '');

  const reloadData = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  // 首屏进度条的分阶段信号（App 侧按权重合成 0-100）：
  //   catalogReady  —— 产业链目录已解析（决定有哪些一级链）
  //   dataSettled   —— 企业数据包已有明确结论（有数据 / 从未上传 / 加载失败都算结束）
  //   detailsSettled —— IndexedDB 里的简介、主营业务已合并回企业对象
  //   geoSettled    —— 上海区界 + 省界两份 geojson 已落地
  // 四个都为 true 才说明「首屏能看到的数字和形状都是最终值」。
  const catalogReady = Boolean(catalog);
  const dataSettled = catalogReady && (!activeEntry || serverSettled);

  return {
    bankRelationOverrides,
    catalogReady,
    data: resolvedData,
    dataError,
    dataSettled,
    dataWarning,
    detailsSettled,
    geoSettled,
    industryOptions,
    loading,
    marketingRecords,
    provinceRegions,
    reloadData,
    setBankRelationOverrides,
    setMarketingRecords,
    shanghaiDistricts,
    updateCompanyTags,
  };
}
