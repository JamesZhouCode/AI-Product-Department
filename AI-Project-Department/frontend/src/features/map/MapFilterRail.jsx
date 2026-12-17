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
  marketingDataEnabled = true,
  stats,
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
  // 统计概览的四段：企业总数 + 分层分布、重大营销线索（标题右侧为六类来源家数之和）、
  // 资本市场三类（IPO / 并购重组 / 再融资，分开统计）、营销阶段。
  // 数字统一千分位；加载中先显示「—」，避免中途的 0 被当成本产业没有企业。
  const statValue = (value) =>
    loading ? loadingPlaceholder : Number(value || 0).toLocaleString('zh-CN');
  const tierStats = [
    ['head', '头部'],
    ['waist', '腰部'],
    ['tail', '尾部'],
  ];
  // 重大营销线索的下方分项：重大项目、招投标、发行债券三个来源，与资本市场三项一起
  // 直接相加构成标题右侧的线索总数（不去重，六个分项之和即等于总数）。
  const leadStats = [
    ['project', '重大项目', '参与国家级 / 省级 / 分行上报项目的企业'],
    ['bid', '招投标', '招投标信息表中的招标方 / 中标方企业'],
    ['bond', '发行债券', '债券信息表中申报发行债券的发行人企业'],
  ];
  const stageStats = [
    ['account', '已开户', '#2f9e6e'],
    ['deposit', '有存款', '#e08a2f'],
    ['loan', '有贷款', '#d64545'],
  ];
  // 资本市场三类事件分开统计，与「营销契机」下拉里的三个选项一一对应；
  // 不再合成一个「资本市场」总数，避免和下拉里的分项对不上。
  const capitalStats = [
    ['ipo', 'IPO', '资本市场波动表里交易所受理的首发 / 上市企业'],
    ['merger', '并购重组', '资本市场波动表里的重大资产重组企业'],
    ['refinance', '再融资', '资本市场波动表里的定向增发 / 配股 / 可转债企业'],
  ];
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
      {stats && (
        <div className="filter-section map-stats-card" aria-label="统计概览">
          <div className="filter-section-title">
            <b>统计概览</b>
            <span>随筛选联动</span>
          </div>
          <div className="map-stats-total">
            <div className="stat">
              <span>企业总数</span>
              <b>{statValue(stats.total)}</b>
            </div>
            <div className="tier-row" aria-label="企业分层">
              {tierStats.map(([key, label]) => (
                <div className="tier" key={key}>
                  <span>{label}</span>
                  <b>{statValue(stats[key])}</b>
                </div>
              ))}
            </div>
          </div>
          <div className="map-stats-lead">
            <div className="lead-head">
              <span className="lead-label">重大营销线索</span>
              <b
                className="lead-total"
                title="重大项目 / 招投标 / 发行债券 / IPO / 并购重组 / 再融资 六类来源家数相加（同一企业命中多项分别计入）"
              >
                {statValue(stats.leads)}
              </b>
            </div>
            <div className="lead-sources" aria-label="线索来源">
              {leadStats.map(([key, label, hint]) => (
                <div className="source" key={key} title={hint}>
                  <span>{label}</span>
                  <b>{statValue(stats[key])}</b>
                </div>
              ))}
            </div>
          </div>
          <div className="map-stats-capital" aria-label="资本市场">
            {capitalStats.map(([key, label, hint]) => (
              <div className="source" key={key} title={hint}>
                <span>{label}</span>
                <b>{statValue(stats[key])}</b>
              </div>
            ))}
          </div>
          <div className="map-stats-stages" aria-label="营销阶段">
            {stageStats.map(([key, label, color]) => (
              <div className="stat stage" key={key}>
                <span>
                  <i style={{ background: color }} aria-hidden="true" />
                  {label}
                </span>
                <b>{statValue(stats[key])}</b>
              </div>
            ))}
          </div>
          {!marketingDataEnabled && (
            <p className="marketing-stats-note">
              当前产业还没上传「企业营销信息表」，营销阶段先按 0 统计。
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
