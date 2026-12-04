import { useEffect, useRef, useState } from 'react';
import './SideRail.css';

/**
 * 平台级左侧导航：「全景链图」+「工具箱」。
 * 全景链图 = 现有全部功能（产业建链 / 智能决策 / 生态经营）。
 * 工具箱 = 小工具聚合入口，点击弹出工具面板；面板内工具当前全部开发中（置灰）。
 */
const RAIL_ITEMS = [
  {
    key: 'atlas',
    label: '全景链图',
    hint: '产业链全景图谱与工作台',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 4.4 6.2 8v8l5.8 3.6L17.8 16V8L12 4.4Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="4.4" r="2" fill="currentColor" />
        <circle cx="6.2" cy="8" r="1.8" fill="currentColor" />
        <circle cx="17.8" cy="8" r="1.8" fill="currentColor" />
        <circle cx="6.2" cy="16" r="1.8" fill="currentColor" />
        <circle cx="17.8" cy="16" r="1.8" fill="currentColor" />
        <circle cx="12" cy="19.6" r="2" fill="currentColor" />
      </svg>
    ),
  },
];

// 工具箱内的小工具：当前全部开发中，置灰展示；后续按 key 接入对应页面。
const TOOLS = [
  {
    key: 'assistant',
    label: '链知智答',
    hint: '产业链智能问答',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4.6 5.6h14.8v9.2H10l-3.9 3.4v-3.4H4.6V5.6Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="9" cy="10.2" r="1.1" fill="currentColor" />
        <circle cx="12.2" cy="10.2" r="1.1" fill="currentColor" />
        <circle cx="15.4" cy="10.2" r="1.1" fill="currentColor" />
      </svg>
    ),
  },
  {
    key: 'visit-report',
    label: '访前报告',
    hint: '客户拜访前的情报速览',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M6 3.6h9.2L19 7.4v13H6V3.6Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M9 10.4h7M9 13.6h7M9 16.8h4.4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    key: 'tech-profile',
    label: '科技企业重点画像',
    hint: '科技型企业多维画像',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="8.6" r="3.4" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M5.4 19.6c.9-3.2 3.4-5 6.6-5s5.7 1.8 6.6 5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    key: 'product-recommend',
    label: '产品推荐',
    hint: '按企业与场景匹配产品',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 3.8 14.6 9l5.8.8-4.2 4 1 5.7-5.2-2.8-5.2 2.8 1-5.7-4.2-4L9.4 9 12 3.8Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
];

export default function SideRail({ value = 'atlas', onChange, blocked = false }) {
  // 工具箱弹出面板：点击工具箱图标开合；点击面板外区域自动收起。
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const toolboxRef = useRef(null);

  useEffect(() => {
    if (!toolboxOpen) return undefined;
    const onPointerDown = (event) => {
      if (toolboxRef.current && !toolboxRef.current.contains(event.target)) {
        setToolboxOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setToolboxOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [toolboxOpen]);

  return (
    // blocked：切产业数据加载期间整条导航置为 inert，键盘与点击都不响应。
    <aside
      className={`side-rail ${blocked ? 'is-blocked' : ''}`}
      aria-label="平台导航"
      inert={blocked || undefined}
    >
      <nav className="rail-items" role="tablist" aria-orientation="vertical">
        {RAIL_ITEMS.map((item) => {
          const active = value === item.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={`rail-item ${active ? 'is-active' : ''}`}
              title={item.hint}
              onClick={() => onChange?.(item.key)}
            >
              <span className="rail-icon">{item.icon}</span>
              <span className="rail-label">{item.label}</span>
            </button>
          );
        })}
        <div className="rail-toolbox" ref={toolboxRef}>
          <button
            type="button"
            className={`rail-item ${toolboxOpen ? 'is-open' : ''}`}
            aria-expanded={toolboxOpen}
            aria-haspopup="true"
            title="工具箱：链知智答、访前报告等小工具"
            onClick={() => setToolboxOpen((open) => !open)}
          >
            <span className="rail-icon">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M9.6 4.4h4.8l.7 3a5.9 5.9 0 0 1 1.7 1l2.9-.8 2.4 4.1-2.2 2c.1.4.1.9.1 1.3s0 .9-.1 1.3l2.2 2-2.4 4.1-2.9-.8a5.9 5.9 0 0 1-1.7 1l-.7 3H9.6l-.7-3a5.9 5.9 0 0 1-1.7-1l-2.9.8-2.4-4.1 2.2-2c-.1-.4-.1-.9-.1-1.3s0-.9.1-1.3l-2.2-2 2.4-4.1 2.9.8a5.9 5.9 0 0 1 1.7-1l.7-3Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="14" r="2.6" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </span>
            <span className="rail-label">工具箱</span>
          </button>
          {toolboxOpen && (
            <div className="toolbox-panel" role="menu" aria-label="工具箱">
              <p className="toolbox-title">工具箱</p>
              {TOOLS.map((tool) => (
                <button
                  key={tool.key}
                  type="button"
                  role="menuitem"
                  className="toolbox-item is-disabled"
                  aria-disabled="true"
                  title={`${tool.label}（开发中）`}
                  onClick={undefined}
                >
                  <span className="toolbox-icon">{tool.icon}</span>
                  <span className="toolbox-copy">
                    <span className="toolbox-label">{tool.label}</span>
                    <span className="toolbox-hint">{tool.hint}</span>
                  </span>
                  <i className="toolbox-tag">开发中</i>
                </button>
              ))}
            </div>
          )}
        </div>
      </nav>
    </aside>
  );
}
