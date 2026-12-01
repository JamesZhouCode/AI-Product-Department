import { useEffect, useState } from 'react';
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

// v1.1 变更说明：与上一版本（v1.0）相比的功能变更与数据变更。
const CHANGELOG = {
  version: PLATFORM_VERSION,
  updatedAt: DATA_UPDATED_AT,
  features: [
    '品牌升级：平台更名为「百核千链（智能体）」，顶栏直接展示当前产业链与数据版本信息。',
    '左侧导航新增「工具箱」：聚合链知智答、访前报告、科技企业重点画像、产品推荐等小工具（陆续开放中）。',
    '「产业建链」页签调整：去除「流程」页签；「图谱 / 地图」更名「产业图谱 / 地图拓客」。',
    '「智能决策」页签调整：「授信」更名「分层分类」；去除「行业 / 政策 / 周报」页签；新增「财报分析」页签（开发中）。',
    '新增「政策与报告」分组：聚合政策分析、每周汇报、行研报告三个页签。',
    '产业图谱页头部改为全量企业统计：企业总数、上游 / 中游 / 下游分布、一级与二级环节数。',
    '地图拓客新增「营销插旗」模式（算力产业，以及上传了企业营销信息表的产业链）：不聚合、每个企业独立成点；以彩色旗子表示营销状态（蓝=已营销、绿=已开户、橙=已存款、红=已贷款、紫=中收），一个企业达成多个阶段时插多面旗（最高档旗插在企业点位上，低档旗向右依次展开）；插旗模式下企业点统一为蓝色，不再按环节分色。',
    '营销状态改为管理员上传的《企业营销信息表》驱动：已营销 / 已开户 / 已存款 / 已贷款 / 存在中收 + 各级别，表里没有的企业即未营销；原先按序号轮转的演示营销事件已全部移除。',
  ],
  data: [
    '数据更新日期 2026-11-20：储能产业链全量 2,457 家企业（上市 376 家、非上市 2,081 家）。',
    `数据更新日期 ${DATA_UPDATED_AT}：算力产业在链企业按客户池 v2.7 基准更新——2,124 家全量入链（上市 390 家、非上市 1,734 家），较上一版 3,475 家精简；下游段非上市、算力基础设施非上市、L3 线索级小体量企业移出，上市企业全部保留；原无环节归属的 258 家已按业务关键词判归环节并入链。`,
    `去除「算力需求方」环节：16 家需求侧企业移出在链并归档（含科大讯飞、启明星辰、拓尔思等），在链企业调整为 2,108 家（上市 386 家、非上市 1,722 家），链骨架为 4 个一级环节 / 17 个二级环节；涉及需求侧企业的 6 条链内关系同步剔除，移出企业共 1,695 家归档，不再进入地图 / 图谱 / 授信。`,
    `算力在链关系 1,454 条（供应 1,389、同一集团 39、股权 23、同一实控人 3），覆盖 456 家企业；移出的 1,695 家企业归档于链文件，不再进入地图 / 图谱 / 授信。`,
    `产业地图算力企业全量上图：在链 2,108 家中已定位落点 2,086 家（1,921 家原「待补」企业按城市质心兜底 + 公开资料核实补齐坐标，标「区域参考」）；22 家境外主体 / 占位条目 / 名称待核验暂不定位。`,
    '环节口径升级：原「二级 / 三级环节」更名为「一级 / 二级环节」，储能产业链为 7 个一级环节、24 个二级环节（上中下游分段不再计入环节编号）。',
    '头部企业分档：龙头 70 家、骨干 464 家、长尾 1,923 家。',
    '链内企业关系 2,966 条（供应 2,905 条、同一实控人 20 条、股权 41 条），覆盖 906 家企业。',
  ],
};

function ChangelogModal({ onClose }) {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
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
          <section>
            <h4>功能变更（与上一版本 v1.0 对比）</h4>
            <ul>
              {CHANGELOG.features.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
          <section>
            <h4>数据变更</h4>
            <ul>
              {CHANGELOG.data.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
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
