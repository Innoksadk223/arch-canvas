import { useEffect, useRef } from 'react';
import { isImeComposing } from '../utils/dom.js';

export const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** 聚焦元素：优先不滚动页面，旧环境退回普通 focus */
export function focusElement(el, options = {}) {
  if (!el || typeof el.focus !== 'function') return false;
  try {
    el.focus({ preventScroll: true, ...options });
    return true;
  } catch {
    try {
      el.focus();
      return true;
    } catch {
      return false;
    }
  }
}

/** 把 Tab / Shift+Tab 焦点圈闭在容器内；命中 Tab 并处理返回 true */
export function trapTabKey(event, container) {
  if (event.key !== 'Tab' || !container) return false;
  const focusables = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
  if (!focusables.length) {
    event.preventDefault();
    focusElement(container);
    return true;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!container.contains(active) || !focusables.includes(active)) {
    event.preventDefault();
    focusElement(event.shiftKey ? last : first);
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    focusElement(last);
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    focusElement(first);
  }
  return true;
}

/**
 * 模态/浮层键盘契约（捕获阶段监听，避免同时触发画布快捷键）：
 * - Esc 关闭（escapeEnabled 为 false 时如导出中，仅吞掉事件不关闭）
 * - Tab / Shift+Tab 焦点圈闭
 * - blockShortcuts 时屏蔽面板外 Enter/空格与撤销重做/删除类组合键，面板内保留原生按钮激活
 */
export function useFocusTrapKeydown({
  active = true,
  containerRef,
  onEscape,
  escapeEnabled = true,
  blockShortcuts = false,
}) {
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (escapeEnabled) onEscape?.();
        return;
      }
      if (trapTabKey(event, containerRef.current)) return;
      if (!blockShortcuts) return;
      const container = containerRef.current;
      const insideDialog = Boolean(container && event.target instanceof Node && container.contains(event.target));
      if ((event.key === 'Enter' || event.key === ' ') && !insideDialog) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (event.altKey || mod || event.key === 'Delete' || event.key === 'Backspace') {
        const key = String(event.key || '').toLowerCase();
        if (mod && !event.altKey && (key === 'z' || key === 'y')) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, containerRef, onEscape, escapeEnabled, blockShortcuts]);
}

/**
 * 打开面板时的焦点生命周期：记录触发元素 → 聚焦初始控件 → 关闭时清理并还原焦点。
 * 打开期间重置状态/清理计时器的副作用由 onOpen / onCleanup 传入，只在 open 变化时执行一次。
 */
export function useDialogOpenFocus({ open, containerRef, initialFocusRef, onOpen, onCleanup }) {
  const callbacksRef = useRef({});
  callbacksRef.current = { initialFocusRef, onOpen, onCleanup };
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    callbacksRef.current.onOpen?.();
    const raf = requestAnimationFrame(() => {
      const target = callbacksRef.current.initialFocusRef?.current;
      if (target && !target.disabled) focusElement(target);
      else focusElement(containerRef.current);
    });
    return () => {
      cancelAnimationFrame(raf);
      callbacksRef.current.onCleanup?.();
      if (previous && previous.isConnected) focusElement(previous);
    };
  }, [open, containerRef]);
}
