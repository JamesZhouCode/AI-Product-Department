import { useEffect, useRef, useState } from 'react';
import { selectedTagIdsInGroup } from './mapTags';
import './MapTagFilterBar.css';

// 尚未上线的筛选入口：只占位、置灰、不可点，尾巴上标「开发中」。
// 放在「营销进度」右侧，保证各产业的地图页顶部筛选顺序稳定，入口不会凭空出现/消失。
const COMING_SOON_TAGS = ['产业集群', '海外拓展'];

/**
 * 单个下拉筛选：按钮 + 复选面板。
 * 组内多选取并集（勾「龙头」「腰部」= 龙头或腰部），与其他分组取交集。
 * keepWhenEmpty：整组无数据时仍保留按钮（选项置灰 + 提示），用于「企业资质」这类
 * 依赖上传表的字段 —— 入口不能因为后端数据没取到就凭空消失。
 */
function FilterSelect({
  label,
  options,
  selected,
  onToggle,
  onClear,
  keepWhenEmpty = false,
  emptyHint = '',
}) {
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

  // 整组没有任何可筛数据（如没上传对应表）时整组不展示，避免点开全是灰选项；
  // keepWhenEmpty 的组例外，保留入口并提示原因。
  const empty = !options.some((option) => !option.disabled);
  if (empty && !keepWhenEmpty) return null;
  const count = selected.length;
  // 只有一个选项的组（如「营销进度」只剩单项时）不再在面板里重复一遍组名，否则标题与
  // 唯一选项同名、看着像两行重复内容；选中后仍保留「清除」入口。
  const singleOption = options.length === 1;

  return (
    <div
      className={`map-filter-select ${open ? 'is-open' : ''} ${empty ? 'is-empty' : ''}`}
      ref={rootRef}
    >
      <button
        type="button"
        className={`map-filter-select-button ${count ? 'is-active' : ''} ${empty ? 'is-empty' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={
          empty
            ? `${label}：${emptyHint || '当前数据中没有可筛选的企业'}`
            : `${label}筛选${count ? `（已选 ${count} 项）` : ''}`
        }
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
          {(!singleOption || count > 0) && (
            <div className="map-filter-select-head">
              <span>{singleOption ? '' : label}</span>
              {count > 0 && (
                <button type="button" className="map-filter-select-clear" onClick={onClear}>
                  清除
                </button>
              )}
            </div>
          )}
          {empty && emptyHint && <p className="map-filter-select-note">{emptyHint}</p>}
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
      aria-label="企业筛选：企业资质、分层分类、重大项目、营销契机、营销进度、产业集群、海外拓展"
    >
      {groups.map((group) => (
        <FilterSelect
          key={group.id}
          label={group.label}
          options={group.options}
          selected={selectedInGroup(group.options)}
          onToggle={onTagChange}
          onClear={() => clearTagGroup(group.options)}
          keepWhenEmpty={group.keepWhenEmpty}
          emptyHint={group.emptyHint}
        />
      ))}
      {marketingGroup && (
        <FilterSelect
          label={marketingGroup.label}
          options={marketingGroup.options}
          selected={marketingFilter}
          onToggle={onMarketingChange}
          onClear={clearMarketing}
          keepWhenEmpty={marketingGroup.keepWhenEmpty}
          emptyHint={marketingGroup.emptyHint}
        />
      )}
      {COMING_SOON_TAGS.map((label) => (
        <span
          key={label}
          className="map-filter-select-coming"
          title={`${label}：开发中，敬请期待`}
          aria-label={`${label}（开发中）`}
          aria-disabled="true"
        >
          <span>{label}</span>
          <em className="map-filter-select-coming-badge">开发中</em>
        </span>
      ))}
    </div>
  );
}
