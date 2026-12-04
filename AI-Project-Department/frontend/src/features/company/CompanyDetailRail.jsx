import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import CompanyDetail from './CompanyDetail';
import './CompanyDetailRail.css';

// 放大 / 还原图标：放大镜加号；已放大时换成减号，点击回到右侧栏。
function ZoomIcon({ expanded }) {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
      <circle cx="6.6" cy="6.6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <line
        x1="9.8"
        y1="9.8"
        x2="13.6"
        y2="13.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <line
        x1="4.6"
        y1="6.6"
        x2="8.6"
        y2="6.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {!expanded && (
        <line
          x1="6.6"
          y1="4.6"
          x2="6.6"
          y2="8.6"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

export default function CompanyDetailRail({
  entity,
  detailProps = {},
  loading = false,
  onClearSelection,
  className = '',
}) {
  // 放大态：信息卡脱离右侧栏，以浮层形式居中显示在大屏中间，便于逐条查看。
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [entity?.name]);

  useEffect(() => {
    if (!expanded) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      // 放大态优先吃掉 Esc：只收起浮层，不触发工作台的「清除选中企业」。
      event.stopPropagation();
      event.preventDefault();
      setExpanded(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // 用捕获阶段先于工作台（window 冒泡）的 Esc 处理注册，否则会先清掉选中企业。
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  if (!entity) return null;

  const railClassName = ['company-detail-rail', className, expanded ? 'is-expanded' : '']
    .filter(Boolean)
    .join(' ');

  const rail = (
    <aside
      className={railClassName}
      role="dialog"
      aria-modal={expanded || undefined}
      aria-label={`${entity.name}详情`}
    >
      <div className="detail-header">
        <span className="eyebrow">ENTITY / 企业</span>
        <div className="detail-header-actions">
          <button
            type="button"
            className="expand-detail"
            aria-pressed={expanded}
            aria-label={expanded ? '还原企业信息卡' : '放大企业信息卡'}
            title={expanded ? '还原到右侧栏' : '放大查看（居中显示）'}
            onClick={() => setExpanded((value) => !value)}
          >
            <ZoomIcon expanded={expanded} />
          </button>
          <button
            type="button"
            className="close-detail"
            aria-label="清除企业选择"
            title="清除企业选择"
            onClick={onClearSelection}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </div>
      {loading ? (
        <div className="loading-state">正在加载调研数据…</div>
      ) : (
        <div className="company-detail-rail-scroll">
          <CompanyDetail {...detailProps} entity={entity} />
        </div>
      )}
    </aside>
  );

  if (!expanded) return rail;

  return createPortal(
    <div
      className="detail-expand-layer"
      onClick={(event) => {
        // 点空白处只收起放大态，不清除选中企业。
        if (event.target === event.currentTarget) setExpanded(false);
      }}
    >
      {rail}
    </div>,
    document.body,
  );
}
