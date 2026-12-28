import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeSelectionToolbarPosition } from '../utils/selectionToolbar.js';

const EXIT_MS = 110;

const FORMAT_BUTTONS = [
  { kind: 'bold', label: 'B', className: 'is-bold', title: '加粗（⌘/Ctrl+B）', aria: '加粗' },
  { kind: 'italic', label: 'I', className: 'is-italic', title: '斜体（⌘/Ctrl+I）', aria: '斜体' },
  { kind: 'strike', label: 'S', className: 'is-strike', title: '删除线（⌘/Ctrl+Shift+X）', aria: '删除线' },
  { kind: 'highlight', label: '==', className: 'is-mark', title: '高亮（⌘/Ctrl+Shift+H）', aria: '高亮' },
  { kind: 'code', label: '</>', className: 'is-code', title: '行内代码（⌘/Ctrl+E）', aria: '行内代码' },
  { kind: 'heading', label: 'H', className: 'is-heading', title: '小标题（### ）', aria: '小标题', sepBefore: true },
  { kind: 'list', label: '•', className: 'is-list', title: '无序列表（- ）', aria: '无序列表' },
  { kind: 'quote', label: '❝', className: 'is-quote', title: '引用（> ）', aria: '引用' },
];

/**
 * 编辑态选区浮动格式条（Progressive Disclosure）：
 * - 仅当打开时通过 createPortal 挂到 document.body；有空间时定位到整卡顶部外 8px，
 *   顶部不足时优先落到编辑区下方 8px，长卡/贴边时侧边退路或夹在可视安全区内；
 * - onMouseDown.preventDefault 保住 textarea 焦点与选区，点击格式按钮不会触发 blur 关闭编辑；
 * - 180ms 弹簧入场 / 110ms is-closing 退场后卸载；所有按钮带中文 title / aria-label 与激活态。
 */
export default function SelectionFormatToolbar({ open, anchorRef, state = {}, onFormat }) {
  const [rendered, setRendered] = useState(Boolean(open));
  const [closing, setClosing] = useState(false);
  const [pos, setPos] = useState(null);
  const rootRef = useRef(null);
  const timerRef = useRef(null);

  useEffect(() => {
    if (open) {
      clearTimeout(timerRef.current);
      setClosing(false);
      setRendered(true);
      return undefined;
    }
    if (!rendered) return undefined;
    setClosing(true);
    timerRef.current = setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, EXIT_MS);
    return () => clearTimeout(timerRef.current);
  }, [open, rendered]);

  // 位置测量：选区/草稿变化（state 引用变化）与窗口缩放滚动时重新夹紧
  useLayoutEffect(() => {
    if (!open || !rendered) return undefined;
    const anchor = anchorRef?.current;
    const el = rootRef.current;
    if (!anchor || !el) return undefined;

    const update = () => {
      const elRect = el.getBoundingClientRect();
      const tw = el.offsetWidth || elRect.width;
      const th = el.offsetHeight || elRect.height;
      if (!tw || !th) return;
      const margin = 8;
      const gap = 8;
      const editRect = anchor.getBoundingClientRect();
      const cardEl = anchor.closest?.('.node-card') || anchor.closest?.('.react-flow__node');
      const cardRect = cardEl ? cardEl.getBoundingClientRect() : null;
      const chromeRect = document.querySelector('.top-chrome')?.getBoundingClientRect();
      const dockRect = document.querySelector('.bottom-dock')?.getBoundingClientRect();
      const safeTop = Math.max(
        margin,
        chromeRect && chromeRect.height > 0 ? chromeRect.bottom + 6 : margin,
      );
      const safeBottom = Math.min(
        window.innerHeight - margin,
        dockRect && dockRect.height > 0 ? dockRect.top - 6 : window.innerHeight - margin,
      );
      const next = computeSelectionToolbarPosition({
        cardRect,
        editRect,
        toolbarWidth: tw,
        toolbarHeight: th,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        safeTop,
        safeBottom,
        margin,
        gap,
      });
      if (!next) return;
      setPos((prev) => {
        if (
          prev &&
          prev.left === next.left &&
          prev.top === next.top &&
          prev.placement === next.placement &&
          prev.anchor === next.anchor
        ) {
          return prev;
        }
        return next;
      });
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, rendered, anchorRef, state]);

  if (!rendered || typeof document === 'undefined') return null;

  const stop = (e) => {
    e.stopPropagation();
  };
  const holdFocus = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const leaving = closing || !open;
  return createPortal(
    <div
      ref={rootRef}
      className={`selection-format-toolbar nodrag nopan${leaving ? ' is-closing' : ''}`}
      role="toolbar"
      aria-label="文字格式"
      data-placement={pos?.placement || 'top'}
      data-anchor={pos?.anchor || 'card'}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onMouseDown={holdFocus}
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
    >
      {FORMAT_BUTTONS.map((btn) => {
        const active = Boolean(state[btn.kind]);
        return (
          <React.Fragment key={btn.kind}>
            {btn.sepBefore && <span className="selection-format-sep" role="separator" aria-orientation="vertical" />}
            <button
              type="button"
              className={`selection-format-btn ${btn.className}${active ? ' is-active' : ''}`}
              title={btn.title}
              aria-label={btn.aria}
              aria-pressed={active}
              tabIndex={-1}
              onMouseDown={holdFocus}
              onPointerDown={stop}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onFormat?.(btn.kind);
              }}
              onDoubleClick={stop}
            >
              {btn.label}
            </button>
          </React.Fragment>
        );
      })}
    </div>,
    document.body,
  );
}
