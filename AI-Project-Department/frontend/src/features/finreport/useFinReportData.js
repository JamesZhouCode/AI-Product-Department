import { useCallback, useEffect, useState } from 'react';

const API_TIMEOUT_MS = 4000;
const SEARCH_DEBOUNCE_MS = 180;
const RETRY_DELAYS_MS = [400, 900];
export const PAGE_SIZE_OPTIONS = [20, 30, 50, 100];
export const MAX_PAGE_SIZE = 100;

let metaPromise = null;
let metaCache = null;
const catalogPromises = new Map();
const catalogCache = new Map();
const dataSource = 'sqlite';
const detailCache = new Map();
const detailPromises = new Map();
const overviewCache = new Map();
const statementAvgCache = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithTimeout(
  url,
  timeoutMs = API_TIMEOUT_MS,
  externalSignal = null,
  { retryOnTransient = false } = {},
) {
  const maxAttempts = retryOnTransient ? RETRY_DELAYS_MS.length + 1 : 1;
  let lastError = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new DOMException('Aborted', 'AbortError');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        const transient = res.status >= 500 && res.status <= 504;
        const err = new Error(`财报接口请求失败 (${res.status}): ${url}`);
        if (transient && attempt < maxAttempts - 1) {
          lastError = err;
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw err;
      }
      return await res.json();
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      const wrapped =
        err instanceof TypeError
          ? new Error('财报数据服务未连接，请确认后端服务已启动（python agent/service.py）', {
              cause: err,
            })
          : err;
      if (retryOnTransient && attempt < maxAttempts - 1) {
        lastError = wrapped;
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw wrapped;
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
  throw lastError || new Error(`财报接口请求失败: ${url}`);
}

export function getFinReportSource() {
  return dataSource;
}

export function invalidateFinReportCache() {
  metaPromise = null;
  metaCache = null;
  catalogPromises.clear();
  catalogCache.clear();
  detailCache.clear();
  detailPromises.clear();
  overviewCache.clear();
  statementAvgCache.clear();
}

export function loadFinReportCatalog(chain = '') {
  const chainKey = String(chain || '').trim();
  const cacheKey = chainKey || '__all__';
  if (catalogCache.has(cacheKey)) return Promise.resolve(catalogCache.get(cacheKey));
  if (!catalogPromises.has(cacheKey)) {
    const url = chainKey
      ? `/api/finreport/index?chain=${encodeURIComponent(chainKey)}`
      : '/api/finreport/index';
    const promise = (async () => {
      const apiCatalog = await fetchJsonWithTimeout(url, API_TIMEOUT_MS, null, {
        retryOnTransient: true,
      });
      if (!apiCatalog || !Array.isArray(apiCatalog.companies)) {
        throw new Error('财报附加数据目录格式异常');
      }
      catalogCache.set(cacheKey, apiCatalog);
      if (!metaCache && apiCatalog.chains) {
        metaCache = {
          version: apiCatalog.version,
          source: apiCatalog.source,
          schemaVersion: apiCatalog.schemaVersion,
          reportYear: apiCatalog.reportYear,
          totalCompanies: apiCatalog.totalCompanies,
          generatedNote: apiCatalog.generatedNote,
          schema: apiCatalog.schema,
          chains: apiCatalog.chains,
          plannedChains: apiCatalog.plannedChains,
        };
      }
      catalogPromises.delete(cacheKey);
      return apiCatalog;
    })().catch((err) => {
      catalogPromises.delete(cacheKey);
      throw err;
    });
    catalogPromises.set(cacheKey, promise);
  }
  return catalogPromises.get(cacheKey);
}

export function loadFinReportMeta() {
  if (metaCache) return Promise.resolve(metaCache);
  if (!metaPromise) {
    metaPromise = (async () => {
      const apiMeta = await fetchJsonWithTimeout('/api/finreport/chains', API_TIMEOUT_MS, null, {
        retryOnTransient: true,
      });
      if (!apiMeta || !apiMeta.chains) {
        throw new Error('财报产业链目录格式异常');
      }
      metaCache = apiMeta;
      return apiMeta;
    })().catch((err) => {
      metaPromise = null;
      throw err;
    });
  }
  return metaPromise;
}

export function loadFinReportCompany(companyId) {
  const id = String(companyId || '').trim();
  if (!id) return Promise.resolve(null);
  if (detailCache.has(id)) return Promise.resolve(detailCache.get(id));
  if (!detailPromises.has(id)) {
    const p = (async () => {
      const apiJson = await fetchJsonWithTimeout(
        `/api/finreport/companies/${encodeURIComponent(id)}`,
        API_TIMEOUT_MS,
      );
      if (!apiJson || !apiJson.id) {
        throw new Error(`未找到企业财报记录：${id}`);
      }
      detailCache.set(id, apiJson);
      detailPromises.delete(id);
      return apiJson;
    })().catch((err) => {
      detailPromises.delete(id);
      throw err;
    });
    detailPromises.set(id, p);
  }
  return detailPromises.get(id);
}

function useDebouncedValue(value, delayMs) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function useFinReportMeta() {
  const [meta, setMeta] = useState(metaCache);
  const [loading, setLoading] = useState(!metaCache);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const reload = useCallback(() => {
    invalidateFinReportCache();
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let active = true;
    if (metaCache) {
      setMeta(metaCache);
      setError('');
      setLoading(false);
      return () => {
        active = false;
      };
    }
    setLoading(true);
    setError('');
    loadFinReportMeta()
      .then((data) => {
        if (!active) return;
        setMeta(data);
        setError('');
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || '财报索引数据加载失败');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadTick]);

  return { meta, loading, error, source: dataSource, reload };
}

export function useFinReportCatalog(enabled = true, chain = '', refreshVersion = 0) {
  const chainKey = String(chain || '').trim();
  const cacheKey = chainKey || '__all__';
  const [catalog, setCatalog] = useState(() => catalogCache.get(cacheKey) || null);
  const [loading, setLoading] = useState(() => Boolean(enabled && !catalogCache.has(cacheKey)));
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const reload = useCallback(() => {
    invalidateFinReportCache();
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    if (catalogCache.has(cacheKey)) {
      setCatalog(catalogCache.get(cacheKey));
      setError('');
      setLoading(false);
      return () => {
        active = false;
      };
    }
    setLoading(true);
    setError('');
    loadFinReportCatalog(chainKey)
      .then((data) => {
        if (!active) return;
        setCatalog(data);
        setError('');
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || '财报附加数据加载失败');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled, chainKey, cacheKey, reloadTick, refreshVersion]);

  return { catalog, loading, error, source: dataSource, reload };
}

export function useFinReportOverview({
  chain,
  agg,
  segment,
  subSegment = '',
  includeCross,
  enabled = true,
}) {
  const cacheKey = `${chain}|${agg}|${segment || ''}|${subSegment || ''}|${includeCross ? 1 : 0}`;
  const [data, setData] = useState(() => overviewCache.get(cacheKey) || null);
  const [loading, setLoading] = useState(() =>
    Boolean(enabled && chain && !overviewCache.has(cacheKey)),
  );
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled || !chain) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();

    if (overviewCache.has(cacheKey)) {
      setData(overviewCache.get(cacheKey));
      setError('');
      setLoading(false);
      return undefined;
    }

    setLoading(true);
    setError('');
    (async () => {
      await loadFinReportMeta();
      if (!active) return;
      const qs = new URLSearchParams({
        agg: agg || 'avg',
        segment: segment || '',
        subSegment: subSegment || '',
        includeCross: includeCross ? '1' : '0',
      });
      const res = await fetchJsonWithTimeout(
        `/api/finreport/chains/${encodeURIComponent(chain)}/overview?${qs.toString()}`,
        API_TIMEOUT_MS,
        controller.signal,
      );
      if (!active) return;
      overviewCache.set(cacheKey, res);
      setData(res);
      setLoading(false);
    })().catch((err) => {
      if (!active || err?.name === 'AbortError') return;
      setError(err?.message || '产业链总览数据加载失败');
      setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [cacheKey, chain, agg, segment, subSegment, includeCross, enabled]);

  return { overview: data, loading, error };
}

export function useFinReportCompaniesPage({
  chain,
  segment,
  subSegment = '',
  includeCross,
  query,
  sort,
  page,
  pageSize,
  enabled = true,
}) {
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const safePageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(pageSize) || 30));
  const safePage = Math.max(1, Number(page) || 1);

  const [pageData, setPageData] = useState({
    items: [],
    page: safePage,
    pageSize: safePageSize,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  const [loading, setLoading] = useState(Boolean(enabled && chain));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled || !chain) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError('');

    (async () => {
      await loadFinReportMeta();
      if (!active) return;
      const qs = new URLSearchParams({
        chain,
        segment: segment || '',
        subSegment: subSegment || '',
        includeCross: includeCross ? '1' : '0',
        q: debouncedQuery || '',
        sort: sort || 'rev25_desc',
        page: String(safePage),
        pageSize: String(safePageSize),
      });
      const res = await fetchJsonWithTimeout(
        `/api/finreport/companies?${qs.toString()}`,
        API_TIMEOUT_MS,
        controller.signal,
      );
      if (!active) return;
      setPageData(res);
      setLoading(false);
    })().catch((err) => {
      if (!active || err?.name === 'AbortError') return;
      setError(err?.message || '企业列表分页加载失败');
      setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    chain,
    segment,
    subSegment,
    includeCross,
    debouncedQuery,
    sort,
    safePage,
    safePageSize,
    enabled,
  ]);

  return { pageData, loading, error };
}

export function useFinReportSearch({ query, chain = '', limit = 30, enabled = true }) {
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const [result, setResult] = useState({ items: [], total: 0, limit: safeLimit, query: '' });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    setLoading(true);

    (async () => {
      await loadFinReportMeta();
      if (!active) return;
      const qs = new URLSearchParams({
        q: debouncedQuery || '',
        chain: chain || '',
        limit: String(safeLimit),
      });
      const res = await fetchJsonWithTimeout(
        `/api/finreport/search?${qs.toString()}`,
        API_TIMEOUT_MS,
        controller.signal,
      );
      if (!active) return;
      setResult(res);
      setLoading(false);
    })().catch((err) => {
      if (!active || err?.name === 'AbortError') return;
      setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [debouncedQuery, chain, safeLimit, enabled]);

  return { items: result.items, total: result.total, loading };
}

export function useFinReportCompare({ ids, enabled = true }) {
  const key = (ids || []).join(',');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled || !key) {
      setItems([]);
      setLoading(false);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    setLoading(true);

    (async () => {
      await loadFinReportMeta();
      if (!active) return;
      const qs = new URLSearchParams({ ids: key });
      const res = await fetchJsonWithTimeout(
        `/api/finreport/companies?${qs.toString()}`,
        API_TIMEOUT_MS,
        controller.signal,
      );
      if (!active) return;
      setItems(res?.items || []);
      setLoading(false);
    })().catch((err) => {
      if (!active || err?.name === 'AbortError') return;
      setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [key, enabled]);

  return { items, loading };
}

export function useFinReportCompany(companyId, enabled = true, refreshVersion = 0) {
  const id = String(companyId || '').trim();
  const [detail, setDetail] = useState(() => (enabled && id ? detailCache.get(id) || null : null));
  const [loading, setLoading] = useState(() => Boolean(enabled && id && !detailCache.has(id)));
  const [error, setError] = useState('');

  const reload = useCallback(() => {
    if (!enabled || !id) return;
    detailCache.delete(id);
    setLoading(true);
    setError('');
    loadFinReportCompany(id)
      .then((data) => {
        setDetail(data);
        setLoading(false);
      })
      .catch((err) => {
        setError(err?.message || '单户财报加载失败');
        setLoading(false);
      });
  }, [enabled, id]);

  useEffect(() => {
    if (!enabled || !id) {
      setLoading(false);
      return;
    }
    let active = true;
    if (detailCache.has(id)) {
      setDetail(detailCache.get(id));
      setError('');
      setLoading(false);
      return () => {
        active = false;
      };
    }
    setLoading(true);
    setError('');
    loadFinReportCompany(id)
      .then((data) => {
        if (!active) return;
        setDetail(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || '单户财报加载失败');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled, id, refreshVersion]);

  return { detail, loading, error, reload };
}

export function useFinReportStatementAverages({
  codes = null,
  chain = '',
  year = 2025,
  enabled = true,
  refreshVersion = 0,
}) {
  const sortedCodes = Array.isArray(codes)
    ? [...new Set(codes.map((x) => String(x || '').trim()).filter(Boolean))].sort()
    : null;
  const cacheKey = `${year}|${chain || ''}|${sortedCodes ? sortedCodes.join(',') : ''}`;
  const [data, setData] = useState(() => statementAvgCache.get(cacheKey) || null);
  const [loading, setLoading] = useState(() =>
    Boolean(enabled && !statementAvgCache.has(cacheKey)),
  );

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return undefined;
    }
    if (statementAvgCache.has(cacheKey)) {
      setData(statementAvgCache.get(cacheKey));
      setLoading(false);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    setLoading(true);
    (async () => {
      const res = await fetch('/api/finreport/statement-averages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year,
          chain: chain || '',
          codes: sortedCodes,
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`行业均值接口请求失败 (${res.status})`);
      const json = await res.json();
      if (!active) return;
      statementAvgCache.set(cacheKey, json);
      setData(json);
      setLoading(false);
    })().catch((err) => {
      if (!active || err?.name === 'AbortError') return;
      setLoading(false);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, enabled, refreshVersion]);

  return { averages: data, loading };
}
