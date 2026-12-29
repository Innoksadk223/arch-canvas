import React, { useEffect, useRef, useState } from 'react';
import { BackgroundIcon, CheckIcon } from './Icons.jsx';
import useAnchoredPopover from '../hooks/useAnchoredPopover.js';
import {
  CANVAS_BG_MODES,
  getCanvasBgConfig,
  setCanvasBg,
  useCanvasBg,
} from '../utils/canvasBackground.js';

/** 与画布同构的底纹缩略图：直接用主题 token 绘制，切主题时自动跟随 */
function BackgroundThumb({ modeKey }) {
  const cfg = getCanvasBgConfig(modeKey);
  const patternId = `bg-thumb-pattern-${cfg.key}`;
  const tile = cfg.key === 'grid' ? 8 : cfg.key === 'cross' ? 14 : 10;
  let tileShape = null;
  if (cfg.key === 'dots') {
    tileShape = <circle cx="5" cy="5" r="1.05" fill="var(--bg-dot)" />;
  } else if (cfg.key === 'grid') {
    tileShape = <path d="M4 0V8M0 4H8" fill="none" stroke="var(--bg-grid)" strokeWidth="0.75" />;
  } else if (cfg.key === 'cross') {
    tileShape = (
      <path d="M7 4.4v5.2M4.4 7h5.2" fill="none" stroke="var(--bg-cross)" strokeWidth="1" strokeLinecap="round" />
    );
  }
  return (
    <span className={`bg-thumb bg-thumb--${cfg.key}`} aria-hidden="true">
      <svg viewBox="0 0 84 48" preserveAspectRatio="none" focusable="false">
        <rect width="84" height="48" fill="var(--bg-canvas)" />
        {tileShape && (
          <>
            <defs>
              <pattern id={patternId} width={tile} height={tile} patternUnits="userSpaceOnUse">
                {tileShape}
              </pattern>
            </defs>
            <rect width="84" height="48" fill={`url(#${patternId})`} />
          </>
        )}
      </svg>
    </span>
  );
}

/**
 * 外观入口（顶栏右侧图标按钮 + 按需弹出面板）：收纳四种画布底纹，缩略预览、明确命名、本地记忆。
 * 写入本地存储失败时保持原底纹不变，并在面板内给出回滚提示。
 */
export default function AppearancePopover() {
  const activeMode = useCanvasBg();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const errorTimerRef = useRef(null);
  const { nativePopover, position, toggle } = useAnchoredPopover({
    triggerRef,
    panelRef,
    open,
    setOpen,
    width: 316,
    align: 'end',
  });

  useEffect(
    () => () => {
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    },
    [],
  );

  function chooseBg(key) {
    const result = setCanvasBg(key);
    if (!result.ok) {
      setError(result.message || '背景偏好未能保存，已恢复原来的背景');
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
      errorTimerRef.current = setTimeout(() => setError(''), 3600);
      return;
    }
    setError('');
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`ai-btn ai-icon-btn appearance-btn${open ? ' is-active' : ''}`.trim()}
        aria-label="画布背景"
        aria-expanded={open}
        aria-controls="canvas-bg-popover"
        title="画布背景"
        {...(nativePopover ? { popovertarget: 'canvas-bg-popover' } : {})}
        onClick={toggle}
      >
        <BackgroundIcon size={15} />
      </button>
      <div
        id="canvas-bg-popover"
        ref={panelRef}
        className={`appearance-popover${open ? ' is-open' : ''}`.trim()}
        popover="auto"
        role="region"
        aria-label="画布背景"
      >
        <div className="appearance-head">
          <span className="appearance-title">画布背景</span>
          <span className="appearance-note">只换画布底纹，本地记住选择</span>
        </div>
        <div className="bg-options" role="group" aria-label="背景样式">
          {CANVAS_BG_MODES.map((mode) => {
            const active = activeMode === mode.key;
            return (
              <button
                key={mode.key}
                type="button"
                className={`bg-option${active ? ' is-active' : ''}`.trim()}
                aria-pressed={active}
                title={mode.hint}
                onClick={() => chooseBg(mode.key)}
              >
                <BackgroundThumb modeKey={mode.key} />
                <span className="bg-option-meta">
                  <span className="bg-option-name">{mode.label}</span>
                  <span className="bg-option-hint">{mode.hint}</span>
                </span>
                <span className="bg-option-check" aria-hidden="true">
                  {active && <CheckIcon size={12} />}
                </span>
              </button>
            );
          })}
        </div>
        {error && (
          <p className="appearance-error" role="status">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
