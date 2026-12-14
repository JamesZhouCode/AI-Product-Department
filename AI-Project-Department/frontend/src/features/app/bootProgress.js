// 首屏进度：把「进入产业链工作台要等的几个真实阶段」合成为 0-100 的目标值。
//
// 这样拆成纯函数的原因：权重和文案阈值是最容易在后续改动里走形的地方
// （比如把详情权重提到数据包之前，进度就会先涨后跌），用单测锁住。

// 阶段权重合计 100：目录 6 / 企业数据包 50 / 企业详情 16 / 行政区划 8 / 首屏绘制 20。
// 数据包占一半是因为它是首屏唯一的慢请求（整包 30 MB 级），其余都很快。
export const BOOT_STAGE_WEIGHTS = {
  catalog: 6,
  data: 50,
  details: 16,
  geo: 8,
  painted: 20,
};

/**
 * @param {{catalog?: boolean, data?: boolean, details?: boolean, geo?: boolean, painted?: boolean}} stages
 * @returns {number} 0-100
 */
export function bootTargetOf(stages) {
  const w = BOOT_STAGE_WEIGHTS;
  const catalog = Boolean(stages?.catalog);
  const data = Boolean(stages?.data);
  // 详情权重只在数据包就绪后计入：数据还没到时「详情」无从谈起，
  // 提前计入会让进度先涨后跌（数据一到又要清零重等 IndexedDB）。
  const details = data && Boolean(stages?.details);
  const geo = Boolean(stages?.geo);
  const painted = Boolean(stages?.painted);
  return (
    (catalog ? w.catalog : 0) +
    (data ? w.data : 0) +
    (details ? w.details : 0) +
    (geo ? w.geo : 0) +
    (painted ? w.painted : 0)
  );
}

// 文案阈值由权重推导，保证和百分比严格同向；否则会出现「30% 却说正在渲染首屏」，
// 或在换产业的过渡帧里从「渲染首屏」倒退回「载入详情」。
const STAGE_LABELS = [
  { below: BOOT_STAGE_WEIGHTS.catalog, label: '正在读取产业链目录' },
  { below: BOOT_STAGE_WEIGHTS.catalog + BOOT_STAGE_WEIGHTS.data, label: '正在加载企业数据' },
  {
    below: BOOT_STAGE_WEIGHTS.catalog + BOOT_STAGE_WEIGHTS.data + BOOT_STAGE_WEIGHTS.details,
    label: '正在载入企业详情',
  },
  {
    below:
      BOOT_STAGE_WEIGHTS.catalog +
      BOOT_STAGE_WEIGHTS.data +
      BOOT_STAGE_WEIGHTS.details +
      BOOT_STAGE_WEIGHTS.geo,
    label: '正在加载行政区划',
  },
  { below: 100, label: '正在渲染首屏' },
];

/**
 * 目标值对应的阶段文案。100 表示数据与首屏都就绪，交给进度条自己收尾。
 * @param {number} target
 */
export function bootStageLabel(target) {
  const value = Number(target) || 0;
  if (value <= 0) return '';
  for (const stage of STAGE_LABELS) {
    if (value < stage.below) return stage.label;
  }
  return '正在完成加载';
}
