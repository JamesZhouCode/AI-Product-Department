import { useCallback, useEffect, useRef, useState } from 'react';

// 分层分类页的常驻纵向滑块。
// Chromium / Edge 默认是「悬浮滚动条」：不滚动时完全透明，滚动条槽位也常被浏览器
// 淡出，页面内容超出一屏时很容易被误判成「下面没有内容」。这里按滚动比例自绘一条
// 始终可见、可拖动的滑块，原生滚动条在 credit.css 里隐藏（滚轮 / 触控板 / 键盘滚动照旧）。
const MIN_THUMB = 44;
const RAIL_INSET = 4;

export default function CreditScrollRail({ scrollRef }) {
  const [state, setState] = useState({ visible: false, thumbHeight: 0, offset: 0, trackHeight: 0 });
  const dragRef = useRef(null);

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const padTop = parseFloat(style.paddingTop) || 0;
    const padBottom = parseFloat(style.paddingBottom) || 0;
    const trackHeight = Math.max(0, el.clientHeight - padTop - padBottom - RAIL_INSET * 2);
    const scrollable = el.scrollHeight - el.clientHeight;
    if (scrollable <= 1 || trackHeight <= MIN_THUMB) {
      setState({ visible: false, thumbHeight: 0, offset: 0, trackHeight: 0 });
      return;
    }
    const thumbHeight = Math.max(
      MIN_THUMB,
      Math.round(trackHeight * (el.clientHeight / el.scrollHeight)),
    );
    const maxOffset = trackHeight - thumbHeight;
    const progress = Math.min(1, Math.max(0, el.scrollTop / scrollable));
    setState({
      visible: true,
      thumbHeight,
      offset: Math.round(maxOffset * progress),
      trackHeight,
    });
  }, [scrollRef]);

  // 内容高度变化（筛选、翻页、切产业）与窗口尺寸变化都要重新量一次。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    Array.from(el.children).forEach((child) => observer.observe(child));
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [measure, scrollRef]);

  const handlePointerDown = (event) => {
    const el = scrollRef.current;
    if (!el || !state.visible) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const maxOffset = Math.max(1, state.trackHeight - state.thumbHeight);
    dragRef.current = {
      startY: event.clientY,
      startTop: el.scrollTop,
      // 拖动 1px 滑块 → 内容滚动多少
      ratio: (el.scrollHeight - el.clientHeight) / maxOffset,
    };
  };

  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    const el = scrollRef.current;
    if (!drag || !el) return;
    el.scrollTop = drag.startTop + (event.clientY - drag.startY) * drag.ratio;
  };

  const endDrag = (event) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  if (!state.visible) return null;

  return (
    <div className="credit-scroll-rail" aria-hidden="true">
      <span
        className="credit-scroll-thumb"
        style={{ height: `${state.thumbHeight}px`, top: `${state.offset}px` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  );
}
