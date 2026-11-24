import './AppHeader.css';
import { publicPath } from '../../shared/publicPaths';
import IndustrySwitcher from './IndustrySwitcher';
import { WorkspaceGroupNav, WorkspaceSubTabs } from './WorkspaceTabs';
import { PLATFORM_VERSION, DATA_UPDATED_AT } from './platformVersion';

const brandLogo = publicPath('assets/brand-logo.png');

export default function AppHeader({
  activeTab,
  activeIndustry,
  industryOptions,
  isNationalScope,
  isShanghaiScope,
  onIndustryChange,
  onFocusChina,
  onFocusShanghai,
  onTabChange,
  ecoCount = 0,
}) {
  return (
    <>
      <header className="topbar">
        <div className="brand-area">
          <div className="brand-block">
            <div className="brand-mark" aria-label="百核千链（智能体）" role="img">
              <img src={brandLogo} alt="" />
            </div>
            <div className="brand-copy">
              <div className="brand-title">百核千链（智能体）</div>
              <div className="brand-subtitle">
                <span>当前版本{PLATFORM_VERSION}</span>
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
          <button
            className={isNationalScope ? 'primary-button' : 'ghost-button'}
            aria-pressed={isNationalScope}
            onClick={onFocusChina}
          >
            全国
          </button>
          <button
            className={isShanghaiScope ? 'primary-button' : 'ghost-button'}
            aria-pressed={isShanghaiScope}
            onClick={onFocusShanghai}
          >
            上海
          </button>
        </div>
      </header>
      {/* 二级页签单独一栏：紧跟顶栏下方，只显示当前一级分组下的页签 */}
      <WorkspaceSubTabs activeTab={activeTab} onChange={onTabChange} />
    </>
  );
}
