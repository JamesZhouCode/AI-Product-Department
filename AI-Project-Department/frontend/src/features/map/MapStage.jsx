import { chainPaletteFor } from '../../chainPalette';
import { MARKETING_STATUSES, MARKETING_STATUS_ORDER } from '../marketing/marketingModel';
import '../marketing/marketing.css';
import { relationDirection, relationPeer } from './mapFeatures';
import { RELATION_LINE_COLOR } from '../../shared/relationTypes.js';
import MapTagFilterBar from './MapTagFilterBar';
import './MapStage.css';

// 营销旗图例文案覆盖：第一档与「营销进度」下拉统一叫「营销中」（状态名仍是「已营销」）。
const MARKETING_LEGEND_LABELS = { marketing: '营销中' };
// 图例不列的档位：「未营销」是底态不插旗；「中收」照常插旗、照常进详情卡，只是不进图例。
const MARKETING_LEGEND_HIDDEN = new Set(['none', 'fee']);

// 图例行尾的显示开关：勾掉即隐藏该行对应的地图标记，图例本身淡出到 40% 提示已关闭。
function LegendToggle({ label, checked, onChange }) {
  return (
    <label
      className="legend-toggle"
      title={`${checked ? '隐藏' : '显示'}${label.replace('显示', '')}`}
    >
      <input type="checkbox" checked={checked} aria-label={label} onChange={onChange} />
    </label>
  );
}

// 营销契机标记（图例）：红色风筝形底 + 白色六边形靶点，与设计图标、地图标记同一比例
// （宽 : 高 ≈ 0.79，瘦长形，不是方块）。
// 形状在 10px 高度下仍能看出「尖底 + 六边形」，比纯文字符号更容易和营销旗区分。
function OpportunityMarkIcon() {
  return (
    <svg
      className="legend-opportunity-mark"
      viewBox="0 0 24 28"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M12 1 L21.95 9.2 A1.2 1.2 0 0 1 22.25 10.4 L12.55 26.7 A0.9 0.9 0 0 1 11.45 26.7 L1.75 10.4 A1.2 1.2 0 0 1 2.05 9.2 Z"
        fill="#d81f26"
      />
      <g
        fill="none"
        stroke="#ffffff"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M12 8.2 L16.35 10.6 L16.35 14.6 L12 17 L7.65 14.6 L7.65 10.6 Z" />
        <path d="M7.65 12.6 H3.1 M16.35 12.6 H20.9" strokeWidth="1.3" />
        <path d="M12 17 V24.2" strokeWidth="1.1" />
      </g>
    </svg>
  );
}

