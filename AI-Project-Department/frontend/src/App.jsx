import { startTransition, useEffect, useMemo, useState } from 'react';
import { INDUSTRY_OPTIONS } from './chainPalette';
import { IndustryFlowPage, IntegratedCircuitFishbonePage } from './insightPages';
import AnalysisPage from './features/analysis/AnalysisPage';
import PolicyNewPage from './features/policyNew/PolicyNewPage';
import CreditOverviewPage from './features/credit/CreditOverviewPage';
import FinReportPage from './features/finreport/FinReportPage';
import AppHeader from './features/app/AppHeader';
import { bootStageLabel, bootTargetOf } from './features/app/bootProgress';
import DataLoadingBar from './features/app/DataLoadingBar';
import { useDataProgress } from './features/app/useDataProgress';
import SideRail from './features/app/SideRail';
import { NAV_GROUPS, tabDisabledOf } from './features/app/navGroups';
import ChainAssistantPage from './features/assistant/ChainAssistantPage';
import { useAppData } from './features/app/useAppData';
import ErrorBoundary from './features/app/ErrorBoundary';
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
  // 工作台分两帧挂载：先让加载遮罩单独上屏，再挂工作台。
  // 工作台首次渲染要处理 2000+ 企业 / 4 万条关系并初始化 MapLibre，实测主线程会
  // 连续阻塞 1.4s；若遮罩与工作台同一批提交，用户先看到的是白屏、进度条要等几秒
  // 才出现。拆开后遮罩先画出，再用 transition 让重渲染可被浏览器中断、动画不冻住。
  const [workspaceMounted, setWorkspaceMounted] = useState(false);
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
  // 管理员批量替换财报后递增，驱动财报页清除缓存并重拉当前产业链数据。
  const [finReportVersion, setFinReportVersion] = useState(0);
  // 图谱 → 分析 的入口已下线；仅保留分析 → 图谱的联动定位。
  const [atlasFocusLevel2, setAtlasFocusLevel2] = useState('');
  // 企业关注名单：图谱卡 / 授信卡 / 生态经营版面共用同一份状态（App 级单实例）。
  const followed = useFollowedCompanies();
  const {
    bankRelationOverrides,
    catalogReady,
    data,
    dataError,
    dataSettled,
    dataWarning,
    detailsSettled,
    geoSettled,
    industryOptions,
    loading,
    marketingRecords,
    provinceRegions,
    reloadData,
    setBankRelationOverrides,
    setMarketingRecords,
    shanghaiDistricts,
    updateCompanyTags,
  } = useAppData(activeIndustry, atlasDataVersion);
  const mapWorkspace = useMapWorkspace({
    activeTab,
    activeIndustry,
    loading,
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

  // 进入工作台 / 换产业的首屏进度：按**真实阶段**合成目标值，全部就绪才到 100%。
  // 落地页停留期间数据就已经开始加载，所以「进入」这一刻也要完整走一遍 0→100，
  // 让用户能确认「数据确实加载完了」，而不是进来就看见一屏空白或半截数据。
  const bootKey = entered ? `${activeIndustry}|${atlasDataVersion}` : '';
  const [paintedKey, setPaintedKey] = useState('');
  // 「首屏画完」：数据 / 详情 / 区划都就绪后再等两帧，确认 DOM 已经提交
  // （卡片、统计数字真的渲染出来了）。首屏落在「地图拓客」时还要等 MapLibre
  // load 完成，否则 100% 之后还要再空等几秒才看到点位。
  useEffect(() => {
    if (!bootKey || !dataSettled || !detailsSettled || !geoSettled) return undefined;
    if (activeTab === 'map' && !mapWorkspace.mapReady) return undefined;
    let raf = 0;
    let frame = 2;
    const step = () => {
      if (frame === 0) {
        setPaintedKey(bootKey);
        return;
      }
      frame -= 1;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [bootKey, dataSettled, detailsSettled, geoSettled, activeTab, mapWorkspace.mapReady]);
  const painted = Boolean(bootKey) && paintedKey === bootKey;

  // 阶段权重：目录 6 / 企业数据包 50 / 企业详情 16 / 行政区划 8 / 首屏绘制 20。
  // 合成规则与文案阈值放在 bootProgress.js（纯函数，有单测锁住，防止顺序走形）。
  const bootTarget = !entered
    ? 0
    : bootTargetOf({
        catalog: catalogReady,
        data: dataSettled,
        details: detailsSettled,
        geo: geoSettled,
        painted,
      });
  // 阶段文案直接由目标值推导，保证与百分比严格同向。
  const bootStage = entered ? bootStageLabel(bootTarget) : '';
  // 还在等外部数据时才允许进度条慢速爬升（已就绪的阶段不再虚增）。
  const booting = entered && bootTarget < 100;
  // 切产业加载遮罩：进度未满 100% 时锁住全部按钮（inert + 遮罩层吃点击）。
  const loadProgress = useDataProgress(bootTarget, { resetKey: bootKey });

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, []);

  // 遮罩先上屏一帧，再挂工作台（见 workspaceMounted 的注释）。
  useEffect(() => {
    if (!entered || workspaceMounted) return undefined;
    const raf = requestAnimationFrame(() => startTransition(() => setWorkspaceMounted(true)));
    return () => cancelAnimationFrame(raf);
  }, [entered, workspaceMounted]);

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
  // 分层分类要的是全量在链企业（不受顶栏区域筛选影响），并带出加载/提示状态。
  const creditAtlas = useMemo(
    () => ({ ...data, loading, dataWarning }),
    [data, loading, dataWarning],
  );

  const handleIndustryChange = (industry) => {
    mapWorkspace.changeIndustry(industry);
  };

  // 分析 → 图谱：切到图谱并定位对应二级环节节点。
  const openAtlas = (level1, level2) => {
    setAtlasFocusLevel2(level2 || '');
    setActiveTab('fishbone');
  };

  const isAssistant = workspace === 'assistant';
  // 置灰页签（生态经营整组等）：拦截所有入口（含问答联动、页内跳转），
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

  // 加载遮罩单独抽出来：工作台还没挂载时也要能渲染（否则遮罩会被首屏渲染阻塞）。
  const loadingBar = (
    <DataLoadingBar
      visible={loadProgress.visible}
      target={loadProgress.target}
      stage={bootStage}
      industry={activeIndustry}
      creeping={booting}
      resetKey={bootKey}
      onComplete={loadProgress.dismiss}
    />
  );

  // 点击进入后的第一帧：只挂遮罩，工作台留到下一帧（transition 内）再挂。
  if (!workspaceMounted) return <div className="app-frame">{loadingBar}</div>;

  return (
    <div className="app-frame">
      <SideRail value={workspace} onChange={setWorkspace} blocked={loadProgress.blocking} />
      <div
        className={`app-shell ${mapWorkspace.isMapFullscreen ? 'map-fullscreen' : ''} ${
          isAssistant ? 'is-assistant' : ''
        }`}
        inert={loadProgress.blocking}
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
          onFinReportDataChange={() => setFinReportVersion((version) => version + 1)}
          ecoCount={followed.count}
          {...mapWorkspace.headerProps}
        />
        {/* 数据来自外部上传表，单个页面渲染抛错不应让整棵树卸载（白屏）。
            边界只包住正文区（地图 + 各页签）：顶栏 / 导航保留，用户仍能切页签。 */}
        <ErrorBoundary
          resetKey={`${activeIndustry}|${activeTab}|${workspace}|${atlasDataVersion}|${finReportVersion}`}
        >
          <MapWorkspace
            active={!isAssistant && activeTab === 'map'}
            dataError={dataError}
            dataWarning={dataWarning}
            loading={loading}
            onReloadData={reloadData}
            {...mapWorkspace.mapWorkspaceProps}
          />
          {isAssistant && (
            <ChainAssistantPage
              selectedIndustry={activeIndustry}
              data={data}
              onNavigate={openFromAssistant}
            />
          )}
          {!isAssistant && activeTab === 'policyNew' && (
            <PolicyNewPage selectedIndustry={activeIndustry} />
          )}
          {!isAssistant && activeTab === 'flow' && (
            <IndustryFlowPage
              selectedIndustry={activeIndustry}
              companyDetailPropsFor={mapWorkspace.companyDetailPropsFor}
              atlas={creditAtlas}
            />
          )}
          {!isAssistant && activeTab === 'fishbone' && (
            <IntegratedCircuitFishbonePage
              data={atlasData}
              loading={loading}
              selectedIndustry={activeIndustry}
              companyDetailPropsFor={mapWorkspace.companyDetailPropsFor}
              focusLevel2={atlasFocusLevel2}
              followed={followed}
              regionScope={regionScope}
            />
          )}
          {!isAssistant && activeTab === 'credit' && (
            <CreditOverviewPage
              selectedIndustry={activeIndustry}
              atlas={creditAtlas}
              followed={followed}
            />
          )}
          {!isAssistant && activeTab === 'finreport' && (
            <FinReportPage
              selectedIndustry={activeIndustry}
              atlas={creditAtlas}
              finReportVersion={finReportVersion}
            />
          )}
          {!isAssistant && activeTab === 'eco' && (
            <EcoPage followed={followed} onNavigate={handleTabChange} />
          )}
          {!isAssistant && activeTab === 'analysis' && (
            <AnalysisPage selectedIndustry={activeIndustry} onViewAtlas={openAtlas} />
          )}
        </ErrorBoundary>
      </div>
      {/* 进入工作台 / 换产业 / 重新上传数据时的加载遮罩：居中进度条 + 百分比气泡。
          进度由真实阶段合成，未满 100% 不放开交互。 */}
      {loadingBar}
    </div>
  );
}

export default App;
