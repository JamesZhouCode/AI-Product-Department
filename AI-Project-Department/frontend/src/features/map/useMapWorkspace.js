import { useCallback, useMemo, useState } from 'react';
import { useMapController } from './useMapController';
import { useMapFeatureData } from './useMapFeatureData';
import { useMapSelectionData } from './useMapSelectionData';
import { useSelectionGuards, useWorkspaceSelection } from './useWorkspaceSelection';
import { useWorkspaceCompanyActions } from './useWorkspaceCompanyActions';
import { useWorkspaceFilters } from './useWorkspaceFilters';
import { useWorkspaceFullscreen } from './useWorkspaceFullscreen';
import { useMarketingData } from '../marketing/useMarketingData';
import {
  MARKETING_STATUSES,
  MARKETING_STATUS_ORDER,
  marketingSummary,
} from '../marketing/marketingModel';
import { DIRECT_REGION_MUNICIPALITIES } from './regionScope';
import { MAP_FILTER_GROUPS } from './mapTags';

// 「营销进度」下拉的展示文案（与营销旗图例区分：这里强调客户所处阶段）。
const MARKETING_FILTER_LABELS = {
  marketing: '营销中',
  account: '已开户',
  deposit: '有存款',
  loan: '有贷款',
};

// 下拉只保留上面四个阶段：未营销作为底态不单独列，「中收」不再作为可筛标签
// （营销表里的「存在中收」仍照常解析，插旗、图例与企业详情卡照常展示）。
const MARKETING_FILTER_EXCLUDED = new Set(['none', 'fee']);

