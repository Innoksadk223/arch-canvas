import React from 'react';
import { CheckIcon, InfoIcon, WarnIcon, SyncIcon, CloseIcon } from './Icons.jsx';

const KIND_ICON = {
  success: <CheckIcon size={15} />,
  info: <InfoIcon size={15} />,
  warning: <WarnIcon size={15} />,
  error: <WarnIcon size={15} />,
  sync: <SyncIcon size={15} />,
};

/** 底部居中的轻提示堆栈（常驻无障碍 live region 容器，避免读屏漏报；错误态/成功态/外部同步态各自具备清晰视觉气味） */
export default function Toast({ toasts, onDismiss }) {
  const list = Array.isArray(toasts) ? toasts : [];
  return (
    <div
      className="toast-stack"
      role="status"
      aria-live="polite"
      aria-atomic="false"
      aria-label="系统提示"
    >
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind || 'info'}`}>
          <span className="toast-icon" aria-hidden="true">
            {KIND_ICON[t.kind] || KIND_ICON.info}
          </span>
          <span className="toast-text">{t.text}</span>
          <button
            type="button"
            className="toast-close"
            aria-label="关闭提示"
            title="关闭提示"
            onClick={() => onDismiss?.(t.id)}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
