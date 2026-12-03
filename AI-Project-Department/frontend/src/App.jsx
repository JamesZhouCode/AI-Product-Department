import { useEffect, useMemo, useState } from 'react';
import { INDUSTRY_OPTIONS } from './chainPalette';
import { IndustryFlowPage, IntegratedCircuitFishbonePage, WeeklyReportPage } from './insightPages';
import AnalysisPage from './features/analysis/AnalysisPage';
import PolicyNewPage from './features/policyNew/PolicyNewPage';
import CreditOverviewPage from './features/credit/CreditOverviewPage';
import FinReportPage from './features/finreport/FinReportPage';
import AppHeader from './features/app/AppHeader';
import SideRail from './features/app/SideRail';
import { NAV_GROUPS, tabDisabledOf } from './features/app/navGroups';
import ChainAssistantPage from './features/assistant/ChainAssistantPage';
import { useAppData } from './features/app/useAppData';
import MapWorkspace from './features/map/MapWorkspace';
import { useMapWorkspace } from './features/map/useMapWorkspace';
import { filterCompaniesByRegionScope } from './features/map/regionScopeFilter';
import EcoPage from './features/eco/EcoPage';
import useFollowedCompanies from './features/eco/useFollowedCompanies';
import LandingHub from './features/landing/LandingHub';
import './features/app/AppShell.css';

