// 地图坐标工具（无内部依赖，便于单测）：同坐标企业错开偏移、链外企业环状排布。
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

// 链外供销商没有经纬度：以选中企业为圆心，按「固定像素半径」均匀铺在同心圆上，
// 圆周长不够放下一个点位（minGap 像素的间距）时自动换到外圈，避免点位挤成一坨。
// 返回的是屏幕像素偏移，调用方用 map.unproject 换成经纬度（随缩放重算）。
export const OFF_CHAIN_RING = Object.freeze({
  baseRadius: 88,
  step: 34,
  minGap: 24,
  startAngle: -Math.PI / 2,
});

export function offChainRingOffsets(count, options = {}) {
  const { baseRadius, step, minGap, startAngle } = { ...OFF_CHAIN_RING, ...options };
  const total = Math.max(0, Math.floor(Number(count) || 0));
  const offsets = [];
  let ring = 0;
  while (offsets.length < total) {
    const radius = baseRadius + ring * step;
    const capacity = Math.max(8, Math.floor((2 * Math.PI * radius) / minGap));
    const take = Math.min(capacity, total - offsets.length);
    // 每圈错开一点起始角，内圈与外圈的点位不会对成一条直线。
    const angleOffset = startAngle + ring * 0.28;
    for (let index = 0; index < take; index += 1) {
      const angle = angleOffset + (index / take) * Math.PI * 2;
      offsets.push({ dx: Math.cos(angle) * radius, dy: Math.sin(angle) * radius, ring, radius });
    }
    ring += 1;
  }
  return offsets;
}
