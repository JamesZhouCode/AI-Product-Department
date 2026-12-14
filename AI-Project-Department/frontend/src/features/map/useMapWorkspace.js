import { useCallback, useMemo, useState } from 'react';
import { useMapController } from './useMapController';
import { useMapFeatureData } from './useMapFeatureData';
import { useMapSelectionData } from './useMapSelectionData';
import { useSelectionGuards, useWorkspaceSelection } from './useWorkspaceSelection';
import { useWorkspaceCompanyActions } from './useWorkspaceCompanyActions';
import { useWorkspaceFilters } from './useWorkspaceFilters';
import { useWorkspaceFullscreen } from './useWorkspaceFullscreen';
import { useMarketingData } from '../marketing/useMarketingData';
import { MARKETING_STATUSES, MARKETING_STATUS_ORDER } from '../marketing/marketingModel';
import { DIRECT_REGION_MUNICIPALITIES } from './regionScope';
import { MAP_FILTER_GROUPS } from './mapTags';
import { industryGroupFor } from '../../chainPalette';
import { isUploadOnlyIndustry } from '../app/industryData';
import { summarizeOffChainPeers } from './mapFeatures';
import { mapStatsSummary } from './mapStats';
import { useOffChainRelations } from './useOffChainRelations';

// 「营销进度」下拉的展示文案（与营销旗图例区分：这里强调客户所处阶段）。
const MARKETING_FILTER_LABELS = {
  marketing: '营销中',
  account: '已开户',
  deposit: '有存款',
  loan: '有贷款',
  // 重点产品结算：企业营销信息表的「有重点产品结算」列，表里还没有这一列时计数为 0，选项置灰。
  settlement: '有重点产品结算',
};

// 下拉里「中收」不作为可筛标签（营销表里的「存在中收」仍照常解析，插旗、图例与详情卡照常展示）；
// 未营销作为底态也不单独列。「有重点产品结算」照常列进下拉，表里没有该列时计数 0、选项置灰。
const MARKETING_FILTER_EXCLUDED = new Set(['none', 'fee']);

// 一张图上最多画多少家链外供销商：再多同心圆会铺满屏幕，优先显示关系最多的。
const OFF_CHAIN_MAX_PEERS = 60;
// 图例里把链外点位勾掉时用的空数组：保持引用稳定，避免每次渲染都触发关系重绘。
const NO_OFF_CHAIN_PEERS = [];

