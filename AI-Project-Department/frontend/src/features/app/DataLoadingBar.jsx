import { useEffect, useRef, useState } from 'react';
import './DataLoadingBar.css';

const percentOf = (value) => Math.max(0, Math.min(100, Math.round(value)));

/**
 * 产业链加载遮罩：居中卡片 + 气泡百分比进度条。
 *
 * 显示值由内部补间产生，App 只给「真实阶段合成的目标值 target」：
 * - target 跳变时从当前显示值补到新目标，不会一格一格慢慢挪；
 * - 目标未到 100 且仍在等外部数据（creeping）时，只向 target + 8% 慢速爬升，
 *   让长请求看起来在动，但绝不假装完成；
 * - 未到 100% 时整层吃掉鼠标事件（App 侧同时给壳层加 inert 锁键盘），
 *   避免用户在半截数据上点按钮、筛出空结果或误触上传。
 */
export default function DataLoadingBar({
  visible = false,
  target = 0,
  industry = '',
  label = '数据加载中',
  stage = '',
  creeping = false,
  resetKey = '',
  holdMs = 520,
  onComplete,
}) {
  const goal = percentOf(target);
  const [display, setDisplay] = useState(0);
  const displayRef = useRef(0);
  // 本轮是否已经露过面：首次露面直接对齐真实完成度，之后才走补间。
  const startedRef = useRef(false);

  // 换产业 / 重新上传：显示值归零重走，避免从上一轮的 100% 往回掉。
  useEffect(() => {
    displayRef.current = 0;
    setDisplay(0);
    startedRef.current = false;
  }, [resetKey]);

  // 目标变化：首次露面直接对齐（进入时数据往往早已就绪，从 0% 慢慢爬到 80%
  // 是假进度，用户会以为在重算）；之后的变化才从当前值补间过去。
  useEffect(() => {
    if (!visible) return undefined;
    const to = goal;
    if (!startedRef.current) {
      startedRef.current = true;
      displayRef.current = to;
      setDisplay(to);
      return undefined;
    }
    const from = displayRef.current;
    if (Math.abs(to - from) < 0.5) {
      displayRef.current = to;
      setDisplay(to);
      return undefined;
    }
    const duration = Math.max(220, Math.min(700, Math.abs(to - from) * 12));
    const startedAt = Date.now();
    let raf = 0;
    const tick = () => {
      const t = Math.min(1, (Date.now() - startedAt) / duration);
      const eased = 1 - (1 - t) ** 2;
      const value = from + (to - from) * eased;
      displayRef.current = value;
      setDisplay(value);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [goal, visible, resetKey]);

  // 阶段内慢速爬升：只在还没走完时补一点，上限为目标 + 8%，不越过真实进度。
  useEffect(() => {
    if (!visible || !creeping || goal >= 100) return undefined;
    const ceiling = Math.min(goal + 8, 97);
    const timer = setInterval(() => {
      if (displayRef.current >= ceiling) return;
      displayRef.current = Math.min(ceiling, displayRef.current + 0.4);
      setDisplay(displayRef.current);
    }, 420);
    return () => clearInterval(timer);
  }, [visible, creeping, goal]);

  // 显示值真的走到 100% 并停留 holdMs 之后，才通知父组件收起遮罩。
  // 关键是用「显示值」而不是「目标值」：首屏渲染会给主线程带来 1s 级长任务，
  // 补间会被整体推迟；按目标值定时会在还停在 80% 时就把遮罩卸掉，用户看不到完成状态。
  useEffect(() => {
    if (!visible || goal < 100 || percentOf(display) < 100) return undefined;
    const timer = setTimeout(() => onComplete?.(), holdMs);
    return () => clearTimeout(timer);
  }, [visible, goal, display, holdMs, onComplete]);

  if (!visible) return null;
  const percent = percentOf(display);
  const done = percent >= 100 && goal >= 100;
  // 气泡跟着填充的末端走；首尾各留一点余量，避免气泡被卡片边缘切掉。
  const bubbleLeft = Math.max(6, Math.min(94, percent));
  const headline = done ? '数据加载完成' : stage || label;

  return (
    <div
      className={`data-loading ${done ? 'is-done' : ''}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${headline} ${percent}%`}
      aria-busy={!done}
      data-target={goal}
    >
      <span className="sr-only" role="status" aria-live="polite">
        {done ? '数据加载完成' : `${headline}，已完成 ${percent}%`}
      </span>
      <div className="data-loading-card">
        <div className="data-loading-text">
          <b>{headline}</b>
          <span>{industry ? `${industry}，请稍候` : '请稍候'}</span>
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
