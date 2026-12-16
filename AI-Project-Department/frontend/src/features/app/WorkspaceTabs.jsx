import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { NAV_GROUPS, navGroupOf } from './navGroups';
import { PLATFORM_VERSION, DATA_UPDATED_AT } from './platformVersion';
import './WorkspaceTabs.css';

/**
 * 顶栏一级分组：只放「产业建链 / 智能决策 / 生态经营」三个一级标题。
 * 点击一级标题进入该组第一个页签（二级标题默认显示第一个）。
 * disabled 分组（如开发中的功能）置灰展示、不可点击、不参与激活高亮。
 */
export function WorkspaceGroupNav({ activeTab, onChange, ecoCount = 0 }) {
  const activeGroup = navGroupOf(activeTab);

  return (
    <nav className="tabbar" aria-label="产业链工作台分组" role="tablist">
      {NAV_GROUPS.map((group, groupIndex) => {
        const isDisabled = Boolean(group.disabled);
        const isActive = !isDisabled && activeGroup === group.key;

        return (
          <div className={`nav-group ${isActive ? 'is-active' : ''}`} key={group.key}>
            {groupIndex > 0 && <span className="nav-group-divider" aria-hidden="true" />}
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-disabled={isDisabled || undefined}
              disabled={isDisabled || undefined}
              className={`nav-group-label ${isDisabled ? 'is-disabled' : ''}`}
              title={
                isDisabled
                  ? `${group.label}（${group.disabledTip || '开发中'}）`
                  : `进入「${group.label}」`
              }
              onClick={isDisabled ? undefined : () => onChange(group.tabs[0][0])}
            >
              {group.label}
              {isDisabled ? (
                <span className="nav-group-coming">{group.disabledTip || '开发中'}</span>
              ) : (
                group.key === 'eco' &&
                ecoCount > 0 && (
                  <span className="nav-group-count">{ecoCount > 99 ? '99+' : ecoCount}</span>
                )
              )}
            </button>
          </div>
        );
      })}
    </nav>
  );
}

// 变更说明：当前版本内容暂为空，弹窗内统一显示「暂无」。
const CHANGELOG = {
  version: PLATFORM_VERSION,
  updatedAt: DATA_UPDATED_AT,
};

function ChangelogModal({ onClose }) {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // 变更说明挂到 body 上：二级页签栏在顶栏（z-index 5）的层叠上下文里，
  // 直接就地渲染会被地图左栏（z-index 12）和筛选条（z-index 6/7）压住，
  // 表现为弹窗上「透出」地图的筛选标签。Portal 出来后按根层叠比较，遮罩才盖得住地图。
  return createPortal(
    <div className="changelog-overlay" role="presentation" onClick={onClose}>
      <div
        className="changelog-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${CHANGELOG.version} 变更说明`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="changelog-head">
          <h3>
            {CHANGELOG.version} 变更说明
            <span className="changelog-date">数据更新日期 {CHANGELOG.updatedAt}</span>
          </h3>
          <button type="button" className="changelog-close" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="changelog-body">
          <p className="changelog-empty">暂无</p>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 顶栏下方的二级页签栏：目标语居左、页签居右，整条与下方内容区合成一体。
 * goal 为 'changelog' 时，左侧显示「变更说明」+ 感叹号图标，点击弹出版本变更弹窗。
 * 页签支持 { disabled, tip }：置灰展示、不可点击、带「开发中」标记。
 */
export function WorkspaceSubTabs({ activeTab, onChange }) {
  const activeGroup = navGroupOf(activeTab);
  const currentGroup = NAV_GROUPS.find((group) => group.key === activeGroup) || NAV_GROUPS[0];
  const [changelogOpen, setChangelogOpen] = useState(false);

  return (
    <nav className="subbar" aria-label={`${currentGroup.label}功能页签`}>
      <div className="subbar-inner">
        <p className={`subbar-goal ${currentGroup.goal === 'changelog' ? 'is-changelog' : ''}`}>
          {currentGroup.goal === 'changelog' ? (
            <>
              <span className="changelog-label">变更说明</span>
              <button
                type="button"
                className="changelog-trigger"
                aria-label="查看版本变更说明"
                title="查看版本变更说明"
                onClick={() => setChangelogOpen(true)}
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9.2" stroke="currentColor" strokeWidth="1.7" />
                  <path d="M12 7.4v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <circle cx="12" cy="16.4" r="1.15" fill="currentColor" />
                </svg>
              </button>
            </>
          ) : (
            <>
              <b>{currentGroup.label}</b>
              {currentGroup.goal}
            </>
          )}
        </p>
        <div className="subbar-tabs">
          {currentGroup.tabs.map(([tab, label, opts]) => {
            const isDisabled = Boolean(opts && opts.disabled) || Boolean(currentGroup.disabled);
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={!isDisabled && activeTab === tab}
                aria-disabled={isDisabled || undefined}
                className={`tab-button ${!isDisabled && activeTab === tab ? 'active' : ''} ${
                  isDisabled ? 'is-disabled' : ''
                }`}
                title={isDisabled ? `${label}（${(opts && opts.tip) || '开发中'}）` : undefined}
                onClick={isDisabled ? undefined : () => onChange(tab)}
              >
                <span>{label}</span>
                {isDisabled && <i className="tab-coming">{(opts && opts.tip) || '开发中'}</i>}
              </button>
            );
          })}
        </div>
      </div>
      {changelogOpen && <ChangelogModal onClose={() => setChangelogOpen(false)} />}
    </nav>
  );
}
