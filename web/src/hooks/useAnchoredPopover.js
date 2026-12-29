import { useCallback, useEffect } from 'react';

/**
 * 锚点弹层（Popover）共用逻辑：
 * - 支持原生 Popover API 时用 top layer + 原生 light dismiss；不支持时退回受控 pointerdown/Esc 关闭。
 * - 以触发按钮为锚点定位：默认在按钮下方展开，水平按 align 对齐并夹在视口内，底部空间不足时翻到上方。
 * - 关闭后把焦点还给触发按钮（Esc / 点击外部 / light dismiss 都回到这里）。
 */
export function supportsNativePopover() {
  return typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');
}

export default function useAnchoredPopover({
  triggerRef,
  panelRef,
  open,
  setOpen,
  nativePopover = supportsNativePopover(),
  width = 400,
  align = 'end',
  gap = 8,
  margin = 10,
}) {
  const position = useCallback(() => {
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!vw || !vh) return;
    const rect = trigger.getBoundingClientRect();
    const panelWidth = Math.min(width, vw - margin * 2);
    let left = align === 'end' ? rect.right - panelWidth : rect.left;
    left = Math.max(margin, Math.min(left, vw - panelWidth - margin));
    let top = rect.bottom + gap;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    const box = panel.getBoundingClientRect();
    if (box.height > 0 && top + box.height > vh - margin) {
      const above = rect.top - box.height - gap;
      top = above >= margin ? above : Math.max(margin, vh - box.height - margin);
      panel.style.top = `${Math.round(top)}px`;
    }
  }, [panelRef, triggerRef, width, align, gap, margin]);

  const restoreFocus = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || document.activeElement === trigger) return;
    try {
      trigger.focus({ preventScroll: true });
    } catch {
      /* 忽略焦点恢复失败 */
    }
  }, [triggerRef]);

  // 原生 popover：beforetoggle 同步展开态并定位；toggle 关闭后归还焦点
  useEffect(() => {
    if (!nativePopover) return undefined;
    const panel = panelRef.current;
    if (!panel) return undefined;
    const onBeforeToggle = (event) => {
      const nextOpen = event.newState === 'open';
      setOpen(nextOpen);
      if (nextOpen) position();
    };
    const onToggle = (event) => {
      const nextOpen = event.newState === 'open';
      setOpen(nextOpen);
      if (nextOpen) position();
      else restoreFocus();
    };
    const onOutsidePointerDown = (event) => {
      if (!panel.matches(':popover-open')) return;
      const trigger = triggerRef.current;
      const target = event.target;
      if (target instanceof Node && (panel.contains(target) || (trigger && trigger.contains(target)))) return;
      setTimeout(restoreFocus, 0);
    };
    const onViewportChange = () => {
      if (panel.matches(':popover-open')) position();
    };
    panel.addEventListener('beforetoggle', onBeforeToggle);
    panel.addEventListener('toggle', onToggle);
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      panel.removeEventListener('beforetoggle', onBeforeToggle);
      panel.removeEventListener('toggle', onToggle);
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [nativePopover, panelRef, triggerRef, position, restoreFocus, setOpen]);

  // 不支持原生 Popover 时的降级：点击外部 / Esc 关闭并归还焦点
  useEffect(() => {
    if (!open || nativePopover) return undefined;
    const onPointerDown = (event) => {
      const panel = panelRef.current;
      const trigger = triggerRef.current;
      const target = event.target;
      if (panel && target instanceof Node && panel.contains(target)) return;
      if (trigger && target instanceof Node && trigger.contains(target)) return;
      setOpen(false);
      setTimeout(restoreFocus, 0);
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      restoreFocus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, nativePopover, panelRef, triggerRef, restoreFocus, setOpen]);

  const toggle = useCallback(() => {
    if (nativePopover) return;
    setOpen((prev) => {
      const next = !prev;
      if (next && typeof requestAnimationFrame === 'function') requestAnimationFrame(position);
      return next;
    });
  }, [nativePopover, position, setOpen]);

  return { nativePopover, position, restoreFocus, toggle };
}
