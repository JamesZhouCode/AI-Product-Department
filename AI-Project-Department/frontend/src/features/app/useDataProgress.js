import { useEffect, useRef, useState } from 'react';

const START = 10;
const HOLD = 92;
const TICK = 150;

/**
 * 加载进度：把布尔的 loading 折算成 0-100 的可见进度。
 *
 * - 出现延迟 delay 毫秒，避免「缓存命中、几十毫秒就回来」时闪一下遮罩；
 * - 加载中进度先快后慢地爬向 holdAt（默认 92%），不虚构 100%——
 *   请求没回来就不用假报完成；越接近上限推进越慢，长请求看起来也不会像卡死；
 * - loading 转 false 后立刻补到 100%，停留 finishMs 后淡出并复位。
 *
 * blocking：进度未到 100% 时为 true，调用方据此锁住页面按钮。
 */
export function useDataProgress(
  loading,
  { delay = 120, tick = TICK, holdAt = HOLD, finishMs = 320 } = {},
) {
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

  useEffect(() => {
    if (!loading) return undefined;
    let interval = null;
    const timer = setTimeout(() => {
      setVisible(true);
      // 上一轮若已淡出复位到 0，重新从起点开始；中途断线重连则接着走。
      setProgress((prev) => (prev > 0 && prev < 100 ? prev : START));
      interval = setInterval(() => {
        if (!loadingRef.current) return;
        setProgress((prev) => {
          if (prev >= holdAt) return prev;
          const step = Math.max(0.7, (holdAt - prev) * 0.08);
          return Math.min(holdAt, prev + step);
        });
      }, tick);
    }, delay);
    return () => {
      clearTimeout(timer);
      if (interval) clearInterval(interval);
    };
  }, [loading, delay, tick, holdAt]);

  useEffect(() => {
    if (loading || !visible) return undefined;
    setProgress(100);
    const timer = setTimeout(() => {
      setVisible(false);
      setProgress(0);
    }, finishMs);
    return () => clearTimeout(timer);
  }, [loading, visible, finishMs]);

  return { visible, progress, blocking: visible && progress < 100 };
}
