import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/** 检测浏览器是否原生支持 CSS field-sizing: content */
function supportsFieldSizing() {
  try {
    return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
  } catch {
    return false;
  }
}

/**
 * 随内容自动增高的多行文本框。
 * - 现代浏览器使用 CSS field-sizing: content（宽高由样式控制，不写内联高度）；
 * - 旧浏览器（不支持 field-sizing）兜底：按 scrollHeight 同步高度，宽度变化 / 字体加载后重测；
 * - 最大高度与纵向滚动由外部样式（max-height + overflow-y: auto）控制。
 */
const AutoGrowTextarea = React.forwardRef(function AutoGrowTextarea(
  { value, className = '', rows = 1, ...rest },
  forwardedRef,
) {
  const innerRef = useRef(null);
  const nativeRef = useRef(null);
  const widthRef = useRef(-1);

  const setRefs = useCallback(
    (node) => {
      innerRef.current = node;
      if (typeof forwardedRef === 'function') forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef],
  );

  const resize = useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    if (nativeRef.current === null) nativeRef.current = supportsFieldSizing();
    if (nativeRef.current) return;
    el.style.height = 'auto';
    const style = window.getComputedStyle(el);
    const borderY = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    el.style.height = `${el.scrollHeight + borderY}px`;
  }, []);

  // 值变化后、绘制前同步高度，避免输入时抖动
  useLayoutEffect(() => {
    resize();
  }, [value, resize]);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return undefined;
    let disposed = false;
    const onResize = () => resize();

    // 容器宽度变化会改变折行行数（抽屉宽度、卡片形态切换等），只在宽度变化时重测
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const nextWidth = entries[0]?.contentRect?.width ?? 0;
        if (Math.abs(nextWidth - widthRef.current) < 0.5) return;
        widthRef.current = nextWidth;
        resize();
      });
      observer.observe(el);
    } else {
      window.addEventListener('resize', onResize);
    }

    if (document.fonts?.ready?.then) {
      document.fonts.ready.then(() => {
        if (!disposed) resize();
      });
    }
    return () => {
      disposed = true;
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', onResize);
    };
  }, [resize]);

  return <textarea ref={setRefs} rows={rows} className={`auto-grow-textarea ${className}`.trim()} value={value} {...rest} />;
});

export default AutoGrowTextarea;
