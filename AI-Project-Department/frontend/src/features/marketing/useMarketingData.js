import { useMemo } from 'react';

// 营销数据接入。
//   - 唯一数据源：管理员上传的「企业营销信息表」——解析时按信用代码 / 工商全称
//     把状态挂到 company.marketing 上；表里没有的企业即未营销；
//   - 不再内置任何演示营销数据（原 compute-marketing-mock.json 已删除）：
//     没有上传营销表的产业不点亮营销，避免切产业时先闪一屏假旗子；
//   - 关联键：enterpriseId = company.id（cp-<统一社会信用代码>），不使用企业名称。
//
// 注意：早期版本会把演示事件按 companies 顺序循环挂到上传数据源的企业上，
// 于是储能等行业出现了「按序号轮转」的假营销状态。该逻辑已删除 ——
// 上传数据源只认营销信息表；页面内也不再支持手工新增营销事件。

// 没有事件来源时给一个稳定的空表，避免每次渲染 new Map 触发下游重算。
const EMPTY_EVENTS = new Map();

export function useMarketingData({ companies = [] }) {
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
  // 只有营销表里有数据才启用营销图层；没有表就不点亮，不再有任何内置演示。
  const marketingEnabled = hasTableMarketing;

  return {
    // 营销面板 / 标签条是否展示：只看营销表里有没有数据。
    marketingEnabled,
    // 有没有上传过营销信息表：地图新样式（蓝点不聚合）对所有上传数据源产业都生效，
    // 但「插旗图例」只在真的有营销状态时才展示，这里单独暴露给地图舞台做降级。
    hasTableMarketing,
    marketingSource: 'table',
    marketingEventsById: EMPTY_EVENTS,
    marketingStatusById: tableStatusById,
    marketingStatusListById: tableStatusListById,
  };
}
