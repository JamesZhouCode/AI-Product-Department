import './DataLoadingBar.css';

const percentOf = (value) => Math.max(0, Math.min(100, Math.round(value)));

/**
 * 切换产业链的加载遮罩：屏幕居中的卡片 + 悬浮百分比气泡进度条。
 *
 * 进度条未到 100% 时整层吃掉鼠标事件（App 侧同时给壳层加 inert 锁键盘），
 * 避免用户在半截数据上点按钮、筛出空结果或误触上传。
 * 到 100% 后遮罩立刻放行点击，只留一小段淡出动画。
 */
export default function DataLoadingBar({
  visible = false,
  progress = 0,
  industry = '',
  label = '数据加载中',
}) {
  if (!visible) return null;
  const percent = percentOf(progress);
  const done = percent >= 100;
  // 气泡跟着填充的末端走；首尾各留一点余量，避免气泡被卡片边缘切掉。
  const bubbleLeft = Math.max(6, Math.min(94, percent));

  return (
    <div
      className={`data-loading ${done ? 'is-done' : ''}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${label} ${percent}%`}
      aria-busy={!done}
    >
      <span className="sr-only" role="status" aria-live="polite">
        {done ? '数据加载完成' : `${label}，已完成 ${percent}%`}
      </span>
      <div className="data-loading-card">
        <div className="data-loading-text">
          <b>{label}</b>
          <span>{industry ? `正在切换至${industry}，请稍候` : '正在切换产业链，请稍候'}</span>
        </div>
        <div className="data-loading-meter">
          <span className="data-loading-bubble" style={{ left: `${bubbleLeft}%` }}>
            {percent}%
          </span>
          <span className="data-loading-fill" style={{ width: `${percent}%` }} />
        </div>
      </div>
    </div>
  );
}
