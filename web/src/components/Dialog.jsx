import React, { useEffect, useRef, useState } from 'react';
import { isImeComposing } from '../utils/dom.js';

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * 自绘中文对话框：新建 / 重命名（输入框）与删除确认。
 * 不使用浏览器原生 confirm/prompt，避免出现英文按钮文案。
 * - 打开时记住触发元素：新建/重命名初始聚焦输入框并全选，删除确认初始聚焦「取消」安全按钮
 * - Tab / Shift+Tab 焦点圈闭在对话框内
 * - Esc / 取消 / 确认 / 点击遮罩关闭后，把焦点归还给打开对话框的触发按钮
 */
export default function Dialog({
  dialog,
  onClose,
  onConfirmNew,
  onConfirmRename,
  onConfirmDelete,
  onConfirmShutdown,
  shutdownBusy = false,
}) {
  if (!dialog) return null;
  return (
    <DialogPanel
      dialog={dialog}
      onClose={onClose}
      onConfirmNew={onConfirmNew}
      onConfirmRename={onConfirmRename}
      onConfirmDelete={onConfirmDelete}
      onConfirmShutdown={onConfirmShutdown}
      shutdownBusy={shutdownBusy}
    />
  );
}

function DialogPanel({
  dialog,
  onClose,
  onConfirmNew,
  onConfirmRename,
  onConfirmDelete,
  onConfirmShutdown,
  shutdownBusy = false,
}) {
  const isShutdown = dialog.type === 'shutdown';
  const busy = isShutdown && Boolean(shutdownBusy);
  const [value, setValue] = useState(() => dialog.defaultValue || '');
  const [composing, setComposing] = useState(false);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const cancelRef = useRef(null);
  const composingRef = useRef(false);
  const previousFocusRef = useRef(null);

  // 挂载：记录触发元素并按类型初始聚焦；卸载（关闭/确认/取消/遮罩）：把焦点还给触发元素
  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = requestAnimationFrame(() => {
      if (dialog.type === 'delete' || dialog.type === 'deleteNode' || dialog.type === 'deleteNodes' || dialog.type === 'shutdown') {
        if (cancelRef.current) cancelRef.current.focus();
        else dialogRef.current?.focus();
      } else if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      } else {
        dialogRef.current?.focus();
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      const prev = previousFocusRef.current;
      let target = prev && prev.isConnected && prev !== document.body ? prev : null;
      // 卡片菜单里的「删除卡片…」会先关闭菜单，触发按钮已卸载时把焦点还给卡片的「更多」
      if (!target && dialog.returnFocusNodeId) {
        const cards = document.querySelectorAll('.node-card[data-node-id]');
        for (const card of cards) {
          if (card.getAttribute('data-node-id') !== dialog.returnFocusNodeId) continue;
          const more = card.querySelector('.quick-chip-more');
          if (more) target = more;
          break;
        }
      }
      if (target) {
        const restore = () => {
          if (!target || !target.isConnected) return;
          try {
            target.focus({ preventScroll: true });
          } catch {
            /* 忽略焦点恢复失败 */
          }
        };
        restore();
        // 点击遮罩关闭时，鼠标按下的默认聚焦动作会晚于卸载发生；下一帧再归还一次
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc 关闭与 Tab 焦点圈闭（捕获阶段，避免同时触发画布快捷键）；输入框内保留原生 Enter/文本编辑
  useEffect(() => {
    const onKeyDown = (e) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onClose?.();
        return;
      }
      if (e.key === 'Tab') {
        const dialogEl = dialogRef.current;
        if (!dialogEl) return;
        const focusables = Array.from(dialogEl.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
          (el) => el.getClientRects().length > 0,
        );
        if (!focusables.length) {
          e.preventDefault();
          dialogEl.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!dialogEl.contains(active) || !focusables.includes(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, busy]);

  const titleMap = { new: '新建方案', rename: '重命名方案', delete: '删除方案', deleteNode: '删除卡片', deleteNodes: '批量删除卡片', shutdown: '关闭服务' };
  const title = titleMap[dialog.type] || '提示';
  const isDelete = dialog.type === 'delete' || dialog.type === 'deleteNode' || dialog.type === 'deleteNodes';
  const trimmed = value.replace(/\s+/g, ' ').trim();

  function requestClose() {
    if (busy) return;
    onClose?.();
  }

  function submit() {
    if (busy) return;
    if (composingRef.current || composing) return;
    if (isShutdown) {
      onConfirmShutdown?.();
      return;
    }
    if (isDelete) {
      onConfirmDelete?.();
      return;
    }
    if (!trimmed) return;
    if (dialog.type === 'new') onConfirmNew?.(trimmed);
    else if (dialog.type === 'rename') onConfirmRename?.(trimmed);
  }

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog dialog-app"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        aria-describedby="app-dialog-desc"
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <h2 id="app-dialog-title" className="dialog-title">
          {title}
        </h2>
        {dialog.type === 'new' && (
          <p id="app-dialog-desc" className="dialog-desc">
            新建一份空白方案，随后可在画布中添加卡片、连线与标签。
          </p>
        )}
        {dialog.type === 'rename' && (
          <p id="app-dialog-desc" className="dialog-desc">
            修改当前方案名称，保存后会同步写入对应的 .arch.md 文件标题。
          </p>
        )}
        {dialog.type === 'delete' && (
          <p id="app-dialog-desc" className="dialog-desc">
            确定删除方案「<strong className="dialog-strong">{dialog.title || '未命名方案'}</strong>」吗？
            删除前会自动备份到 .backup 目录，可手动恢复。
            {dialog.onlyBoard ? '这是最后一份方案，删除后会自动新建一份空白方案「新方案」并选中。' : ''}
          </p>
        )}
        {dialog.type === 'deleteNode' && (
          <p id="app-dialog-desc" className="dialog-desc">
            确定删除卡片「<strong className="dialog-strong">{dialog.title || '未命名节点'}</strong>」吗？
            节点 <strong className="dialog-strong">{dialog.nodeId}</strong>，相连连线{' '}
            <strong className="dialog-strong">{dialog.edgeCount ?? 0} 条</strong>会一并删除。
            确认后可用 ⌘Z 撤销恢复。
          </p>
        )}
        {dialog.type === 'deleteNodes' && (
          <p id="app-dialog-desc" className="dialog-desc">
            确定删除选中的 <strong className="dialog-strong">{dialog.count ?? 0} 张卡片</strong>吗？
            相关连线 <strong className="dialog-strong">{dialog.edgeCount ?? 0} 条</strong>会一并删除。
            确认后可用 ⌘Z 一步撤销恢复全部卡片、连线与坐标。
          </p>
        )}
        {isShutdown && (
          <p id="app-dialog-desc" className="dialog-desc">
            将先保存当前方案中尚未落盘的修改，随后关闭此页面并退出后台服务。下次使用时，双击「架构画板」图标即可重新启动。
          </p>
        )}
        {!isDelete && !isShutdown && (
          <label className="dialog-field">
            <span className="dialog-label">{dialog.type === 'new' ? '方案名称' : '新名称'}</span>
            <input
              ref={inputRef}
              className="insp-input dialog-input"
              type="text"
              aria-label={dialog.type === 'new' ? '方案名称' : '新名称'}
              value={value}
              placeholder="请输入方案名称"
              onChange={(e) => setValue(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
                setComposing(true);
              }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                setComposing(false);
                setValue(e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (isImeComposing(e) || composingRef.current) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  submit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  onClose?.();
                }
              }}
            />
          </label>
        )}
        <div className="dialog-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={requestClose} disabled={busy}>
            取消
          </button>
          {isShutdown ? (
            <button type="button" className="btn btn-danger" onClick={submit} disabled={busy}>
              {busy ? '正在关闭…' : '关闭服务'}
            </button>
          ) : isDelete ? (
            <button type="button" className="btn btn-danger" onClick={onConfirmDelete}>
              确认删除
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={submit} disabled={!trimmed}>
              确定
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
