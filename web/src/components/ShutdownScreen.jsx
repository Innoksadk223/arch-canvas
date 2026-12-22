import React, { useEffect, useRef } from 'react';
import { LogoIcon, PowerIcon } from './Icons.jsx';

/**
 * 后台服务已退出后的全屏告知页。
 * 浏览器通常不允许脚本关闭非脚本打开的标签页，因此调用 window.close() 被阻止时展示此页：
 * 明确告知服务已关闭、可以直接关页，以及下次如何重新启动（不再发起任何网络请求或重连提示）。
 */
export default function ShutdownScreen() {
  const panelRef = useRef(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      className="shutdown-screen"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shutdown-screen-title"
      aria-describedby="shutdown-screen-desc"
      tabIndex={-1}
      ref={panelRef}
    >
      <div className="shutdown-panel">
        <div className="shutdown-mark" aria-hidden="true">
          <LogoIcon size={26} />
          <span className="shutdown-mark-badge">
            <PowerIcon size={12} />
          </span>
        </div>
        <p className="shutdown-eyebrow">本地服务已停止</p>
        <h1 id="shutdown-screen-title" className="shutdown-title">
          架构画板服务已关闭
        </h1>
        <p id="shutdown-screen-desc" className="shutdown-desc">
          可以直接关闭此页面；下次双击「架构画板」图标重新启动。
        </p>
        <p className="shutdown-note">关闭前的修改已保存到方案文件，后台进程已退出。</p>
      </div>
    </div>
  );
}