export default function MapStage({
  mapContainerRef,
  activeIndustry,
  activeTag,
  dataError,
  dataWarning,
  onTagChange,
  tagFilterGroups = [],
  marketingEnabled,
  marketingDataEnabled = false,
  marketingGroup = null,
  marketingFilter = [],
  onMarketingChange,
  isMapFullscreen,
  onToggleFullscreen,
  selectedEntity,
  activeRelation,
  onSelectRelation,
  onClearRelation,
  activeOverlap,
  onSelectOverlapCompany,
  onClearOverlap,
  // 图例开关：progress = 营销进度旗，opportunity = 营销契机标记；默认都勾选。
  legendVisibility = { progress: true, opportunity: true },
  onLegendToggle,
  // 链外供销商统计：{ total, shown }，对端太多时图例里提示只画了前 N 家。
  offChainSummary = null,
}) {
  const activeRelationDirection = activeRelation ? relationDirection(activeRelation) : null;
  const activeRelationPeer =
    activeRelation && selectedEntity ? relationPeer(activeRelation, selectedEntity.name) : '';
  // 图例跟随当前一级链，只展示这条链的二级链配色；营销插旗模式下改为营销旗图例。
  const chainPalette = chainPaletteFor(activeIndustry);

  return (
    <section
      className={`map-stage ${selectedEntity ? 'has-selected-entity' : ''} ${
        marketingEnabled ? 'has-marketing' : ''
      }`}
    >
      <div ref={mapContainerRef} className="map-canvas" />
      <MapTagFilterBar
        groups={tagFilterGroups}
        activeTag={activeTag}
        onTagChange={onTagChange}
        marketingGroup={marketingEnabled ? marketingGroup : null}
        marketingFilter={marketingFilter}
        onMarketingChange={onMarketingChange}
      />
      {dataWarning && (
        <div className="map-data-notice warning" role="status">
          {dataWarning}
        </div>
      )}
      {dataError && (
        <div className="map-data-notice error" role="alert">
          <b>数据加载失败</b>
          <span>{dataError}</span>
        </div>
      )}
      <div className="map-stage-actions">
        <button
          type="button"
          className="map-expand-button"
          aria-pressed={isMapFullscreen}
          aria-label={isMapFullscreen ? '退出铺满地图' : '铺满地图'}
          title={isMapFullscreen ? '退出铺满地图（Esc）' : '铺满地图'}
          onClick={onToggleFullscreen}
        >
          <span aria-hidden="true">⛶</span>
        </button>
      </div>
      {activeRelation && activeRelationDirection && (
        <div className="map-relation-callout" role="status">
          <div className={`relation-kind ${activeRelation.relationType}`}>
            {activeRelation.relationType}
          </div>
          <div className="relation-callout-body">
            <b>
              {activeRelationDirection.from} → {activeRelationDirection.to}
            </b>
            <small>
              {activeRelationDirection.label} · 第 {activeRelation.depth} 层 ·{' '}
              {activeRelation.source || '来源待补'}
            </small>
          </div>
          {activeRelation.offChain ? (
            // 链外对端没有信息卡：不提供「查看企业」，只标注它不在链上。
            <span className="relation-callout-note">链外企业 · 无坐标</span>
          ) : (
            activeRelationPeer && (
              <button
                className="relation-callout-action"
                onClick={() => onSelectRelation(activeRelationPeer)}
              >
                查看 {activeRelationPeer}
              </button>
            )
          )}
          <button
            className="relation-callout-close"
            aria-label="关闭关系说明"
            onClick={onClearRelation}
          >
            ×
          </button>
        </div>
      )}
      {activeOverlap && (
        <div
          className="map-overlap-callout"
          role="dialog"
          aria-label={`同坐标 ${activeOverlap.count} 家企业`}
        >
          <div className="overlap-callout-head">
            <div>
              <b>同坐标企业 · {activeOverlap.count} 家</b>
              <small>
                这些企业当前落在同一个地图坐标，可能是共享同一主点位或数据源合并的同坐标记录；已核验的独立地址不会合并。
              </small>
            </div>
            <button
              className="relation-callout-close"
              aria-label="关闭同坐标企业列表"
              onClick={onClearOverlap}
            >
              ×
            </button>
          </div>
          <div className="overlap-company-list">
            {activeOverlap.names.map((name) => (
              <button key={name} onClick={() => onSelectOverlapCompany(name)}>
                {name}
                <span>查看企业</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="map-bottom-left">
        <div className="map-legend">
          {marketingEnabled ? (
            marketingDataEnabled ? (
              <div
                className={`legend-row legend-row-colors ${
                  legendVisibility.progress ? '' : 'is-off'
                }`}
              >
                {MARKETING_STATUS_ORDER.filter((key) => !MARKETING_LEGEND_HIDDEN.has(key)).map(
                  (key) => (
                    <span key={key}>
                      <i
                        className="legend-flag"
                        style={{ '--flag-color': MARKETING_STATUSES[key].color }}
                        aria-hidden="true"
                      />
                      {/* 图例文案与「营销进度」下拉一致：第一档叫「营销中」，其余沿用状态名。 */}
                      {MARKETING_LEGEND_LABELS[key] || MARKETING_STATUSES[key].label}
                    </span>
                  ),
                )}
                <LegendToggle
                  label="显示营销进度"
                  checked={legendVisibility.progress}
                  onChange={() => onLegendToggle?.('progress')}
                />
              </div>
            ) : (
              // 还没上传营销表的产业（如集成电路）：地图已是新样式（蓝点不聚合），
              // 但没有任何营销状态，图例降级为企业点位 + 一句上传提示，不摆一排空旗子。
              <div className="legend-row legend-row-colors">
                <span>
                  <i className="legend-dot chain" style={{ '--legend-color': '#1769e0' }} />
                  企业点位
                </span>
                <span className="legend-hint">上传「企业营销信息表」后按营销状态插旗</span>
              </div>
            )
          ) : (
            <div className="legend-row legend-row-colors">
              {chainPalette.map((group) => (
                <span key={group.id}>
                  <i className="legend-dot chain" style={{ '--legend-color': group.color }} />
                  {group.legendLabel}
                </span>
              ))}
            </div>
          )}
          <div
            className={`legend-row legend-row-opportunity ${
              legendVisibility.opportunity ? '' : 'is-off'
            }`}
          >
            <span title="IPO / 并购重组 / 再融资 / 重大项目：点位上方的营销契机标记">
              {/* 与地图标记同义：红色风筝形 + 白色靶点 */}
              <OpportunityMarkIcon />
              营销契机
            </span>
            <LegendToggle
              label="显示营销契机"
              checked={legendVisibility.opportunity}
              onChange={() => onLegendToggle?.('opportunity')}
            />
          </div>
          {/* 关系线图例：只列供销两类（股东不上图，股东信息在企业详情卡里看），
              线色与地图线同源（shared/relationTypes.RELATION_LINE_COLOR）。 */}
          <div className="legend-row legend-row-relations">
            <span>
              <i
                className="legend-line"
                style={{ borderTopColor: RELATION_LINE_COLOR['供应商'] }}
              />
              供应：供应商 → 企业
            </span>
            <span>
              <i className="legend-line" style={{ borderTopColor: RELATION_LINE_COLOR['客户'] }} />
              经销：企业 → 经销商
            </span>
          </div>
          {/* 点位图例：链上企业实心蓝点，非链上企业空心蓝圈（选中企业时环绕显示）。
              右侧勾选框只控制地图上的非链上点位与连线，信息卡里的链外企业照常列出；
              关闭时只把「非链上企业」这一项淡出，链上企业点位仍然在图上。 */}
          <div className="legend-row legend-row-offchain">
            <span title="链上企业：有坐标，可点开企业信息卡">
              <i className="legend-dot chain" style={{ '--legend-color': '#1769e0' }} />
              链上企业
            </span>
            <span
              className={`legend-item-offchain ${
                legendVisibility.offChain === false ? 'is-off' : ''
              }`}
              title="非链上企业：没有坐标，选中企业后环绕显示，悬停可看名称"
            >
              <i className="legend-dot hollow" style={{ '--legend-color': '#1769e0' }} />
              非链上企业
              {offChainSummary?.total > offChainSummary?.shown && (
                <em className="legend-count">
                  共 {offChainSummary.total} 家 · 显示前 {offChainSummary.shown} 家
                </em>
              )}
            </span>
            <LegendToggle
              label="显示非链上企业"
              checked={legendVisibility.offChain !== false}
              onChange={() => onLegendToggle?.('offChain')}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
