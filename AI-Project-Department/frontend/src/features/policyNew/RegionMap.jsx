// 政策分析（新）· 区域产业体系地图。
// 复用 analysis 的离线省级边界 hook，不请求第三方地图服务；抄展示不抄计算：
// 着色直接用预生成的 band.fill，带动强度不在页面实时计算。
import { useMemo } from 'react';
import { useProvinceShapes } from '../analysis/useProvinceShapes';
import { REGION_BANDS } from './policyNewData';

const FALLBACK_FILL = '#eef3f7';
const LAND_STROKE = '#b9c8d6';
const ACTIVE_STROKE = '#0d4fa6';

function shortName(label = '') {
  return label
    .replace(/(省|市|特别行政区|自治区)$/, '')
    .replace(/(壮族|回族|维吾尔)$/, '');
}

export default function RegionMap({ rows, activeName, onPick }) {
  const geo = useProvinceShapes();
  const byName = useMemo(() => new Map((rows || []).map((row) => [row.name, row])), [rows]);

  if (geo.status === 'error') {
    return <div className="pn-map-fallback">离线边界数据读取失败，地图暂不可用；下方区域榜单不受影响。</div>;
  }
  if (geo.status !== 'ready' || !geo.shapes?.shapes?.length) {
    return <div className="pn-map-fallback">正在加载离线省级边界数据…</div>;
  }

  const { shapes, width, height } = geo.shapes;
  return (
    <svg className="pn-map-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="区域产业体系地图，颜色越深表示产业基础越强">
      {shapes.map((shape) => {
        if (shape.isSouthSea) {
          return (
            <path key={shape.code} className="pn-map-southsea" d={shape.path} fill="none" stroke={LAND_STROKE} strokeWidth="0.8" vectorEffect="non-scaling-stroke">
              <title>南海诸岛（含九段线）</title>
            </path>
          );
        }
        const row = byName.get(shortName(shape.label));
        const isActive = Boolean(row) && row.name === activeName;
        const fill = row ? row.bandFill : FALLBACK_FILL;
        const tooltip = row
          ? `${row.full}\n产业成熟度 ${row.maturity}\n政策存量 ${row.policyCount} 项\n重点方向：${row.direction}`
          : `${shape.label}（暂未收录产业体系数据）`;
        return (
          <path
            key={shape.code || shape.label}
            className={`pn-map-region ${row ? 'has-data' : ''} ${isActive ? 'is-active' : ''}`}
            d={shape.path}
            fill={fill}
            stroke={isActive ? ACTIVE_STROKE : '#ffffff'}
            strokeWidth={isActive ? 1.6 : 0.6}
            vectorEffect="non-scaling-stroke"
            role={row ? 'button' : undefined}
            tabIndex={row ? 0 : undefined}
            onClick={() => row && onPick?.(row.name)}
            onKeyDown={(event) => { if (row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onPick?.(row.name); } }}
          >
            <title>{tooltip}</title>
          </path>
        );
      })}
    </svg>
  );
}

// 把预生成的 band key 映射为颜色，供页面把 REGION_ROWS 转成地图需要的 bandFill。
export function withBandFill(rows) {
  const map = new Map(REGION_BANDS.map((b) => [b.key, b.fill]));
  return rows.map((row) => ({ ...row, bandFill: map.get(row.band) || FALLBACK_FILL }));
}