export function useMapWorkspace({
  activeTab,
  activeIndustry,
  bankRelationOverrides,
  data,
  marketingRecords,
  onIndustryChange,
  provinceRegions,
  setBankRelationOverrides,
  setMarketingRecords,
  shanghaiDistricts,
  updateCompanyTags,
}) {
  const [importNotice, setImportNotice] = useState('');
  const selection = useWorkspaceSelection();
  const clearSelection = selection.clearSelection;
  const fullscreen = useWorkspaceFullscreen(clearSelection);
  // 客户营销点亮（本期仅算力产业启用）：状态由营销事件驱动计算。
  const marketing = useMarketingData({ activeIndustry, companies: data.companies });
  const filters = useWorkspaceFilters({
    activeIndustry,
    data,
    marketingStatusListById: marketing.marketingStatusListById,
    onClearSelection: clearSelection,
    shanghaiDistricts,
  });
  const setRegion = filters.setRegion;
  const resetChainFilters = filters.resetChainFilters;
  const selectionData = useMapSelectionData({
    data,
    industry: activeIndustry,
    mode: filters.filters.mode,
    regionCompanyNames: filters.regionCompanyNames,
    regionFilterActive: filters.regionFilterActive,
    selectedName: selection.selectedName,
  });
  const featureData = useMapFeatureData({
    bankRelationOverrides,
    marketingStatusById: marketing.marketingStatusById,
    marketingStatusListById: marketing.marketingStatusListById,
    relatedCompanies: selectionData.relatedCompanies,
    selectedEntity: selectionData.selectedEntity,
    selectedName: selection.selectedName,
    visibleCompanies: filters.visibleCompanies,
  });

  // 顶部营销统计（随当前筛选联动，按企业 ID 去重）。
  const marketingStats = useMemo(
    () => marketingSummary(filters.visibleCompanies, marketing.marketingStatusById),
    [filters.visibleCompanies, marketing.marketingStatusById],
  );

  // 顶部四个下拉筛选：选项计数直接由企业数据算出（不受当前筛选影响），
  // 为 0 的选项置灰、整组为 0 时该分组不展示。
  const tagFilterGroups = useMemo(() => {
    const companies = data.companies || [];
    return MAP_FILTER_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      options: group.tags.map((tag) => {
        const count = companies.filter((company) => tag.matcher(company)).length;
        return {
          id: tag.id,
          label: tag.label,
          count,
          disabled: count === 0,
          hint: tag.hint,
        };
      }),
    }));
  }, [data.companies]);

  // 「营销进度」下拉：选项与计数来自营销状态表（营销中 / 已开户 / 有存款 / 有贷款）。
  const marketingFilterGroup = useMemo(() => {
    const counts = {};
    for (const statuses of marketing.marketingStatusListById.values()) {
      for (const status of statuses) counts[status] = (counts[status] || 0) + 1;
    }
    return {
      id: 'marketing',
      label: '营销进度',
      options: MARKETING_STATUS_ORDER.filter((key) => !MARKETING_FILTER_EXCLUDED.has(key)).map(
        (key) => ({
          id: key,
          label: MARKETING_FILTER_LABELS[key] || MARKETING_STATUSES[key].label,
          count: counts[key] || 0,
          disabled: !counts[key],
          color: MARKETING_STATUSES[key].color,
        }),
      ),
    };
  }, [marketing.marketingStatusListById]);

  useSelectionGuards({
    activeRelation: selection.activeRelation,
    clearSelection: selection.clearSelection,
    regionCompanyNames: filters.regionCompanyNames,
    regionFilterActive: filters.regionFilterActive,
    relationsForSelected: selectionData.relationsForSelected,
    selectedName: selection.selectedName,
    setActiveRelation: selection.setActiveRelation,
  });

  const mapController = useMapController({
    activeTab,
    isMapFullscreen: fullscreen.isMapFullscreen,
    districtName: filters.filters.district,
    provinceName: filters.filters.province,
    provinceRegions,
    shanghaiDistricts,
    data,
    visibleFeatures: featureData.visibleFeatures,
    overlapFeatures: featureData.overlapFeatures,
    marketingFlagFeatures: featureData.marketingFlagFeatures,
    relationsForSelected: selectionData.relationsForSelected,
    // 营销插旗模式（仅算力产业）：不聚合，每个企业都是独立点位直接展示。
    clusterCompanies: !marketing.marketingEnabled,
    setSelectedName: selection.setSelectedName,
    setActiveRelation: selection.setActiveRelation,
    setActiveOverlap: selection.setActiveOverlap,
  });

  const companyActions = useWorkspaceCompanyActions({
    bankRelationOverrides,
    clearSelection: selection.clearSelection,
    data,
    filters: filters.filters,
    mapRef: mapController.mapRef,
    marketing,
    mappedNames: selectionData.mappedNames,
    marketingRecords,
    setActiveOverlap: selection.setActiveOverlap,
    setActiveRelation: selection.setActiveRelation,
    setBankRelationOverrides,
    setMarketingRecords,
    setImportNotice,
    setSelectedName: selection.setSelectedName,
    updateCompanyTags,
  });

  const focusChina = useCallback(() => {
    setRegion({ province: '', city: '', district: '' });
    mapController.mapRef.current?.fitBounds(
      [
        [73, 18],
        [135, 54],
      ],
      { padding: 56, duration: 700 },
    );
  }, [mapController.mapRef, setRegion]);

  // 顶栏区域切换：'' = 全国；省份全称 = 省筛选 + 地图高亮 + 视野聚焦。
  const changeRegionScope = useCallback(
    (provinceName) => {
      if (!provinceName) {
        focusChina();
        clearSelection();
        return;
      }
      // 直辖市省=市同值，与左栏省下拉的口径一致（onProvinceChange）。
      const city = DIRECT_REGION_MUNICIPALITIES.has(provinceName) ? provinceName : '';
      setRegion({ province: provinceName, city, district: '' });
      clearSelection();
      mapController.focusProvince(provinceName);
    },
    [clearSelection, focusChina, mapController, setRegion],
  );

  const changeIndustry = useCallback(
    (industry) => {
      onIndustryChange?.(industry);
      clearSelection();
      resetChainFilters();
    },
    [clearSelection, onIndustryChange, resetChainFilters],
  );

  return {
    companyDetailPropsFor: companyActions.companyDetailPropsFor,
    changeIndustry,
    filters: filters.filters,
    headerProps: {
      regionScope: filters.filters.province,
      onRegionScopeChange: changeRegionScope,
    },
    importNotice,
    isMapFullscreen: fullscreen.isMapFullscreen,
    mapWorkspaceProps: {
      detailPanelProps: {
        ...companyActions.companyDetailPropsFor(
          selectionData.selectedEntity,
          selectionData.relationsForSelected,
        ),
      },
      filterRailProps: {
        data,
        filters: filters.filters,
        marketingEnabled: marketing.marketingEnabled,
        marketingStats,
        onSearchChange: filters.onSearchChange,
        activeFilterCount: filters.activeFilterCount,
        onClearFilters: filters.clearFilters,
        onModeChange: filters.onModeChange,
        provinceOptions: filters.provinceOptions,
        cityOptions: filters.cityOptions,
        districtOptions: filters.districtOptions,
        isDirectMunicipality: filters.isDirectMunicipality,
        onProvinceChange: filters.onProvinceChange,
        onCityChange: filters.onCityChange,
        onDistrictChange: filters.onDistrictChange,
        onFocusDistrict: mapController.focusDistrict,
      },
      mapStageProps: {
        mapContainerRef: mapController.mapContainerRef,
        activeIndustry,
        activeTag: filters.filters.tag,
        onTagChange: filters.onTagChange,
        tagFilterGroups,
        marketingEnabled: marketing.marketingEnabled,
        marketingGroup: marketingFilterGroup,
        marketingFilter: filters.filters.marketing,
        onMarketingChange: filters.onMarketingChange,
        isMapFullscreen: fullscreen.isMapFullscreen,
        onToggleFullscreen: fullscreen.toggleFullscreen,
        selectedEntity: selectionData.selectedEntity,
        activeRelation: selection.activeRelation,
        onSelectRelation: companyActions.selectRelation,
        onClearRelation: () => selection.setActiveRelation(null),
        activeOverlap: selection.activeOverlap,
        onSelectOverlapCompany: companyActions.selectRelation,
        onClearOverlap: () => selection.setActiveOverlap(null),
        visibleFeatures: featureData.visibleFeatures,
      },
    },
  };
}
