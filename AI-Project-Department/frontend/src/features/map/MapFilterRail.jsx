import { useEffect, useState } from 'react';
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
  marketingDataEnabled = true,
  marketingStats,
  onSearchChange,
  activeFilterCount,
  onClearFilters,
  onModeChange,
  provinceOptions,
  cityOptions,
  isDirectMunicipality,
  onProvinceChange,
  onCityChange,
  // 切产业时数据在重新拉取：计数先显示「—」，等落地后再换成真实数字，
  // 避免中途的 0 被误读成「这家产业没有企业」。
  loading = false,
}) {
  const loadingPlaceholder = '—';
  const listedCompanyCount = data.companies.filter(isListedCompany).length;
  const coveragePercent = marketingStats ? Math.round(marketingStats.coverage * 100) : 0;
  // 覆盖率不足 1% 但有已营销企业时显示「<1%」，避免四舍五入成 0% 被误读为没有数据。
  const coverageLabel =
    marketingStats && marketingStats.marketed > 0 && coveragePercent === 0
      ? '<1'
      : `${coveragePercent}`;
  // 搜索框本地草稿态：onSearchChange 带 250ms 防抖（filters.search 延迟更新），
  // 直接用 filters.search 作受控值会导致打字丢字，这里立即回显、外部清空时同步。
  const [searchDraft, setSearchDraft] = useState(filters.search);
  useEffect(() => {
    setSearchDraft(filters.search);
  }, [filters.search]);

  return (
    <aside className="left-rail">
      <label className="search-box">
        <span>⌕</span>
        <input
          value={searchDraft}
          onChange={(event) => {
            setSearchDraft(event.target.value);
            onSearchChange(event.target.value);
          }}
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
            上市企业（{loading ? loadingPlaceholder : listedCompanyCount}）
          </button>
          <button
            className={filters.mode === 'all' ? 'active' : ''}
            onClick={() => onModeChange('all')}
          >
            全部企业（
            {loading ? loadingPlaceholder : data.counts.totalCompanies || data.companies.length}）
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
      </div>
      {marketingEnabled && marketingStats && (
        <div className="filter-section marketing-stats-card" aria-label="营销统计">
          <div className="filter-section-title">
            <b>营销统计</b>
            <span>随筛选联动</span>
          </div>
          <div className="marketing-stats-grid">
            <div className="stat">
              <span>企业总数</span>
              <b>{loading ? loadingPlaceholder : marketingStats.total.toLocaleString('zh-CN')}</b>
            </div>
            <div className="stat">
              <span>已营销</span>
              <b className="marketed">
                {loading ? loadingPlaceholder : marketingStats.marketed.toLocaleString('zh-CN')}
              </b>
            </div>
            <div className="stat">
              <span>未营销</span>
              <b>
                {loading ? loadingPlaceholder : marketingStats.unmarketed.toLocaleString('zh-CN')}
              </b>
            </div>
            <div className="stat">
              <span>营销覆盖率</span>
              <b className="coverage">{loading ? loadingPlaceholder : `${coverageLabel}%`}</b>
            </div>
          </div>
          {!marketingDataEnabled && (
            <p className="marketing-stats-note">
              当前产业还没上传「企业营销信息表」，企业先按未营销统计。
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
