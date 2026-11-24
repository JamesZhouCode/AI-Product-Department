import { useCallback, useEffect, useMemo, useState } from 'react';
import { publicPath } from '../../shared/publicPaths';
import { readStorageObject } from '../../shared/storage';
import {
  groupEventsByCompany,
  statusMapFromEvents,
} from './marketingModel';

// 营销数据接入（本期为模拟数据 + 本地新增事件，接口形态与行内 CRM 对齐）。
//   - 模拟事件：public/data/marketing/<industry>-marketing-mock.json（按行业分片）；
//   - 用户新增：localStorage 按企业 ID 存储，叠加在模拟事件之上；
//   - 关联键：enterpriseId = company.id（cp-<统一社会信用代码>），不使用企业名称。
// 后续接 CRM 时，仅需将 fetch 源替换为营销事件 API（见交付文档接口说明），其余链路不动。

const STORAGE_KEY = 'industry-marketing-events-v3';
// App 的 activeIndustry 是中文标签（IndustrySwitcher 的 option value = label），
// 这里同时兼容 id 与 label，避免上游口径变化时静默失效。
const ENABLED_INDUSTRIES = new Set(['compute', '算力产业']);
const MOCK_FILE_BY_INDUSTRY = {
  compute: 'data/marketing/compute-marketing-mock.json',
  算力产业: 'data/marketing/compute-marketing-mock.json',
};

export function useMarketingData({ activeIndustry }) {
  const marketingEnabled = ENABLED_INDUSTRIES.has(activeIndustry);
  const [remoteEvents, setRemoteEvents] = useState([]);
  const [userEventsByCompany, setUserEventsByCompany] = useState(() => readStorageObject(STORAGE_KEY));

  useEffect(() => {
    if (!marketingEnabled) {
      setRemoteEvents([]);
      return undefined;
    }
    let cancelled = false;
    fetch(publicPath(MOCK_FILE_BY_INDUSTRY[activeIndustry] || ''))
      .then((response) => (response.ok ? response.json() : { events: [] }))
      .then((payload) => {
        if (cancelled) return;
        const events = Array.isArray(payload?.events) ? payload.events : [];
        setRemoteEvents(events);
      })
      .catch(() => {
        if (!cancelled) setRemoteEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeIndustry, marketingEnabled]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(userEventsByCompany));
    } catch {
      // 本地持久化失败时静默降级（演示环境存储不可用/写满）。
    }
  }, [userEventsByCompany]);

  const eventsById = useMemo(() => {
    const grouped = groupEventsByCompany(remoteEvents);
    for (const [companyId, events] of Object.entries(userEventsByCompany)) {
      if (!Array.isArray(events) || !events.length) continue;
      const list = grouped.get(companyId) || [];
      list.push(...events);
      grouped.set(companyId, list);
    }
    return grouped;
  }, [remoteEvents, userEventsByCompany]);

  const statusById = useMemo(() => statusMapFromEvents(eventsById), [eventsById]);

  const addMarketingEvent = useCallback((companyId, draft) => {
    const key = String(companyId || '').trim();
    if (!key) return { ok: false, error: '缺少企业 ID' };
    setUserEventsByCompany((current) => ({
      ...current,
      [key]: [...(Array.isArray(current[key]) ? current[key] : []), draft],
    }));
    return { ok: true };
  }, []);

  return {
    marketingEnabled,
    marketingEventsById: eventsById,
    marketingStatusById: statusById,
    addMarketingEvent,
  };
}
