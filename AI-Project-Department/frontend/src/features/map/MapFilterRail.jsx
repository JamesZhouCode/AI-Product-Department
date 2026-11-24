import './MapFilterRail.css';
import { isListedCompany } from './mapTags';

function FilterSelect({ label, value, onChange, options, disabled = false, includeAll = true }) {
  return (
    <label className="filter-field">
      <span>{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      >
        {includeAll && <option value="">全部</option>}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function MapFilterRail({
  data,
  filters,
  marketingEnabled,
  marketingStatusColors,
  onMarketingChange,
  onMarketingReset,
  onSearchChange,
  activeFilterCount,
  onClearFilters,
  onModeChange,
  provinceOptions,
  cityOptions,
  districtOptions,
  isDirectMunicipality,
  onProvinceChange,
  onCityChange,
  onDistrictChange,
  onFocusDistrict,
  onBankImport,
}) {
  const listedCompanyCount = data.companies.filter(isListedCompany).length;
  // 快捷筛选：全部企业 / 已营销 / 未营销 / 商机跟进 / 已合作。
  const quickMarketingFilters = marketingEnabled
    ? [
        { key: 'all', label: '全部企业', statuses: [] },
        { key: 'marketed', label: '已营销', statuses: ['touched', 'engaged', 'opportunity', 'partner'] },
        { key: 'unmarketed', label: '未营销', statuses: ['none'] },
        { key: 'opportunity', label: '商机跟进', statuses: ['opportunity'] },
        { key: 'partner', label: '已合作', statuses: ['partner'] },
      ]
    : [];

  return (
    <aside className="left-rail">
      <label className="search-box">
        <span>⌕</span>
        <input
          value={filters.search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="搜索企业、环节、技术"
        />
        <kbd>⌘ K</kbd>
      </label>
      <div className="filter-section filter-core">
        <div className="filter-section-title">
          <b>筛选条件</b>
          {activeFilterCount ? (
            <button className="filter-reset" onClick={onClearFilters}>
              清除筛选
            </button>
          ) : (
            <span>默认范围</span>
          )}
        </div>
        <div className="segmented">
          <button
            className={filters.mode === 'listed' ? 'active' : ''}
            onClick={() => onModeChange('listed')}
          >
            上市企业（{listedCompanyCount}）
          </button>
          <button
            className={filters.mode === 'all' ? 'active' : ''}
            onClick={() => onModeChange('all')}
          >
            全部企业（
            {data.counts.totalCompanies || data.companies.length}）
          </button>
        </div>
        <FilterSelect
          label="省"
          value={filters.province}
          onChange={onProvinceChange}
          options={provinceOptions}
        />
        {!isDirectMunicipality && (
          <FilterSelect
            label="市"
            value={filters.city}
            onChange={onCityChange}
            options={cityOptions}
            disabled={!filters.province}
          />
        )}
        <FilterSelect
          label="区"
          value={filters.district}
          onChange={(district) => {
            onDistrictChange(district);
            onFocusDistrict(district);
          }}
          options={districtOptions}
          disabled={!filters.province || (!isDirectMunicipality && !filters.city)}
        />
      </div>
      {marketingEnabled && marketingStatusColors && (
        <div className="filter-section filter-marketing">
          <div className="filter-section-title">
            <b>营销状态</b>
            {filters.marketing.length ? (
              <button className="filter-reset" onClick={onMarketingReset}>
                全部状态
              </button>
            ) : (
              <span>全部状态</span>
            )}
          </div>
          <div className="marketing-quick-row" role="group" aria-label="营销状态快捷筛选">
            {quickMarketingFilters.map((quick) => {
              const active =
                quick.statuses.length === filters.marketing.length &&
                quick.statuses.every((status) => filters.marketing.includes(status));
              return (
                <button
                  key={quick.key}
                  className={active ? 'active' : ''}
                  onClick={() => {
                    // 快捷筛选：先清空再按需逐个加入（复用多选切换逻辑）。
                    onMarketingReset();
                    quick.statuses.forEach((status) => onMarketingChange(status));
                  }}
                >
                  {quick.label}
                </button>
              );
            })}
          </div>
          <div className="marketing-status-row" role="group" aria-label="营销状态多选">
            {marketingStatusColors.map((status) => {
              const active = filters.marketing.includes(status.key);
              return (
                <button
                  key={status.key}
                  className={`marketing-chip ${active ? 'active' : ''}`}
                  style={{ '--chip-color': status.color }}
                  aria-pressed={active}
                  onClick={() => onMarketingChange(status.key)}
                >
                  <i aria-hidden="true" />
                  {status.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="import-card">
        <div>
          <b>导入银行内部数据</b>
          <p>Excel · 客户 / 授信标识</p>
        </div>
        <label className="import-button">
          导入
          <input type="file" accept=".xlsx,.xls,.csv" onChange={onBankImport} />
        </label>
      </div>
    </aside>
  );
}
