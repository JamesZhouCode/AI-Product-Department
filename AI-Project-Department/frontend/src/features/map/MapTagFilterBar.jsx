import { useEffect, useRef, useState } from 'react';
import { selectedTagIdsInGroup } from './mapTags';
import './MapTagFilterBar.css';

/**
 * 单个下拉筛选：按钮 + 复选面板。
 * 组内多选取并集（勾「龙头」「腰部」= 龙头或腰部），与其他分组取交集。
 */
function FilterSelect({ label, options, selected, onToggle, onClear }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // 整组没有任何可筛数据（如没上传对应表）时整组不展示，避免点开全是灰选项。
  if (!options.some((option) => !option.disabled)) return null;
  const count = selected.length;

  return (
    <div className={`map-filter-select ${open ? 'is-open' : ''}`} ref={rootRef}>
      <button
        type="button"
        className={`map-filter-select-button ${count ? 'is-active' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${label}筛选${count ? `（已选 ${count} 项）` : ''}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{label}</span>
        {count > 0 && <b className="map-filter-select-badge">{count}</b>}
        <i className="map-filter-select-caret" aria-hidden="true" />
      </button>
      {open && (
        <div
          className="map-filter-select-panel"
          role="listbox"
          aria-multiselectable="true"
          aria-label={label}
        >
          <div className="map-filter-select-head">
            <span>{label}</span>
            {count > 0 && (
              <button type="button" className="map-filter-select-clear" onClick={onClear}>
                清除
              </button>
            )}
          </div>
          {options.map((option) => (
            <label
              key={option.id}
              className={`map-filter-option ${option.disabled ? 'is-disabled' : ''}`}
              title={
                option.disabled ? '当前数据中没有符合该条件的企业' : option.hint || option.label
              }
            >
              <input
                type="checkbox"
                checked={selected.includes(option.id)}
                disabled={option.disabled}
                onChange={() => onToggle(option.id)}
              />
              {option.color && (
                <i
                  className="map-filter-option-dot"
                  style={{ '--option-color': option.color }}
                  aria-hidden="true"
                />
              )}
              <span className="map-filter-option-label">{option.label}</span>
              <span className="map-filter-option-count">{option.count}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export default function MapTagFilterBar({
  groups = [],
  activeTag = [],
  onTagChange,
  marketingGroup = null,
  marketingFilter = [],
  onMarketingChange,
}) {
  // activeTag 是所有分组共用的一份 id 列表，每个下拉只能统计「属于本组」的选项，
  // 否则任一勾选都会让其它下拉的徽标一起加 1。
  const selectedInGroup = (options) => selectedTagIdsInGroup(activeTag, options);
  const clearTagGroup = (options) => {
    options.forEach((option) => {
      if (activeTag.includes(option.id)) onTagChange(option.id);
    });
  };
  const clearMarketing = () => {
    marketingFilter.forEach((key) => onMarketingChange(key));
  };

  return (
    <div
      className="map-tag-filter-bar"
      role="toolbar"
      aria-label="企业筛选：公司资质、分层分类、营销契机、营销进度"
    >
      {groups.map((group) => (
        <FilterSelect
          key={group.id}
          label={group.label}
          options={group.options}
          selected={selectedInGroup(group.options)}
          onToggle={onTagChange}
          onClear={() => clearTagGroup(group.options)}
        />
      ))}
      {marketingGroup && (
        <FilterSelect
          label={marketingGroup.label}
          options={marketingGroup.options}
          selected={marketingFilter}
          onToggle={onMarketingChange}
          onClear={clearMarketing}
        />
      )}
    </div>
  );
}
