import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyText } from '../utils/dom.js';
import { useDialogOpenFocus, useFocusTrapKeydown } from '../hooks/useDialogFocus.js';
import { CheckIcon, CloseIcon, CopyIcon, InfoIcon } from './Icons.jsx';

const COPY_RESET_MS = 1600;

function buildExamples(titleText) {
  return [
    {
      key: 'new',
      label: '新建方案',
      text: '请帮我在架构画板里新建一个方案，用来梳理我的研究计划：先分三路并行推进（文献梳理、数据整理、访谈调研），再把三路结果汇合到一张综合判断卡，最后形成论文提纲；卡片之间用连线标清顺序与汇合关系。',
    },
    {
      key: 'modify',
      label: '修改当前方案',
      text: `请帮我修改架构画板里的《${titleText}》：把其中「文献综述」这一步拆成三路并行（理论梳理、方法复盘、案例对照），三路完成后再汇合接回原来的后续步骤；其余节点和连线都别动，改完告诉我改了哪里。`,
    },
    {
      key: 'compare',
      label: '多方案对比',
      text: `请把架构画板里的《${titleText}》复制为对比方案 B，在对比方案 B 里只改动「结论推导」这一段，原方案保留不动，方便我对比两版方案的差异。`,
    },
  ];
}

/**
 * 全中文 AI 用法帮助面板（Portal 挂到 body）：
 * - 3 条可一键复制的示例指令（新建方案 / 修改当前方案 / 多方案对比）
 * - 复制采用乐观反馈：点击立即显示「已复制」，约 1.6 秒后复原；失败立即回滚并给出中文错误
 * - Esc / 点遮罩 / 关闭按钮关闭；打开时聚焦首个「复制」按钮，Tab 焦点圈闭，关闭后焦点还原
 * - 捕获阶段拦截画布全局快捷键（撤销/重做/删除等），不拦截 Enter/Space/Tab
 */
export default function AiHelpDialog({ open, title, onClose }) {
  const [copiedKey, setCopiedKey] = useState('');
  const [copyError, setCopyError] = useState('');
  const dialogRef = useRef(null);
  const firstCopyRef = useRef(null);
  const copyTimerRef = useRef(null);

  const safeTitle = String(title ?? '').trim() || '当前方案';
  const examples = buildExamples(safeTitle);

  // 打开时重置复制状态并聚焦首个复制按钮；关闭时清理计时器并恢复焦点
  useDialogOpenFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: firstCopyRef,
    onOpen: () => {
      setCopiedKey('');
      setCopyError('');
    },
    onCleanup: () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    },
  });

  // Esc 关闭、Tab 焦点圈闭与画布全局快捷键拦截（捕获阶段，参考 ExportDialog）
  useFocusTrapKeydown({ active: open, containerRef: dialogRef, onEscape: onClose, blockShortcuts: true });

  async function handleCopy(example, trigger) {
    if (!example) return;
    setCopyError('');
    setCopiedKey(example.key);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedKey('');
    }, COPY_RESET_MS);

    let ok = false;
    try {
      ok = await copyText(example.text);
    } catch {
      ok = false;
    }
    // copyText 降级路径会临时创建并移除隐藏文本域，导致焦点掉到 BODY；若焦点已不在面板内则还给刚点击的复制按钮
    const dialogEl = dialogRef.current;
    if (trigger && trigger.isConnected && dialogEl && dialogEl.contains(trigger) && !dialogEl.contains(document.activeElement)) {
      try {
        trigger.focus();
      } catch {
        /* 忽略焦点恢复失败 */
      }
    }
    if (!ok) {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setCopiedKey('');
      setCopyError('复制失败，请手动选中指令文本后复制');
    }
  }

  if (!open) return null;
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="dialog-backdrop ai-help-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog ai-help-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-help-title"
        aria-describedby="ai-help-desc"
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="ai-help-head">
          <div className="ai-help-head-text">
            <span className="ai-help-kicker" aria-hidden="true">
              <InfoIcon size={15} />
            </span>
            <div className="ai-help-heading">
              <h2 id="ai-help-title" className="dialog-title">
                让 AI 帮你改这张图
              </h2>
              <p id="ai-help-desc" className="dialog-desc">
                把下面的示例指令复制发给 AI：它会直接读写当前方案，改完后画板会自动更新。
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn ai-help-close"
            aria-label="关闭 AI 用法面板"
            title="关闭 AI 用法面板"
            onClick={() => onClose?.()}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="ai-help-list" role="group" aria-label="AI 示例指令">
          {examples.map((example, index) => {
            const copied = copiedKey === example.key;
            return (
              <section key={example.key} className="ai-help-card" aria-label={example.label}>
                <div className="ai-help-card-head">
                  <span className="ai-help-tag">{example.label}</span>
                  <button
                    ref={index === 0 ? firstCopyRef : null}
                    type="button"
                    className={`ai-help-copy ${copied ? 'is-copied' : ''}`.trim()}
                    aria-label={copied ? `已复制${example.label}指令` : `复制${example.label}指令`}
                    onClick={(e) => handleCopy(example, e.currentTarget)}
                  >
                    {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copied ? '已复制' : '复制'}</span>
                  </button>
                </div>
                <p className="ai-help-text">{example.text}</p>
              </section>
            );
          })}
        </div>

        {copyError && (
          <p className="ai-help-error" role="alert">
            {copyError}
          </p>
        )}

        <p className="ai-help-foot">
          手动改过画板后对 AI 说「我改过架构画板里的《{safeTitle}》了，先重读再继续」。
        </p>
      </div>
    </div>,
    document.body,
  );
}
