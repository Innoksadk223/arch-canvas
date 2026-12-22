import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { exportCanvasImage } from '../utils/exportImage.js';
import { CloseIcon, DownloadIcon, ImageIcon, VectorIcon, SpinnerIcon } from './Icons.jsx';

const FORMAT_LABEL = { png: 'PNG 高清图', svg: 'SVG 矢量图' };

/**
 * 全中文导出面板（通过 Portal 挂到 body，避免受顶栏层叠上下文影响）：
 * - 两张卡片：PNG 高清图（2×）与 SVG 矢量图（原生矢量）
 * - 导出中禁用全部按钮并显示转圈 + “正在导出…”，成功后轻提示并关闭，失败保留面板可重试
 * - Esc / 点遮罩关闭；打开时聚焦第一张卡片，Tab 焦点圈闭在面板内，关闭后把焦点还给触发按钮
 * - 捕获阶段拦截面板外 Enter/空格，避免焦点落到 body 时触发画布的新增并列/编辑连线快捷键；面板内保留原生按钮激活
 */
export default function ExportDialog({ open, store, onClose }) {
  const [busy, setBusy] = useState(null); // 'png' | 'svg' | null
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const pngRef = useRef(null);
  const previousFocusRef = useRef(null);
  const busyRef = useRef(false);

  const doc = store?.doc || {};
  const nodeCount = Array.isArray(doc.nodes) ? doc.nodes.length : 0;
  const canExport = Boolean(doc.id) && nodeCount > 0;

  // 打开时记住触发元素、重置状态并聚焦第一张卡片；关闭时恢复焦点
  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    busyRef.current = false;
    setBusy(null);
    setError('');
    const raf = requestAnimationFrame(() => {
      if (pngRef.current && !pngRef.current.disabled) pngRef.current.focus();
      else dialogRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        try {
          prev.focus();
        } catch {
          /* 忽略焦点恢复失败 */
        }
      }
    };
  }, [open]);

  // 导出中把焦点收进面板容器，失败后回到第一张卡片，保证键盘焦点不丢
  useEffect(() => {
    if (!open) return;
    if (busy) {
      dialogRef.current?.focus();
    } else if (error) {
      if (pngRef.current && !pngRef.current.disabled) pngRef.current.focus();
    }
  }, [open, busy, error]);

  // Esc 关闭（导出中忽略）、Tab 焦点圈闭；使用捕获阶段避免同时触发画布快捷键
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onClose?.();
        return;
      }
      if (e.key === 'Tab') {
        const dialogEl = dialogRef.current;
        if (!dialogEl) return;
        const focusables = Array.from(
          dialogEl.querySelectorAll(
            'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.getClientRects().length > 0);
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
        return;
      }
      // 焦点意外落到面板外（如点到非可聚焦说明文字后回到 BODY）时，拦住 Enter/空格，
      // 避免冒泡触发画布「新增并列卡片/编辑连线」等全局快捷键；面板内保留原生按钮激活与 Tab 焦点切换。
      const dialogEl = dialogRef.current;
      const insideDialog = Boolean(dialogEl && e.target instanceof Node && dialogEl.contains(e.target));
      if ((e.key === 'Enter' || e.key === ' ') && !insideDialog) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // 面板打开期间屏蔽画布全局快捷键（撤销/重做/删除等），避免改动背后的排版或卡片；
      // 不拦截面板内 Enter/空格原生按钮激活与 Tab 焦点切换。
      const mod = e.metaKey || e.ctrlKey;
      if (e.altKey || mod || e.key === 'Delete' || e.key === 'Backspace') {
        const key = String(e.key || '').toLowerCase();
        if (mod && !e.altKey && (key === 'z' || key === 'y')) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, busy, onClose]);

  async function runExport(format) {
    if (busyRef.current || busy) return;
    if (!doc.id || !nodeCount) {
      const msg = !doc.id ? '尚未载入方案，无法导出' : '当前画布没有卡片，无法导出';
      setError(msg);
      store?.pushToast?.('error', `导出失败：${msg}`);
      return;
    }
    busyRef.current = true;
    setBusy(format);
    setError('');
    try {
      const result = await exportCanvasImage({ format, fileName: doc.id });
      busyRef.current = false;
      setBusy(null);
      store?.pushToast?.('success', `已导出 ${result.filename}`);
      onClose?.();
    } catch (err) {
      const raw = err && typeof err.message === 'string' ? err.message : '';
      const msg = /[\u4e00-\u9fff]/.test(raw) ? raw : '生成图片失败，请重试';
      busyRef.current = false;
      setBusy(null);
      setError(msg);
      store?.pushToast?.('error', `导出失败：${msg}`);
    }
  }

  if (!open) return null;
  if (typeof document === 'undefined') return null;

  const busyLabel = busy ? `正在导出 ${FORMAT_LABEL[busy] || ''}…` : '';
  const titleText = doc.title || doc.id || '未命名方案';

  return createPortal(
    <div
      className="dialog-backdrop export-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        aria-describedby="export-dialog-desc"
        aria-busy={busy ? 'true' : undefined}
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="export-head">
          <div className="export-head-text">
            <h2 id="export-dialog-title" className="dialog-title">
              导出画布
            </h2>
            <p id="export-dialog-desc" className="dialog-desc">
              把当前方案「<strong className="dialog-strong">{titleText}</strong>」的整张画布保存为图片，包含全部卡片、连线与关系标签。
            </p>
          </div>
          <button
            type="button"
            className="icon-btn export-close"
            aria-label="关闭导出面板"
            title="关闭导出面板"
            disabled={Boolean(busy)}
            onClick={() => onClose?.()}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="export-options" role="group" aria-label="选择导出格式">
          <button
            ref={pngRef}
            type="button"
            className={`export-card ${busy === 'png' ? 'is-exporting' : ''}`.trim()}
            disabled={Boolean(busy) || !canExport}
            aria-busy={busy === 'png' ? 'true' : undefined}
            aria-label="导出为 PNG 高清图"
            onClick={() => runExport('png')}
          >
            <span className="export-card-icon" aria-hidden="true">
              <ImageIcon size={19} />
            </span>
            <span className="export-card-body">
              <span className="export-card-title">PNG 高清图</span>
              <span className="export-card-desc">2× 清晰度，适合贴入文稿与幻灯片</span>
            </span>
            <span className="export-card-action">
              {busy === 'png' ? (
                <>
                  <SpinnerIcon size={14} className="export-spinner" />
                  <span>正在导出…</span>
                </>
              ) : (
                <>
                  <DownloadIcon size={14} />
                  <span>导出</span>
                </>
              )}
            </span>
          </button>

          <button
            type="button"
            className={`export-card ${busy === 'svg' ? 'is-exporting' : ''}`.trim()}
            disabled={Boolean(busy) || !canExport}
            aria-busy={busy === 'svg' ? 'true' : undefined}
            aria-label="导出为 SVG 矢量图"
            onClick={() => runExport('svg')}
          >
            <span className="export-card-icon" aria-hidden="true">
              <VectorIcon size={19} />
            </span>
            <span className="export-card-body">
              <span className="export-card-title">SVG 矢量图</span>
              <span className="export-card-desc">纯矢量，文字与图形可无损放大</span>
            </span>
            <span className="export-card-action">
              {busy === 'svg' ? (
                <>
                  <SpinnerIcon size={14} className="export-spinner" />
                  <span>正在导出…</span>
                </>
              ) : (
                <>
                  <DownloadIcon size={14} />
                  <span>导出</span>
                </>
              )}
            </span>
          </button>
        </div>

        {error && (
          <p className="export-error" role="alert">
            导出失败：{error}。可以再点一次卡片重试。
          </p>
        )}

        <div className="export-foot">
          <span className="export-meta">
            {busy ? busyLabel : `共 ${nodeCount} 张卡片 · 导出整张画布（不受当前缩放影响）`}
          </span>
          <button type="button" className="btn btn-ghost btn-small" disabled={Boolean(busy)} onClick={() => onClose?.()}>
            取消
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
