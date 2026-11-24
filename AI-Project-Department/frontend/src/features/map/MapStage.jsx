import { chainPaletteFor } from '../../chainPalette';
import { MARKETING_STATUSES, MARKETING_STATUS_ORDER } from '../marketing/marketingModel';
import '../marketing/marketing.css';
import { relationDirection, relationPeer } from './mapFeatures';
import MapTagStrip from './MapTagStrip';
import './MapStage.css';

export default function MapStage({
  mapContainerRef,
  activeIndustry,
  activeTag,
  dataError,
  dataWarning,
  onTagChange,
  marketingEnabled,
  marketingStats,
  isMapFullscreen,
  onToggleFullscreen,
  selectedEntity,
  activeRelation,
  onSelectRelation,
  onClearRelation,
  activeOverlap,
  onSelectOverlapCompany,
  onClearOverlap,
}) {
  const activeRelationDirection = activeRelation ? relationDirection(activeRelation) : null;
  const activeRelationPeer =
    activeRelation && selectedEntity ? relationPeer(activeRelation, selectedEntity.name) : '';
  // 图例跟随当前一级链，只展示这条链的二级链配色。
  const chainPalette = chainPaletteFor(activeIndustry);
  const coveragePercent = marketingStats ? Math.round(marketingStats.coverage * 100) : 0;

  return (
    <section
      className={`map-stage ${selectedEntity ? 'has-selected-entity' : ''} ${
        marketingEnabled ? 'has-marketing' : ''
      }`}
    >
      <div ref={mapContainerRef} className="map-canvas" />
      <MapTagStrip
        activeTag={activeTag}
        onChange={onTagChange}
        hasSelectedEntity={Boolean(selectedEntity)}
      />
      {marketingEnabled && marketingStats && (
        <div
          className="map-marketing-stats"
          role="status"
          aria-label={`营销统计：图谱企业总数 ${marketingStats.total}，已营销 ${marketingStats.marketed}，未营销 ${marketingStats.unmarketed}，营销覆盖率 ${coveragePercent}%`}
        >
          <div className="stat">
            <span>图谱企业总数</span>
            <b>{marketingStats.total.toLocaleString('zh-CN')}</b>
          </div>
          <i className="divider" />
          <div className="stat">
            <span>已营销</span>
            <b>{marketingStats.marketed.toLocaleString('zh-CN')}</b>
          </div>
          <div className="stat">
            <span>未营销</span>
            <b>{marketingStats.unmarketed.toLocaleString('zh-CN')}</b>
          </div>
          <div className="stat">
            <span>营销覆盖率</span>
            <b className="coverage">{coveragePercent}%</b>
          </div>
          <i className="divider" />
          <div className="marketing-legend-inline">
            {MARKETING_STATUS_ORDER.map((key) => (
              <span key={key}>
                <i
                  className="legend-dot-marketing"
                  style={{ '--dot-color': MARKETING_STATUSES[key].color }}
                  aria-hidden="true"
                />
                {MARKETING_STATUSES[key].label}
              </span>
            ))}
          </div>
        </div>
      )}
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
          {activeRelationPeer && (
            <button
              className="relation-callout-action"
              onClick={() => onSelectRelation(activeRelationPeer)}
            >
              查看 {activeRelationPeer}
            </button>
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
          <div className="legend-row legend-row-colors">
            {chainPalette.map((group) => (
              <span key={group.id}>
                <i className="legend-dot chain" style={{ '--legend-color': group.color }} />
                {group.legendLabel}
              </span>
            ))}
          </div>
          <div className="legend-row legend-row-relations">
            <span>
              <i className="legend-line supply" />
              供应：供应商 → 企业
            </span>
            <span>
              <i className="legend-line distribution" />
              经销：企业 → 经销商
            </span>
            <span>
              <i className="legend-line equity" />
              股权：股东 → 企业
            </span>
          </div>
        </div>
        <div className="attribution">业务数据：本地调研表</div>
      </div>
    </section>
  );
}
