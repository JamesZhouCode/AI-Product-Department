import { useCallback, useEffect, useMemo, useState } from 'react';
import { publicPath } from '../../shared/publicPaths';
import { readStorageObject } from '../../shared/storage';
import {
  groupEventsByCompany,
  statusListMapFromEvents,
  statusMapFromEvents,
} from './marketingModel';

// 营销数据接入。
//   - 管理员上传数据源（含「企业营销信息表」）：营销状态直接读企业上的
//     company.marketing（解析时按信用代码 / 工商全称挂载），不掺任何演示事件；
//   - 算力产业内置演示：public/data/marketing/compute-marketing-mock.json；
//   - 用户新增：localStorage 按企业 ID 存储（算力演示链路使用）；
//   - 关联键：enterpriseId = company.id（cp-<统一社会信用代码>），不使用企业名称。
//
// 注意：早期版本会把算力演示事件按 companies 顺序循环挂到上传数据源的企业上，
// 于是储能等行业出现了「按序号轮转」的假营销状态。该逻辑已删除 ——
// 上传数据源只认营销信息表，表里没有的企业就是未营销。

const STORAGE_KEY = 'industry-marketing-events-v3';
// 仅算力产业启用内置演示营销事件；其他行业完全由上传数据决定。
const ENABLED_INDUSTRIES = new Set(['compute', '算力产业']);
const MOCK_FILE_BY_INDUSTRY = {
  compute: 'data/marketing/compute-marketing-mock.json',
  算力产业: 'data/marketing/compute-marketing-mock.json',
};

export function useMarketingData({ activeIndustry, companies = [] }) {
  const builtInIndustry = ENABLED_INDUSTRIES.has(activeIndustry);
  const [remoteEvents, setRemoteEvents] = useState([]);
  const [userEventsByCompany, setUserEventsByCompany] = useState(() =>
    readStorageObject(STORAGE_KEY),
  );

  // 上传数据源的真实营销状态：解析时已挂在企业对象上。
  const tableStatusById = useMemo(() => {
    const map = new Map();
    for (const company of companies || []) {
      const id = String(company?.id || '').trim();
      const marketing = company?.marketing;
      if (!id || !marketing) continue;
      map.set(id, marketing.status || 'none');
    }
    return map;
  }, [companies]);
  const tableStatusListById = useMemo(() => {
    const map = new Map();
    for (const company of companies || []) {
      const id = String(company?.id || '').trim();
      const statuses = company?.marketing?.statuses;
      if (!id || !Array.isArray(statuses) || !statuses.length) continue;
      map.set(id, statuses);
    }
    return map;
  }, [companies]);
  const hasTableMarketing = tableStatusById.size > 0;
  // 表里一行数据也没有时不再「点亮营销」：避免整张地图全是未营销旗 / 空筛选。
  const marketingEnabled = builtInIndustry || hasTableMarketing;
  // 上传数据源以营销信息表为准；算力内置演示仍走事件驱动。
  const useTable = !builtInIndustry && hasTableMarketing;

  // fetch effect 只依赖行业/开关，不依赖 companies——companies 引用一旦不稳定，
  // 该 effect 会随每次渲染反复 fetch + setState，形成渲染死循环。
  const mockIndustry = builtInIndustry ? activeIndustry : 'compute';
  useEffect(() => {
    // 只有内置演示行业才加载 mock；上传数据源不再伪造营销事件。
    if (!builtInIndustry) {
      setRemoteEvents([]);
      return undefined;
    }
    let cancelled = false;
    fetch(publicPath(MOCK_FILE_BY_INDUSTRY[mockIndustry] || ''))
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
  }, [builtInIndustry, mockIndustry]);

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

  // 多旗状态表：一个企业达成多个营销阶段（如已开户+已存款）时插多面旗。
  const statusListById = useMemo(() => statusListMapFromEvents(eventsById), [eventsById]);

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
    // 营销面板 / 标签条是否展示：有真实营销表数据，或算力内置演示。
    marketingEnabled,
    marketingSource: useTable ? 'table' : 'events',
    marketingEventsById: eventsById,
    marketingStatusById: useTable ? tableStatusById : statusById,
    marketingStatusListById: useTable ? tableStatusListById : statusListById,
    addMarketingEvent,
  };
}
