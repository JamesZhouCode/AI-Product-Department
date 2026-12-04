import { useCallback, useEffect, useRef, useState } from 'react';
import { toggleTagSelection } from './mapTags';
import { DIRECT_MUNICIPALITIES, useMapFilterData } from './useMapFilterData';

const INITIAL_FILTERS = {
  search: '',
  tag: [],
  province: '',
  city: '',
  district: '',
  mode: 'all',
  // 营销状态多选（客户营销点亮）：空数组 = 全部状态。
  marketing: [],
};

export function useWorkspaceFilters({
  activeIndustry,
  data,
  marketingStatusListById,
  onClearSelection,
  shanghaiDistricts,
}) {
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const filterData = useMapFilterData({
    activeIndustry,
    data,
    filters,
    marketingStatusListById,
    shanghaiDistricts,
  });

  // 搜索防抖：每敲一个字都会触发 2416 家企业全量过滤 + 全部地图 feature 重建 + setData，
  // 250ms 防抖让连续输入只计算一次。输入框本身在 MapFilterRail 内维护本地草稿态，
  // 打字回显不受防抖影响。
  const searchTimerRef = useRef(null);
  useEffect(() => () => window.clearTimeout(searchTimerRef.current), []);
  const onSearchChange = useCallback((search) => {
    window.clearTimeout(searchTimerRef.current);
    searchTimerRef.current = window.setTimeout(() => {
      setFilters((current) => ({ ...current, search }));
    }, 250);
  }, []);
  const onTagChange = useCallback(
    (tag) => {
      setFilters((current) => ({ ...current, tag: toggleTagSelection(current.tag, tag) }));
      onClearSelection();
    },
    [onClearSelection],
  );
  const onModeChange = useCallback(
    (mode) => {
      setFilters((current) => ({ ...current, mode }));
      onClearSelection();
    },
    [onClearSelection],
  );
  // 营销状态多选切换；空数组代表「全部状态」。切换时清空选中避免详情与筛选错位。
  const onMarketingChange = useCallback(
    (status) => {
      setFilters((current) => ({
        ...current,
        marketing: current.marketing.includes(status)
          ? current.marketing.filter((item) => item !== status)
          : [...current.marketing, status],
      }));
      onClearSelection();
    },
    [onClearSelection],
  );
  const onMarketingReset = useCallback(() => {
    setFilters((current) => ({ ...current, marketing: [] }));
    onClearSelection();
  }, [onClearSelection]);
  const onProvinceChange = useCallback((province) => {
    setFilters((current) => ({
      ...current,
      province,
      city: DIRECT_MUNICIPALITIES.has(province) ? province : '',
      district: '',
    }));
  }, []);
  const onCityChange = useCallback((city) => {
    setFilters((current) => ({ ...current, city, district: '' }));
  }, []);
  const onDistrictChange = useCallback((district) => {
    setFilters((current) => ({ ...current, district }));
  }, []);
  const setRegion = useCallback((region) => {
    setFilters((current) => ({ ...current, ...region }));
  }, []);
  const clearFilters = useCallback(() => {
    setFilters((current) => ({
      ...current,
      search: '',
      tag: [],
      province: '',
      city: '',
      district: '',
      marketing: [],
    }));
  }, []);
  const resetChainFilters = useCallback(() => {
    // 切产业链时五个下拉全部复位：营销进度依赖该产业的营销表，旧选择在新产业里
    // 很可能没有任何企业命中，留着会把整张地图筛空。
    setFilters((current) => ({ ...current, search: '', tag: [], marketing: [] }));
  }, []);

  const activeFilterCount =
    [filters.search, filters.province, filters.city, filters.district].filter(Boolean).length +
    filters.tag.length +
    filters.marketing.length;

  return {
    ...filterData,
    activeFilterCount,
    clearFilters,
    filters,
    onCityChange,
    onDistrictChange,
    onMarketingChange,
    onMarketingReset,
    onModeChange,
    onProvinceChange,
    onSearchChange,
    onTagChange,
    resetChainFilters,
    setRegion,
  };
}
