import React, { useRef } from 'react';
import { useReactFlow, useViewport } from '@xyflow/react';
import { FIT_PADDING } from '../utils/viewport.js';
import useSlidingPill from '../hooks/useSlidingPill.js';
import {
  clearLocalFocus,
  requestLocalFocus,
  toggleMinimapOpen,
  useLocalFocus,
  useMinimapOpen,
} from '../utils/navView.js';
import {
  TidyIcon,
  LayoutLRIcon,
  LayoutTBIcon,
  UndoIcon,
  RedoIcon,
  PlusIcon,
  MinusIcon,
  FitIcon,
  PointerIcon,
  MarqueeIcon,
  HandIcon,
  FocusIcon,
  MiniMapIcon,
} from './Icons.jsx';

/** 底部悬浮工具条：选取/移动模式分段器、一键整理、自动排版（左→右 / 上→下）、撤销重做、增卡、缩放与适应画面 */
export default function BottomDock({ store }) {
  const {
    layoutDir,
    autoLayout,
    tidyLayout,
    canUndo,
    canRedo,
    undo,
    redo,
    addBoardNode,
    doc,
    zoomIn,
    zoomOut,
    canvasMode,
    spacePanning,
    effectiveMode,
    setCanvasMode,
    selection,
  } = store;
  const rf = useReactFlow();
  const { zoom } = useViewport();
  const localFocus = useLocalFocus();
  const minimapOpen = useMinimapOpen();
  const singleNodeId =
    selection?.type === 'node' && doc.nodes.some((n) => n.id === selection.id) ? selection.id : null;
  const isFocusCenter = Boolean(localFocus && singleNodeId && localFocus.centerId === singleNodeId);
  const barRef = useRef(null);
  const modeRef = useRef(null);
  // 按住空格期间 effectiveMode 实时变为 pan，胶囊跟着滑到「移动」，松开后滑回；三态：选取 / 框选 / 移动
  const activeMode =
    effectiveMode === 'pan' || effectiveMode === 'marquee' || effectiveMode === 'select'
      ? effectiveMode
      : spacePanning
        ? 'pan'
        : canvasMode === 'pan'
          ? 'pan'
          : canvasMode === 'marquee'
            ? 'marquee'
            : 'select';
  const modePill = useSlidingPill(modeRef, activeMode, activeMode);
  const hasCards = doc.nodes.length > 0;
  const disabled = !doc.id;

  function handleFit() {
    if (!hasCards) {
      rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 220 });
      return;
    }
    rf.fitView({ padding: FIT_PADDING, duration: 280 });
  }

  // WAI-ARIA Toolbar 方向键在工具栏控件间循环切换（当浏览器尚无原生 focusgroup 时生效）
  function handleToolbarKeyDown(e) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const bar = barRef.current;
    if (!bar) return;
    const buttons = Array.from(bar.querySelectorAll('button:not(:disabled)'));
    if (!buttons.length) return;
    const idx = buttons.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = buttons.length - 1;
    buttons[nextIdx]?.focus();
  }

  const zoomPct = Math.round((Number.isFinite(zoom) ? zoom : 1) * 100);

  return (
    <div
      ref={barRef}
      className="bottom-dock"
      role="toolbar"
      aria-label="画布工具栏"
      aria-orientation="horizontal"
      onKeyDown={handleToolbarKeyDown}
    >
      <div className="dock-group" role="group" aria-label="画布模式">
        <div
          ref={modeRef}
          className="mode-segmented"
          data-mode={activeMode}
          data-space-panning={spacePanning ? 'true' : undefined}
        >
          {modePill.ready && (
            <span
              className="sliding-pill mode-sliding-pill"
              aria-hidden="true"
              style={{
                width: `${modePill.width}px`,
                transform: `translate3d(${modePill.left}px, 0, 0)`,
              }}
            />
          )}
          <button
            type="button"
            data-mode="select"
            data-pill-active={activeMode === 'select' ? 'true' : undefined}
            className={`mode-btn${activeMode === 'select' ? ' is-active' : ''}`.trim()}
            aria-pressed={activeMode === 'select'}
            aria-label="选取模式（V）"
            title="选取模式（V）：点选、拖拽与编辑卡片；Shift+拖空白可拉框；Shift/Cmd+点可加选"
            onClick={() => setCanvasMode('select')}
          >
            <PointerIcon size={15} />
          </button>
          <button
            type="button"
            data-mode="marquee"
            data-pill-active={activeMode === 'marquee' ? 'true' : undefined}
            className={`mode-btn${activeMode === 'marquee' ? ' is-active' : ''}`.trim()}
            aria-pressed={activeMode === 'marquee'}
            aria-label="框选模式（M 或 S）"
            title="框选模式（M / S）：空白处直接拖拽拉出多选框，松手选中整批卡片"
            onClick={() => setCanvasMode('marquee')}
          >
            <MarqueeIcon size={15} />
          </button>
          <button
            type="button"
            data-mode="pan"
            data-pill-active={activeMode === 'pan' ? 'true' : undefined}
            className={`mode-btn${activeMode === 'pan' ? ' is-active' : ''}`.trim()}
            aria-pressed={activeMode === 'pan'}
            aria-label="移动模式（H / 按住空格）"
            title="移动模式（H 或按住空格）：任意位置拖拽平移画布，不会误移卡片"
            onClick={() => setCanvasMode('pan')}
          >
            <HandIcon size={15} />
          </button>
        </div>
      </div>

      <span className="dock-divider" role="separator" aria-orientation="vertical" />

      <div className="dock-group" role="group" aria-label="一键自动排版">
        <button
          type="button"
          className="dock-btn dock-btn-tidy"
          disabled={disabled}
          title="一键整理"
          aria-label="一键整理"
          onClick={() => tidyLayout()}
        >
          <TidyIcon size={16} />
        </button>
        <button
          type="button"
          className={`dock-btn dock-btn-text ${layoutDir === 'LR' ? 'is-active' : ''}`.trim()}
          aria-pressed={layoutDir === 'LR'}
          disabled={disabled || !hasCards}
          title="一键自动排版：从左到右分层（串联向右推进，并联上下分叉、汇合）"
          onClick={() => autoLayout('LR')}
        >
          <LayoutLRIcon size={16} />
          <span>左 → 右</span>
        </button>
        <button
          type="button"
          className={`dock-btn dock-btn-text ${layoutDir === 'TB' ? 'is-active' : ''}`.trim()}
          aria-pressed={layoutDir === 'TB'}
          disabled={disabled || !hasCards}
          title="一键自动排版：从上到下分层（串联向下推进，并联左右分叉、汇合）"
          onClick={() => autoLayout('TB')}
        >
          <LayoutTBIcon size={16} />
          <span>上 → 下</span>
        </button>
      </div>

      <span className="dock-divider" role="separator" aria-orientation="vertical" />

      <div className="dock-group" role="group" aria-label="撤销与重做">
        <button
          type="button"
          className="dock-btn"
          disabled={disabled || !canUndo}
          title="撤销（⌘Z / Ctrl+Z）"
          aria-label="撤销"
          onClick={() => undo()}
        >
          <UndoIcon size={16} />
        </button>
        <button
          type="button"
          className="dock-btn"
          disabled={disabled || !canRedo}
          title="重做（⇧⌘Z / Ctrl+Shift+Z）"
          aria-label="重做"
          onClick={() => redo()}
        >
          <RedoIcon size={16} />
        </button>
      </div>

      <span className="dock-divider" role="separator" aria-orientation="vertical" />

      <div className="dock-group" role="group" aria-label="新增卡片">
        <button
          type="button"
          className="dock-btn dock-btn-text dock-btn-add"
          disabled={disabled}
          title="在当前视野中央新增一张卡片"
          onClick={() => addBoardNode()}
        >
          <PlusIcon size={15} />
          <span>新增卡片</span>
        </button>
      </div>

      <span className="dock-divider" role="separator" aria-orientation="vertical" />

      <div className="dock-group" role="group" aria-label="局部聚焦">
        <button
          type="button"
          className={`dock-btn dock-btn-text dock-btn-focus${isFocusCenter ? ' is-active' : ''}`.trim()}
          disabled={!singleNodeId}
          aria-pressed={isFocusCenter}
          aria-label={isFocusCenter ? '退出局部聚焦' : '聚焦所选卡片的上下游'}
          title={
            isFocusCenter
              ? '退出局部聚焦，恢复全图（Esc）'
              : singleNodeId
                ? '只聚焦这张卡片的上游/下游/无向关联，其余退后（点击其他卡片可继续切换中心）'
                : '先单选一张卡片，再聚焦它的上下游'
          }
          onClick={() => {
            if (!singleNodeId) return;
            if (isFocusCenter) clearLocalFocus();
            else requestLocalFocus(doc, singleNodeId);
          }}
        >
          <FocusIcon size={15} />
          <span>{isFocusCenter ? '退出聚焦' : '聚焦'}</span>
        </button>
      </div>

      <span className="dock-divider" role="separator" aria-orientation="vertical" />

      <div className="dock-group" role="group" aria-label="缩放与视角">
        <button
          type="button"
          className="dock-btn"
          disabled={disabled}
          title="缩小画布"
          aria-label="缩小画布"
          onClick={() => zoomOut()}
        >
          <MinusIcon size={15} />
        </button>
        <span className="zoom-readout" title="当前缩放比例" aria-live="off">
          {zoomPct}%
        </span>
        <button
          type="button"
          className="dock-btn"
          disabled={disabled}
          title="放大画布"
          aria-label="放大画布"
          onClick={() => zoomIn()}
        >
          <PlusIcon size={15} />
        </button>
        <button
          type="button"
          className="dock-btn"
          disabled={disabled || !hasCards}
          title="适应画面：把所有卡片收进视野"
          aria-label="适应画面"
          onClick={handleFit}
        >
          <FitIcon size={16} />
        </button>
        <button
          type="button"
          className={`dock-btn dock-btn-minimap${minimapOpen ? ' is-active' : ''}`.trim()}
          disabled={disabled}
          aria-expanded={minimapOpen}
          aria-pressed={minimapOpen}
          aria-controls="canvas-minimap"
          title={minimapOpen ? '收起缩略导航' : '展开缩略导航：查看画布全貌，可点击定位或拖拽平移'}
          aria-label={minimapOpen ? '收起缩略导航' : '展开缩略导航'}
          onClick={() => toggleMinimapOpen()}
        >
          <MiniMapIcon size={16} />
        </button>
      </div>
    </div>
  );
}
