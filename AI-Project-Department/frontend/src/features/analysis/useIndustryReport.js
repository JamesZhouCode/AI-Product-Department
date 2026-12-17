import { useCallback, useEffect, useRef, useState } from 'react';
import { industryGroupFor } from '../../chainPalette';
import { fetchLatestIndustryReport } from '../admin/reportBackend';

// 行研报告页的数据来源：管理后台导入并经 PDF 解析后的最新一份行业报告。
// 未导入 / 已删除时 report 为 null，页面只保留环节深度分析，不再展示旧的结构化报告。
export function useIndustryReport(industry) {
  const group = industryGroupFor(industry);
  const [state, setState] = useState({
    group,
    status: 'loading',
    report: null,
    error: null,
  });
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (force = false) => {
      const seq = (seqRef.current += 1);
      setState((prev) =>
        prev.group === group && prev.status === 'ready' && !force
          ? prev
          : { group, status: 'loading', report: null, error: null },
      );
      try {
        const report = await fetchLatestIndustryReport(group);
        if (!mountedRef.current || seq !== seqRef.current) return null;
        setState({ group, status: 'ready', report: report || null, error: null });
        return report;
      } catch (error) {
        if (!mountedRef.current || seq !== seqRef.current) return null;
        setState({ group, status: 'error', report: null, error });
        return null;
      }
    },
    [group],
  );

  useEffect(() => {
    setState({ group, status: 'loading', report: null, error: null });
    load(true);
  }, [group, load]);

  // 管理后台导入 / 删除报告后广播事件，行研报告页无需刷新即可更新（或清空）内容。
  useEffect(() => {
    const onChanged = (event) => {
      const changed = event?.detail?.industry;
      if (changed && changed !== group) return;
      load(true);
    };
    window.addEventListener('industry-report-changed', onChanged);
    return () => window.removeEventListener('industry-report-changed', onChanged);
  }, [group, load]);

  const reload = useCallback(() => load(true), [load]);

  // 产业切换的同一帧里 state 可能还是上一个产业的结果：按当前 group 兜底为加载中。
  const current =
    state.group === group
      ? state
      : { group, status: 'loading', report: null, error: null };
  return { ...current, reload };
}

export default useIndustryReport;
