import { useCallback, useEffect, useRef, useState } from 'react';

const clamp = (value) => Math.max(0, Math.min(100, Number(value) || 0));

/**
 * 加载进度：由调用方按**真实阶段**合成的目标值（0-100）驱动，只负责显隐与解锁时机。
 *
 * 为什么不再用「布尔 loading 折线爬升到 92%」：
 * 进入产业链时数据往往在落地页期间就拉完了，布尔值瞬间为 false，进度条根本
 * 没机会出现；现在按阶段权重算出 target，即使数据已就绪也会走完 0→100，
 * 用户能确认「确实加载完了」。
 *
 * 收起时机由进度条自己报告（dismiss）：首屏渲染会给主线程带来 1s 级的长任务，
 * 靠固定时长收起会在补间还停在 80% 时就把遮罩卸掉，用户根本看不到 100%。
 * 这里只保留一个 3s 兜底，防止组件一直不报告把界面锁死。
 *
 * - target 到 100 才解锁（blocking）：阶段没齐不会虚报完成。
 * - target 可以回落（换产业重新进入加载），进度条跟着重走，不假装还在前进。
 * - resetKey 变化（换产业 / 重新上传数据）时本轮计时归零。
 */
export function useDataProgress(target, { resetKey = '', fallbackMs = 3000 } = {}) {
  const goal = clamp(target);
  const [visible, setVisible] = useState(false);
  const shownAtRef = useRef(0);

  useEffect(() => {
    shownAtRef.current = 0;
  }, [resetKey]);

  useEffect(() => {
    if (goal <= 0) return;
    setVisible(true);
    if (!shownAtRef.current) shownAtRef.current = Date.now();
  }, [goal, resetKey]);

  const dismiss = useCallback(() => {
    setVisible(false);
    shownAtRef.current = 0;
  }, []);

  // 兜底：目标已到 100 但进度条迟迟没报告完成（异常 / 组件未挂），强制收起。
  useEffect(() => {
    if (!visible || goal < 100) return undefined;
    const timer = setTimeout(dismiss, fallbackMs);
    return () => clearTimeout(timer);
  }, [visible, goal, dismiss, fallbackMs]);

  return { blocking: visible && goal < 100, dismiss, target: goal, visible };
}
