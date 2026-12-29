import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

/** 测量激活项相对容器的几何位置，驱动滑动药丸指示器（纯 CSS transform + 弹簧缓动） */
export default function useSlidingPill(containerRef, activeKey, depsKey) {
  const [pill, setPill] = useState({ left: 0, width: 0, ready: false });

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const activeEl = container.querySelector('[data-pill-active="true"]');
    if (!activeEl) {
      setPill((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const left = activeEl.offsetLeft;
    const width = activeEl.offsetWidth;
    setPill((prev) =>
      prev.ready && prev.left === left && prev.width === width ? prev : { left, width, ready: width > 0 },
    );
  }, [containerRef]);

  useLayoutEffect(() => {
    measure();
  }, [measure, activeKey, depsKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure());
      ro.observe(container);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      if (ro) ro.disconnect();
    };
  }, [containerRef, measure]);

  return pill;
}
