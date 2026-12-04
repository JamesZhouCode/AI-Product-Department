import { useEffect, useState } from 'react';
import { publicPath } from '../../shared/publicPaths';
import { buildCreditOverview, evaluateCompany } from './creditEngine';

// 授信演示数据（模块化 Mock，未来直接替换为真实指标 API 的同构返回即可）。
// 按一级链分文件，缓存也按文件分桶，切换行业时复用已加载结果。
const FILE_BY_INDUSTRY = {
  储能产业: 'data/credit/storage-credit-mock.json',
  算力产业: 'data/credit/compute-credit-mock.json',
};
// 集成电路的内置演示数据已删除（从未上传过真实数据），显式返回空状态，
// 不能像以前那样回落到默认行业，否则会把储能的企业显示成集成电路。
const EMPTY_INDUSTRIES = new Set(['集成电路']);
const DEFAULT_INDUSTRY = '储能产业';
const cache = new Map();

function buildModel(raw) {
  const companiesById = new Map(raw.companies.map((company) => [company.id, company]));
  const entries = raw.companies.map((company) => ({
    company,
    evaluation: evaluateCompany(company),
  }));
  return {
    raw,
    companiesById,
    entries,
    relations: raw.relations || [],
    overview: buildCreditOverview(entries),
    generatedAt: raw.generatedAt,
    sourceNote: raw.sourceNote,
  };
}

export function creditDataFileFor(industry) {
  if (EMPTY_INDUSTRIES.has(industry)) return null;
  return FILE_BY_INDUSTRY[industry] || FILE_BY_INDUSTRY[DEFAULT_INDUSTRY];
}

export function useCreditData(industry = DEFAULT_INDUSTRY) {
  const file = creditDataFileFor(industry);
  const [state, setState] = useState(() => {
    if (!file) return { status: 'empty', data: null, error: null };
    return cache.has(file)
      ? { status: 'ready', data: cache.get(file), error: null }
      : { status: 'loading', data: null, error: null };
  });

  useEffect(() => {
    if (!file) {
      setState({ status: 'empty', data: null, error: null });
      return undefined;
    }
    if (cache.has(file)) {
      setState({ status: 'ready', data: cache.get(file), error: null });
      return undefined;
    }
    let cancelled = false;
    setState({ status: 'loading', data: null, error: null });
    fetch(publicPath(file))
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((raw) => {
        if (cancelled) return;
        const model = buildModel(raw);
        cache.set(file, model);
        setState({ status: 'ready', data: model, error: null });
      })
      .catch((error) => {
        if (!cancelled) setState({ status: 'error', data: null, error });
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  return state;
}