function App() {
  // 落地页（对公智能经营平台）→ 点击「产业驱动链」进入产业链工作台。
  const [entered, setEntered] = useState(false);
  // 左侧导航：全景链图（现有全部功能）/ 工具箱（小工具聚合，当前全部开发中）。
  const [workspace, setWorkspace] = useState('atlas');
  // 打开页面默认落在「产业建链 · 产业图谱」。
  const [activeTab, setActiveTab] = useState('fishbone');
  // 一级链提升到 App：数据分片加载与地图筛选共用同一个来源，避免双向同步。
  // 默认进入「储能产业」，与授信 tab 的完整数据口径对齐。
  const defaultIndustry = INDUSTRY_OPTIONS.includes('储能产业') ? '储能产业' : INDUSTRY_OPTIONS[0];
  const [activeIndustry, setActiveIndustry] = useState(defaultIndustry);
  // 管理员上传 Excel 后递增，驱动数据源重读并刷新所有依赖 data 的页面。
  const [atlasDataVersion, setAtlasDataVersion] = useState(0);
  // 图谱 → 分析 / 分析 → 图谱 的双向联动定位。
  const [analysisFocus, setAnalysisFocus] = useState({ level1: '', level2: '' });
  const [atlasFocusLevel2, setAtlasFocusLevel2] = useState('');
  // 企业关注名单：图谱卡 / 授信卡 / 生态经营版面共用同一份状态（App 级单实例）。
  const followed = useFollowedCompanies();
  const {
    bankRelationOverrides,
    data,
    dataError,
    dataWarning,
    industryOptions,
    loading,
    marketingRecords,
    provinceRegions,
    setBankRelationOverrides,
    setMarketingRecords,
    shanghaiDistricts,
    updateCompanyTags,
  } = useAppData(activeIndustry, atlasDataVersion);
  const mapWorkspace = useMapWorkspace({
    activeTab,
    activeIndustry,
    bankRelationOverrides,
    data,
    marketingRecords,
    onIndustryChange: setActiveIndustry,
    provinceRegions,
    setBankRelationOverrides,
    setMarketingRecords,
    shanghaiDistricts,
    updateCompanyTags,
  });

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, []);

  // 顶栏区域筛选：严格按企业数据的「省」字段过滤（管理员上传 Excel 的省列），
  // 只用于产业图谱卡片；地图仍走自身的 visibleCompanies 口径。
  const regionProvince = mapWorkspace.filters.province;
  const regionScope = useMemo(
    () => filterCompaniesByRegionScope(data.companies, regionProvince),
    [data.companies, regionProvince],
  );
  const atlasData = useMemo(
    () => ({ ...data, companies: regionScope.scopedCompanies }),
    [data, regionScope],
  );

  const handleIndustryChange = (industry) => {
    mapWorkspace.changeIndustry(industry);
  };

  // 图谱 → 分析：带上一级 / 二级环节定位到对应行业分析报告。
  const openAnalysis = (level1, level2) => {
    setAnalysisFocus({ level1: level1 || '', level2: level2 || '' });
    setActiveTab('analysis');
  };

  // 分析 → 图谱：切到图谱并定位对应二级环节节点。
  const openAtlas = (level1, level2) => {
    setAtlasFocusLevel2(level2 || '');
    setActiveTab('fishbone');
  };

  const isAssistant = workspace === 'assistant';
  // 置灰页签（生态经营整组、财报分析等）：拦截所有入口（含问答联动、页内跳转），
  // 避免用户绕过置灰页签进入未开放的版面。判断依据为 navGroups 的 group/tab disabled。
  const isTabDisabled = (tab) => {
    if (tabDisabledOf(tab)) return true;
    const group = NAV_GROUPS.find((item) => item.tabs.some(([id]) => id === tab));
    return Boolean(group && group.disabled);
  };
  const handleTabChange = (tab) => {
    if (!isTabDisabled(tab)) setActiveTab(tab);
  };
  // 从问答里点「打开政策解读」这类动作：先回到全景链图，再定位到对应页签。
  const openFromAssistant = (tab) => {
    setWorkspace('atlas');
    if (tab) handleTabChange(tab);
  };

  // 落地页：仅作 UI 演示，点击「产业驱动链」跳转百核千链工作台。
  if (!entered) return <LandingHub onEnterIndustry={() => setEntered(true)} />;

  return (
    <div className="app-frame">
      <SideRail value={workspace} onChange={setWorkspace} />
      <div
        className={`app-shell ${mapWorkspace.isMapFullscreen ? 'map-fullscreen' : ''} ${
          isAssistant ? 'is-assistant' : ''
        }`}
      >
        <span className="sr-only" role="status" aria-live="polite">
          {mapWorkspace.importNotice}
        </span>
        <AppHeader
          activeIndustry={activeIndustry}
          data={data}
          activeTab={activeTab}
          industryOptions={industryOptions}
          onIndustryChange={handleIndustryChange}
          onTabChange={handleTabChange}
          onAtlasDataSourceChange={() => setAtlasDataVersion((version) => version + 1)}
          ecoCount={followed.count}
          {...mapWorkspace.headerProps}
        />
        <MapWorkspace
          active={!isAssistant && activeTab === 'map'}
          dataError={dataError}
          dataWarning={dataWarning}
          loading={loading}
          {...mapWorkspace.mapWorkspaceProps}
        />
        {isAssistant && (
          <ChainAssistantPage
            selectedIndustry={activeIndustry}
            data={data}
            onNavigate={openFromAssistant}
          />
        )}
        {!isAssistant && activeTab === 'policyNew' && <PolicyNewPage selectedIndustry={activeIndustry} />}
        {!isAssistant && activeTab === 'flow' && (
          <IndustryFlowPage
            selectedIndustry={activeIndustry}
            companyDetailPropsFor={mapWorkspace.companyDetailPropsFor}
          />
        )}
        {!isAssistant && activeTab === 'fishbone' && (
          <IntegratedCircuitFishbonePage
            data={atlasData}
            selectedIndustry={activeIndustry}
            companyDetailPropsFor={mapWorkspace.companyDetailPropsFor}
            focusLevel2={atlasFocusLevel2}
            onViewAnalysis={openAnalysis}
            followed={followed}
            regionScope={regionScope}
          />
        )}
        {!isAssistant && activeTab === 'report' && (
          <WeeklyReportPage data={data} selectedIndustry={activeIndustry} />
        )}
        {!isAssistant && activeTab === 'credit' && (
          <CreditOverviewPage selectedIndustry={activeIndustry} followed={followed} />
        )}
        {!isAssistant && activeTab === 'finreport' && (
          <FinReportPage selectedIndustry={activeIndustry} />
        )}
        {!isAssistant && activeTab === 'eco' && (
          <EcoPage followed={followed} onNavigate={handleTabChange} />
        )}
        {!isAssistant && activeTab === 'analysis' && (
          <AnalysisPage
            selectedIndustry={activeIndustry}
            focusLevel1={analysisFocus.level1}
            focusLevel2={analysisFocus.level2}
            onViewAtlas={openAtlas}
          />
        )}
      </div>
    </div>
  );
}

export default App;
