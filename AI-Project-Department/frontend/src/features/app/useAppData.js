import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { publicPath } from '../../shared/publicPaths';
import { normalize } from '../../shared/text';
import { industryGroupFor } from '../../chainPalette';
import { isListedCompany, stripSystemTags } from '../map/mapTags';
import { applyCompanyDetails, readAtlasOverride } from '../admin/atlasDataSource';
import { ensureCompanyDetails } from '../admin/atlasUploadArchive';
import {
  BUILT_IN_INDUSTRY_CATALOG,
  EMPTY_DATA,
  industryEntryFor,
  parseIndustryCatalog,
  parseIndustryData,
} from './industryData';
import { usePersistedCompanyEdits } from './usePersistedCompanyEdits';

export function useAppData(activeIndustry, dataSourceVersion = 0) {
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');
  const [catalogWarning, setCatalogWarning] = useState('');
  // 已加载过的一级链分片常驻内存，来回切换不重复发起请求。
  const industryCacheRef = useRef({});
  const [shanghaiDistricts, setShanghaiDistricts] = useState([]);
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
  useEffect(() => {
    const group = activeEntry ? industryGroupFor(activeEntry.id) : '';
    if (!group) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    // trim=1：只取展示所需数据（关系裁剪到链内、详情走 IndexedDB）。
    // 关系表几十万行时不裁剪整包可达上百 MB，首屏必然拉不完。
    fetch(`/api/atlas/data?industry=${encodeURIComponent(group)}&trim=1`, {
      signal: controller.signal,
    })
      .then((response) =>
        response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)),
      )
      .then((payload) => {
        if (cancelled) return;
        // 只要后端返回了 data 对象就以它为准 —— 包括「删光上传文件后的空数据」，
        // 否则会错误地回落到内置静态分片。data 为 null 才表示「从未上传」。
        setServerAtlas(payload?.data && Array.isArray(payload.data.companies) ? payload : null);
      })
      .catch(() => {
        if (!cancelled) setServerAtlas(null);
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [activeEntry, dataSourceVersion]);

  const atlasOverride = useMemo(() => {
    const group = activeEntry ? industryGroupFor(activeEntry.id) : '';
    const stored = activeEntry ? readAtlasOverride(activeEntry.id) : null;
    // 后端合并数据为权威源；命中时优先于本地缓存，保证全站看到同一份最新数据。
    const remote =
      serverAtlas && serverAtlas.industryId === group && serverAtlas.data ? serverAtlas : null;
    const base = remote || stored;
    // versionTag 让 memo 随上传版本号更新，确保覆盖数据源立即生效。
    return base ? { ...base, versionTag: dataSourceVersion } : null;
  }, [activeEntry, dataSourceVersion, serverAtlas]);

  // 管理员上传的公司简介 / 主营业务 / 实控人 / 高管任职文本量大，
  // 单独存 IndexedDB；读取后补回企业对象，供详情卡片展示。
  const [companyDetails, setCompanyDetails] = useState({});
  useEffect(() => {
    let active = true;
    if (!atlasOverride || !activeEntry) {
      setCompanyDetails({});
      return () => {
        active = false;
      };
    }
    ensureCompanyDetails(activeEntry.id)
      .then((details) => active && setCompanyDetails(details || {}))
      .catch(() => active && setCompanyDetails({}));
    return () => {
      active = false;
    };
  }, [atlasOverride, activeEntry]);

  useEffect(() => {
    if (!catalog) return;
    if (!activeEntry) {
      setLoading(false);
      setDataError(`未找到“${activeIndustry}”的数据分片。`);
      return undefined;
    }
    if (atlasOverride) {
      setLoading(false);
      setDataError('');
      return undefined;
    }
    if (dataSourceVersion > 0) delete industryCacheRef.current[activeEntry.id];
    if (industryCacheRef.current[activeEntry.id]) {
      setLoading(false);
      setDataError('');
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setDataError('');
    fetch(publicPath(`data/${activeEntry.file}`), { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(async (payload) => {
        if (cancelled) return null;
        const parsed = parseIndustryData(payload);
        // 上中下游统计存放在独立的建链分片（chainFile）里，合并 positions 供图谱页头使用。
        if (activeEntry.chainFile) {
          const chainResponse = await fetch(publicPath(`data/${activeEntry.chainFile}`), {
            signal: controller.signal,
          }).catch(() => null);
          if (chainResponse && chainResponse.ok) {
            const chainPayload = await chainResponse.json();
            return { ...parsed, positions: chainPayload.positions || [] };
          }
        }
        return parsed;
      })
      .then((parsed) => {
        if (cancelled || !parsed) return;
        industryCacheRef.current[activeEntry.id] = parsed;
        setLoading(false);
      })
      .catch((error) => {
        if (cancelled || error.name === 'AbortError') return;
        setLoading(false);
        setDataError(`“${activeEntry.label}”数据加载失败：${error.message}`);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeEntry, activeIndustry, catalog, atlasOverride, dataSourceVersion]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(publicPath('data/shanghai-districts.geojson'), { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { features: [] }))
      .then((payload) => setShanghaiDistricts(payload.features || []))
      .catch((error) => {
        if (error.name !== 'AbortError') setShanghaiDistricts([]);
      });
    return () => controller.abort();
  }, []);

  // 34 个省级行政区边界（DataV 100000_full，properties.name 为惯用短名）：
  // 顶栏区域切换选中省份后用于地图高亮与视野聚焦。
  const [provinceRegions, setProvinceRegions] = useState([]);
  useEffect(() => {
    const controller = new AbortController();
    fetch(publicPath('data/basemap/provinces.geojson'), { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { features: [] }))
      .then((payload) => setProvinceRegions(payload.features || []))
      .catch((error) => {
        if (error.name !== 'AbortError') setProvinceRegions([]);
      });
    return () => controller.abort();
  }, []);

  const sourceData =
    atlasOverride?.data || (activeEntry && industryCacheRef.current[activeEntry.id]) || EMPTY_DATA;
  // applyCompanyDetails 在有详情数据时会重建整个 companies 数组，必须 memo 化——
  // 否则每次渲染都产生新的 data 引用，下游所有 useMemo/useEffect 全部失效重算，
  // 并会让 useMarketingData 的 fetch effect 无限循环（页面持续卡顿的根因）。
  const data = useMemo(
    () => applyCompanyDetails(sourceData, companyDetails),
    [sourceData, companyDetails],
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
    };
  }, [companyTagOverrides, data]);

  const updateCompanyTags = useCallback(
    (companyId, tags) => {
      if (!companyId) return;
      const nextTags = stripSystemTags(tags).filter(Boolean);
      if (!nextTags.length) return;
      setCompanyTagOverrides((current) => ({ ...current, [companyId]: nextTags }));
    },
    [setCompanyTagOverrides],
  );

  return {
    bankRelationOverrides,
    data: resolvedData,
    dataError,
    dataWarning: catalogWarning,
    industryOptions,
    loading,
    marketingRecords,
    provinceRegions,
    setBankRelationOverrides,
    setMarketingRecords,
    shanghaiDistricts,
    updateCompanyTags,
  };
}
