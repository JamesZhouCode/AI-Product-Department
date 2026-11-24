import { useCallback, useState } from 'react';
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
  marketingStatusById,
  onClearSelection,
  shanghaiDistricts,
}) {
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const filterData = useMapFilterData({
    activeIndustry,
    data,
    filters,
    marketingStatusById,
    shanghaiDistricts,
  });

  const onSearchChange = useCallback((search) => {
    setFilters((current) => ({ ...current, search }));
  }, []);
  const onTagChange = useCallback(
    (tag) => {
      setFilters((current) => ({
        ...current,
        tag: current.tag.includes(tag)
          ? current.tag.filter((item) => item !== tag)
          : [...current.tag, tag],
      }));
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
    setFilters((current) => ({ ...current, search: '', tag: [] }));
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
