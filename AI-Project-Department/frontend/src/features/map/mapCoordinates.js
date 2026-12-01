// 地图坐标工具（无内部依赖，便于单测）：同坐标企业错开偏移。
export const pointKey = (point) =>
  point ? `${Number(point.lng).toFixed(6)},${Number(point.lat).toFixed(6)}` : '';

// 同坐标企业错开偏移：完全重合的企业按「向日葵排布」（黄金角螺旋）在原坐标附近
// 小半径散开，保证每个点位可见、可点击。偏移是确定性的（同一企业每次渲染位置
// 一致，不会抖动），且半径很小（约 280m–480m），不会偏离真实地址。
const STAGGER_BASE_RADIUS = 0.0028; // 经度方向（度），约 280m（上海纬度）
const STAGGER_MAX_RADIUS = 0.005; // 约 480m，避免同坐标企业过多时偏得太远
const GOLDEN_ANGLE = 2.399963229728653;

export function staggeredCoordinates([lng, lat], index, rotationSeed = 0) {
  const radius = Math.min(STAGGER_BASE_RADIUS * Math.sqrt(index), STAGGER_MAX_RADIUS);
  const angle = rotationSeed + index * GOLDEN_ANGLE;
  const latRad = (lat * Math.PI) / 180;
  const dx = radius * Math.cos(angle);
  // 纬度方向按 cos(lat) 收缩：1° 纬度的实际距离 ≈ 1° 经度的 1/cos(lat) 倍，
  // 收缩后散布在真实地面与墨卡托屏幕上都是圆形，且总偏移 ≤ radius（度经度）。
  const dy = radius * Math.sin(angle) * Math.max(0.4, Math.cos(latRad));
  return [Number((lng + dx).toFixed(6)), Number((lat + dy).toFixed(6))];
}