export function useMapWorkspace({
  loading = false,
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
  // 图例开关：默认全部显示。progress = 营销进度旗（营销中/已开户/…），
  // opportunity = 营销契机（点位上方的红色感叹号），offChain = 链外供销商点位与连线。
  // 勾掉即隐藏对应的地图标记；信息卡里的链外企业不受这几个开关影响。
  const [legendVisibility, setLegendVisibility] = useState({
    progress: true,
    opportunity: true,
    offChain: true,
  });
  const toggleLegend = useCallback(
    (key) =>
      setLegendVisibility((prev) => ({
        ...prev,
        [key]: !prev[key],
      })),
    [],
  );
  const selection = useWorkspaceSelection();
  const clearSelection = selection.clearSelection;
  const fullscreen = useWorkspaceFullscreen(clearSelection);
  // 客户营销点亮（本期仅算力产业启用）：状态由营销事件驱动计算。
  const marketing = useMarketingData({ activeIndustry, companies: data.companies });
  // 地图视觉：上传数据源产业（算力 / 集成电路）即使还没上传营销信息表，也统一走
  // 「蓝点不聚合 + 营销插旗」这套新样式，不再回落到按环节配色的聚合气泡；
  // 非上传源产业沿用旧样式，除非它自己上传了营销表（如储能）。
  // activeIndustry 传进来的是产业名称（如「集成电路」），先归一成 id 再判断。
  const flagsMode =
    isUploadOnlyIndustry(industryGroupFor(activeIndustry)) || marketing.hasTableMarketing;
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

  // 链外供销商：对端不在链、没有经纬度，选中企业时按需拉取，地图上环绕排布。
  // 对端可能上百家（泰豪 270 家），全画会糊成一团：按关系条数取前 N 家上地图，
  // 其余在图例里用「共 X 家」提示。
  const offChain = useOffChainRelations({
    industryId: industryGroupFor(activeIndustry),
    companyName: selectionData.selectedEntity?.name || '',
  });
  const offChainPeerGroups = useMemo(
    () => summarizeOffChainPeers(offChain.relations, selectionData.selectedEntity?.name || ''),
    [offChain.relations, selectionData.selectedEntity],
  );
  const offChainPeers = useMemo(
    () => offChainPeerGroups.slice(0, OFF_CHAIN_MAX_PEERS),
    [offChainPeerGroups],
  );
  const offChainSummary = useMemo(
    () => ({
      // 后端按全量索引报的对端家数（limit 截断前的真值），没有时退回本地汇总数。
      total: Math.max(offChain.peerCount || 0, offChainPeerGroups.length),
      shown: offChainPeers.length,
    }),
    [offChain.peerCount, offChainPeerGroups.length, offChainPeers.length],
  );

  // 左侧「统计概览」：企业总数 + 分层分布 + 重大营销线索 + 营销阶段，口径见 mapStats.js。
  const mapStats = useMemo(
    () => mapStatsSummary(filters.visibleCompanies, marketing.marketingStatusListById),
    [filters.visibleCompanies, marketing.marketingStatusListById],
  );

  // 顶部五个下拉筛选：选项计数直接由企业数据算出（不受当前筛选影响），
  // 为 0 的选项置灰、整组为 0 时该分组不展示。
  // hideEmptyOptions 的组（重大项目）例外：原表里没有该类型就整条不出现，不留灰选项。
  const tagFilterGroups = useMemo(() => {
    const companies = data.companies || [];
    return MAP_FILTER_GROUPS.map((group) => {
      const options = group.tags.map((tag) => {
        const count = companies.filter((company) => tag.matcher(company)).length;
        return {
          id: tag.id,
          label: tag.label,
          count,
          disabled: count === 0,
          hint: tag.hint,
        };
      });
      return {
        id: group.id,
        label: group.label,
        keepWhenEmpty: Boolean(group.keepWhenEmpty),
        emptyHint: group.emptyHint || '',
        options: group.hideEmptyOptions ? options.filter((option) => option.count > 0) : options,
      };
    });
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
      // 还没上传营销表的产业（如集成电路）也保留这个入口：选项置灰 + 提示，
      // 避免同一个地图页在不同产业之间少一个下拉、看起来像两套界面。
      keepWhenEmpty: true,
      emptyHint: '当前产业还没有上传「企业营销信息表」，上传后可按营销阶段筛选',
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
    // 链外供销对端（无坐标）：按固定像素半径环绕选中企业绘制，随缩放重算。
    // 图例里勾掉「非链上企业」时传空数组，点位与连线一起从地图上撤掉（信息卡不受影响）。
    offChainPeers: legendVisibility.offChain ? offChainPeers : NO_OFF_CHAIN_PEERS,
    // 当前选中企业：关系线的箭头方向与蓝/橙配色按「该企业在关系里的角色」判定。
    selectedEntityName: selectionData.selectedEntity?.name || '',
    // 营销插旗模式（蓝点不聚合）：上传数据源产业一律使用，不论有没有营销表。
    clusterCompanies: !flagsMode,
    // 图例开关控制对应图层的可见性。
    showMarketingFlags: legendVisibility.progress,
    showOpportunityMarks: legendVisibility.opportunity,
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
    // 地图实例 style 加载完成（MapLibre load 事件）：首屏落在「地图拓客」时，
    // 进度条要等它真能画点才算加载完，否则 100% 之后还要再空等几秒。
    mapReady: mapController.mapReady,
    mapWorkspaceProps: {
      detailPanelProps: {
        ...companyActions.companyDetailPropsFor(
          selectionData.selectedEntity,
          selectionData.relationsForSelected,
          // 链外对端一并传给信息卡：链上企业排前面，链外企业接在后面。
          offChain.relations,
        ),
      },
      filterRailProps: {
        data,
        loading,
        filters: filters.filters,
        marketingEnabled: flagsMode,
        marketingDataEnabled: marketing.hasTableMarketing,
        stats: mapStats,
        onSearchChange: filters.onSearchChange,
        activeFilterCount: filters.activeFilterCount,
        onClearFilters: filters.clearFilters,
        onModeChange: filters.onModeChange,
        provinceOptions: filters.provinceOptions,
        cityOptions: filters.cityOptions,
        isDirectMunicipality: filters.isDirectMunicipality,
        onProvinceChange: filters.onProvinceChange,
        onCityChange: filters.onCityChange,
      },
      mapStageProps: {
        mapContainerRef: mapController.mapContainerRef,
        activeIndustry,
        activeTag: filters.filters.tag,
        onTagChange: filters.onTagChange,
        tagFilterGroups,
        marketingEnabled: flagsMode,
        marketingDataEnabled: marketing.hasTableMarketing,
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
        legendVisibility,
        onLegendToggle: toggleLegend,
        offChainSummary,
      },
    },
  };
}
