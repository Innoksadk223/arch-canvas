import { useEffect, useRef } from 'react';
import { isEditableTarget, isImeComposing } from '../utils/dom.js';
import { clearLocalFocus, getLocalFocus } from '../utils/navView.js';

/**
 * 全局快捷键：
 * - 选中节点（焦点不在画布卡片/连线上）：Tab 新增下游（串联），Enter 新增并列兄弟（共享上游）
 * - 选中连线（焦点不在画布卡片/连线上）：Enter 编辑关系标签
 * - Delete / Backspace：删除选中的节点或连线（键盘聚焦卡片/连线时删除焦点项）
 * - ⌘Z / Ctrl+Z 撤销，⇧⌘Z / Ctrl+Shift+Z 或 Ctrl+Y 重做
 * - Esc：依次退出连线标签编辑 → 收起抽屉 → 取消选中
 * - 画布模式（非输入态、无弹窗、无修饰键）：V 切选取模式，H 切移动模式；
 *   按住 Space 进入临时移动模式（松开 keyup / 窗口 blur / 页面隐藏自动复位）
 * - 键盘导航：Tab/Shift+Tab 聚焦卡片或连线；聚焦后 Enter/空格选中并打开属性面板，Delete 删除，Tab 继续切换焦点
 * 输入框 / 文本域 / 按钮聚焦时保留浏览器原生行为，不与输入法或表单操作冲突。
 * 聚焦在卡片/连线上时，Space 仍按键盘无障碍打开属性，不进入临时抓手。
 */
export function useHotkeys(store) {
  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    function resetSpacePan() {
      const s = storeRef.current;
      if (s && s.spacePanning) s.setSpacePanning(false);
    }

    function onKeyUp(e) {
      if (e.key !== ' ' && e.key !== 'Spacebar') {
        if (e.code !== 'Space') return;
      }
      const s = storeRef.current;
      if (s && s.spacePanning) {
        e.preventDefault();
        s.setSpacePanning(false);
      }
    }

    function onWindowBlur() {
      resetSpacePan();
    }

    function onVisibilityChange() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') resetSpacePan();
    }

    function onKeyDown(e) {
      const targetEl = e.target instanceof Element ? e.target : null;
      const canvasItem = targetEl ? targetEl.closest('.react-flow__node[data-id], .react-flow__edge[data-id]') : null;
      const canvasItemFocused = Boolean(canvasItem && targetEl === canvasItem);
      // React Flow 的 Space 平移激活钩子会先 preventDefault；键盘聚焦在卡片/连线上时仍要让空格打开属性
      const rfSpacePrevented = canvasItemFocused && (e.key === ' ' || e.key === 'Spacebar') && e.defaultPrevented;
      if (e.defaultPrevented && !rfSpacePrevented) return;
      const s = storeRef.current;
      if (!s) return;
      if (isImeComposing(e)) return;
      if (s.dialog) return; // 对话框打开时由对话框自己处理按键

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key;
      const editable = isEditableTarget(e.target);

      // 撤销 / 重做：输入框内保留原生文本撤销
      if (mod && !e.altKey && !editable) {
        const k = String(key).toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) s.redo();
          else s.undo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          s.redo();
          return;
        }
        // Cmd/Ctrl+A：在非输入态选中当前画布全部卡片
        if (k === 'a' && !e.shiftKey && !editable) {
          e.preventDefault();
          s.selectAllNodes?.();
          return;
        }
      }

      if (editable) return;
      if (mod || e.altKey) return;

      const interactive = Boolean(targetEl && targetEl.closest('button, a, [role="button"], [role="tab"], summary'));

      // 键盘聚焦在卡片/连线容器本身：Enter/空格选中并打开属性，Delete 删除焦点项，Tab 归还浏览器做焦点导航
      if (canvasItemFocused) {
        const itemId = canvasItem.getAttribute('data-id');
        const isNode = canvasItem.classList.contains('react-flow__node');
        if (key === 'Tab') return;
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
          e.preventDefault();
          e.stopPropagation();
          if (isNode) s.selectNode(itemId, { open: true });
          else s.selectEdge(itemId, { open: true });
          return;
        }
        if (key === 'Delete' || key === 'Backspace') {
          e.preventDefault();
          e.stopPropagation();
          if (isNode) s.selectNode(itemId);
          else s.selectEdge(itemId);
          s.deleteSelection();
          return;
        }
      }

      // 空格临时抓手：仅在非输入、非按钮、非聚焦卡片/连线时激活；聚焦卡片/连线已在上一分支按键盘无障碍处理
      if (key === ' ' || key === 'Spacebar' || e.code === 'Space') {
        if (interactive) return; // 焦点在按钮/链接上时保留原生空格激活
        if (e.repeat) {
          if (s.spacePanning) e.preventDefault();
          return;
        }
        e.preventDefault();
        if (!s.spacePanning) s.setSpacePanning(true);
        return;
      }

      // V / M / S / H 切换画布模式（非输入态、无弹窗、无修饰键）
      if (!e.repeat) {
        const modeKey = String(key).toLowerCase();
        if (modeKey === 'v' || modeKey === 'h' || modeKey === 'm' || modeKey === 's') {
          e.preventDefault();
          s.setCanvasMode(modeKey === 'h' ? 'pan' : modeKey === 'v' ? 'select' : 'marquee');
          return;
        }
      }

      if (key === 'Tab') {
        if (e.shiftKey) return;
        if (interactive) return; // 让键盘能正常在按钮之间移动
        const sel = s.selection;
        if (!sel || sel.type !== 'node') return;
        e.preventDefault();
        s.addSerialChild(sel.id);
        return;
      }

      if (key === 'Enter') {
        if (interactive) return; // 聚焦在按钮上时回车仍触发按钮
        const sel = s.selection;
        if (!sel) return;
        if (sel.type === 'node') {
          e.preventDefault();
          s.addSibling(sel.id);
        } else if (sel.type === 'edge') {
          e.preventDefault();
          s.startEdgeEdit(sel.id);
        }
        return;
      }

      if (key === 'Delete' || key === 'Backspace') {
        if (interactive) return;
        const multiActive = Array.isArray(s.multiSelection) && s.multiSelection.length >= 2;
        if (!s.selection && !multiActive) return;
        e.preventDefault();
        s.deleteSelection();
        return;
      }

      if (key === 'Escape') {
        if (s.editingEdgeId) {
          s.handleEscape();
          return;
        }
        if (getLocalFocus()) {
          clearLocalFocus();
          return;
        }
        s.handleEscape();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resetSpacePan();
    };
  }, []);
}
