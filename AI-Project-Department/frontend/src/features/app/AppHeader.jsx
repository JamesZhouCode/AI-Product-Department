import { useState } from 'react';
import './AppHeader.css';
import { publicPath } from '../../shared/publicPaths';
import IndustrySwitcher from './IndustrySwitcher';
import { WorkspaceGroupNav, WorkspaceSubTabs } from './WorkspaceTabs';
import { PLATFORM_VERSION, DATA_UPDATED_AT } from './platformVersion';
import { PROVINCE_SCOPE_OPTIONS } from '../map/regionScope';
import AdminPanel from '../admin/AdminPanel';

const brandLogo = publicPath('assets/brand-logo.png');

export default function AppHeader({
  activeTab,
  activeIndustry,
  industryOptions,
  regionScope = '',
  onIndustryChange,
  onRegionScopeChange,
  onTabChange,
  onAtlasDataSourceChange,
  onFinReportDataChange,
  ecoCount = 0,
}) {
  const [adminOpen, setAdminOpen] = useState(false);
  // 与浏览器 Alt+← 等价：回退会话历史一步。内网部署时 demo 嵌在宿主页面里，
  // 菜单切换的历史记录由宿主页维护，回退即返回上一个菜单。
  const handleBack = () => {
    window.history.back();
  };
  return (
    <>
      <header className="topbar">
        <div className="brand-area">
          <div className="brand-block">
            <div className="brand-mark" aria-label="百核千链" role="img">
              <img src={brandLogo} alt="" />
            </div>
            <div className="brand-copy">
              <div className="brand-title">
                百核千链
                <span>{PLATFORM_VERSION}</span>
              </div>
              <div className="brand-subtitle">
                <span>数据更新日期{DATA_UPDATED_AT}</span>
              </div>
            </div>
          </div>
          <div className="chain-name" aria-label="当前产业链">
            {activeIndustry ? `${activeIndustry}链` : '产业链'}
          </div>
        </div>
        <WorkspaceGroupNav activeTab={activeTab} onChange={onTabChange} ecoCount={ecoCount} />
        <div className="top-actions">
          <IndustrySwitcher
            value={activeIndustry}
            options={industryOptions}
            onChange={onIndustryChange}
          />
          <select
            className={`region-scope-select ${regionScope ? 'is-active' : ''}`}
            value={regionScope}
            aria-label="区域范围：全国或省份"
            onChange={(event) => onRegionScopeChange(event.target.value)}
          >
            <option value="">全国</option>
            {PROVINCE_SCOPE_OPTIONS.map((province) => (
              <option key={province} value={province}>
                {province}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="admin-entry"
            data-testid="admin-entry"
            aria-label="管理员入口"
            title="管理员入口"
            onClick={() => setAdminOpen(true)}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <path
                fill="currentColor"
                d="M12 2 4 5v6c0 5.1 3.4 9.7 8 11 4.6-1.3 8-5.9 8-11V5l-8-3Zm0 2.2 6 2.2v4.6c0 4-2.6 7.6-6 8.8-3.4-1.2-6-4.8-6-8.8V6.4l6-2.2Zm-1 3.3v5.5h2V7.5h-2Zm0 7v2h2v-2h-2Z"
              />
            </svg>
            <span>管理</span>
          </button>
          <button
            type="button"
            className="back-entry"
            data-testid="app-back"
            aria-label="返回上一页"
            title="返回上一页（Alt+←）"
            onClick={handleBack}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19 12H5m0 0 6-6m-6 6 6 6"
              />
            </svg>
            <span>返回</span>
          </button>
        </div>
      </header>
      {/* 二级页签单独一栏：紧跟顶栏下方，只显示当前一级分组下的页签 */}
      <WorkspaceSubTabs activeTab={activeTab} onChange={onTabChange} />
      {adminOpen && (
        <AdminPanel
          industry={activeIndustry}
          initialSection={activeTab === 'finreport' ? 'finreport' : 'atlas'}
          onClose={() => setAdminOpen(false)}
          onDataSourceChange={onAtlasDataSourceChange}
          onFinReportChange={onFinReportDataChange}
        />
      )}
    </>
  );
}
