import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, useEdges, useReactFlow } from '@xyflow/react';
import { isImeComposing } from '../utils/dom.js';
import { useHoveredEdgeId, setHoveredEdgeId, clearHoveredEdgeId } from '../utils/edgeHover.js';
import { computeEdgeGeometry, computeEdgeArrowGeometry, findNearestT, bendFromPointer, clampGrabT } from '../utils/edgeGeometry.js';

const DRAG_THRESHOLD = 4; // 屏幕像素：移动不足阈值仍算点击（进入标签编辑）

/**
 * 自定义连线：克制贝塞尔曲线（可拖线身掰弯） + 主路径定向微流光 + 汇合去重胶囊 + 全局自动避让落位 + 浮层内联编辑。
 * - 手动弯折：按住线身拖动（超过 4px 阈值才进入掰弯）→ 曲线朝指针弯曲，两端仍锚在原节点；
 *   松开后由 store 写入 edgeBends 并持久化；双击线身可复位（由 Canvas 的 onEdgeDoubleClick 处理）。
 * - 关系标签的落点由 Canvas 全局求解后经 data.placement 下发（保证所有标签两两不重叠）；
 *   本组件只负责按落位渲染胶囊、引导线，并把 DOM 实测尺寸回传给 Canvas。
 * - 完整保留 Enter 提交 / Esc 取消 / 失焦提交 / 中文输入法防护与冒泡拦截契约。
 */
export default function ArchEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data = {},
}) {
  const {
    label = '',
    isSelected = false,
    isEditing = false,
    onCommitLabel,
    onCancelEdit,
    onStartEdit,
    bend = null,
    direction = 'forward',
    pillMeta = null,
    placement = null,
    isPanMode = false,
    onBendStart,
    onBendPreview,
    onBendEnd,
    onBendCancel,
    onResetBend,
    onPillSize,
  } = data;
  const allEdges = useEdges();
  const { screenToFlowPosition } = useReactFlow();

  const bendDx = bend && Number.isFinite(bend.dx) ? bend.dx : 0;
  const bendDy = bend && Number.isFinite(bend.dy) ? bend.dy : 0;
  const geom = useMemo(
    () =>
      computeEdgeGeometry({
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
        bend: bendDx || bendDy ? { dx: bendDx, dy: bendDy } : null,
      }),
    [sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, bendDx, bendDy],
  );
  const edgePath = geom.path;
  const edgeDir = direction === 'both' || direction === 'none' ? direction : 'forward';
  const arrowGeom = useMemo(() => computeEdgeArrowGeometry(geom, edgeDir), [geom, edgeDir]);
  const trimmedPath = arrowGeom.trimmedPath || edgePath;
  const anchorX = geom.centerX;
  const anchorY = geom.centerY;

  const [draft, setDraft] = useState(label || '');
  const composingRef = useRef(false);
  const inputRef = useRef(null);
  const pillRef = useRef(null);
  const hoveredEdgeId = useHoveredEdgeId();

  // 拖线身掰弯的指针状态（不触发渲染，避免拖动时反复 setState）
  const dragRef = useRef(null);
  const suppressClickRef = useRef(false);
  const clickTimerRef = useRef(null);
  const [isBending, setIsBending] = useState(false);
  const geomRef = useRef(geom);
  geomRef.current = geom;

  // 卸载时清掉未触发的单击定时器
  useEffect(
    () => () => {
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
    },
    [],
  );

  // 边被移除 / 换板时，别把共享悬停状态留在一条已不存在的边上
  useEffect(() => () => clearHoveredEdgeId(id), [id]);

  useEffect(() => {
    if (!isEditing) return;
    setDraft(label || '');
    const raf = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isEditing, label]);

  function commit() {
    if (!isEditing) return;
    onCommitLabel?.(id, draft);
  }

  function cancel() {
    if (!isEditing) return;
    onCancelEdit?.(id);
  }

  function onKeyDown(e) {
    e.stopPropagation();
    if (isImeComposing(e) || composingRef.current) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  }

  function onBlur() {
    if (composingRef.current) return;
    commit();
  }

  // 同目标且同关系标签的多条汇合边：用于悬停联动（悬停同组任一连线/共用胶囊，整组一起高亮）
  const cleanLabel = String(label || '').trim();
  const siblings =
    cleanLabel && target && Array.isArray(allEdges)
      ? allEdges.filter(
          (edge) => edge && edge.target === target && String(edge.data?.label || '').trim() === cleanLabel,
        )
      : [];

  // 悬停联动：悬停本边、同组共用胶囊的任一条边，或它们共用的标签胶囊 → 整组连线与标签一起进入高亮态
  const isHoverLinked =
    hoveredEdgeId != null &&
    (hoveredEdgeId === id || siblings.some((edge) => edge.id === hoveredEdgeId));

  const groupCount = pillMeta?.groupCount || 1;
  const shouldShowPill = Boolean(pillMeta ? pillMeta.showPill : (label || isSelected) && !isEditing);
  const pillKey = pillMeta?.pillKey || `edge:${id}`;

  // 全局避让落位（流坐标）；极端情况下（节点坐标缺失）退回曲线中点
  const placementX = placement && Number.isFinite(placement.x) ? placement.x : anchorX;
  const placementY = placement && Number.isFinite(placement.y) ? placement.y : anchorY;
  const leaderDist = Math.hypot(placementX - anchorX, placementY - anchorY);
  const displaced = Boolean(placement && placement.shifted);
  const showLeader = shouldShowPill && !isEditing && displaced && leaderDist > 14;

  // 胶囊 DOM 实测尺寸回传（offsetWidth/offsetHeight 是未缩放的布局尺寸 = 流坐标尺寸）
  const onPillSizeRef = useRef(onPillSize);
  onPillSizeRef.current = onPillSize;
  useEffect(() => {
    if (!shouldShowPill) return undefined;
    const el = pillRef.current;
    if (!el) return undefined;
    const report = () => {
      if (!el.isConnected) return;
      onPillSizeRef.current?.(pillKey, el.offsetWidth, el.offsetHeight);
    };
    report();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(report);
      ro.observe(el);
    }
    return () => {
      if (ro) ro.disconnect();
    };
  }, [shouldShowPill, pillKey, label, groupCount, isEditing]);

  // ---------- 线身拖动掰弯 ----------
  function handleBendPointerDown(e) {
    if (isPanMode || isEditing) return;
    if (e.button != null && e.button !== 0) return;
    if (e.pointerType === 'touch') return; // 触摸留给画布滚动/点选，鼠标与手写笔才掰弯
    const g = geomRef.current;
    let flow;
    try {
      flow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    } catch {
      return;
    }
    const t = clampGrabT(findNearestT(g, flow.x, flow.y));
    e.stopPropagation();
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
      t,
      el: e.currentTarget,
    };
    suppressClickRef.current = false;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* 捕获不可用时仍可在元素内移动拖动 */
    }
  }

  function handleBendPointerMove(e) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) < DRAG_THRESHOLD) return;
      d.moved = true;
      setIsBending(true);
      clearHoveredEdgeId(id);
      onBendStart?.(id);
    }
    e.preventDefault();
    e.stopPropagation();
    let flow;
    try {
      flow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    } catch {
      return;
    }
    const nextBend = bendFromPointer({
      sourceX,
      sourceY,
      targetX,
      targetY,
      sourcePosition,
      targetPosition,
      t: d.t,
      x: flow.x,
      y: flow.y,
    });
    onBendPreview?.(id, nextBend);
  }

  function finishBendDrag(e, cancelled) {
    const d = dragRef.current;
    if (!d) return;
    if (e && e.pointerId != null && d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      if (d.el?.hasPointerCapture?.(d.pointerId)) d.el.releasePointerCapture(d.pointerId);
    } catch {
      /* 忽略释放异常 */
    }
    if (!d.moved) return;
    if (e) e.stopPropagation();
    setIsBending(false);
    if (cancelled) {
      onBendCancel?.(id);
      return;
    }
    onBendEnd?.(id);
    // 松手后紧接着的 click 不应把连线带进编辑态
    suppressClickRef.current = true;
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  }

  function handleBendPointerUp(e) {
    finishBendDrag(e, false);
  }

  function handleBendPointerCancel(e) {
    finishBendDrag(e, true);
  }

  function handleBendLostPointerCapture(e) {
    if (!dragRef.current) return;
    finishBendDrag(e, false);
  }

  // 线身单击：未弯折的连线立即进入标签编辑；已弯折的连线稍等一个双击判定窗（320ms）再进入，
  // 若期间发生双击则由 handleHandleDoubleClick 取消定时并复位走线，避免编辑框抢走第二下点击。
  function handleHandleClick(e) {
    if (isPanMode) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.stopPropagation();
    const bent = Boolean(bendDx || bendDy);
    if (!bent) {
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      onStartEdit?.(id);
      return;
    }
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      onStartEdit?.(id);
    }, 320);
  }

  // 线身双击：已手动掰弯的连线 → 复位走线；未弯折的连线 → 照常打开标签编辑
  function handleHandleDoubleClick(e) {
    if (isPanMode) return;
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    e.stopPropagation();
    if (bendDx || bendDy) {
      clearHoveredEdgeId(id);
      onResetBend?.(id);
    } else {
      onStartEdit?.(id);
    }
  }

  return (
    <>
      <BaseEdge
        id={id}
        path={trimmedPath}
        interactionWidth={0}
        className={`arch-edge-path direction-${edgeDir} ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()}
      />
      {edgeDir !== 'none' && (
        <path
          d={trimmedPath}
          className={`arch-edge-flow direction-${edgeDir} ${cleanLabel ? 'is-primary' : ''} ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()}
          aria-hidden="true"
        />
      )}
      {arrowGeom.arrows.map((arrow) => (
        <path
          key={arrow.end}
          d={arrow.d}
          className={`arch-edge-arrow direction-${edgeDir} ${arrow.end === 'source' ? 'is-source' : 'is-target'} ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()}
          aria-hidden="true"
        />
      ))}
      {showLeader && (
        <g className={`arch-edge-leader ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()} aria-hidden="true">
          <line x1={anchorX} y1={anchorY} x2={placementX} y2={placementY} />
          <circle cx={anchorX} cy={anchorY} r="2.4" />
        </g>
      )}
      {/* 线身抓取带：按住拖动可掰弯走线；未拖动时点击照常冒泡进编辑 */}
      <path
        d={trimmedPath}
        data-edge-handle={id}
        className={`arch-edge-handle nodrag nopan${isBending ? ' is-bending' : ''}`}
        fill="none"
        stroke="transparent"
        strokeWidth={26}
        pointerEvents="stroke"
        onPointerDown={handleBendPointerDown}
        onPointerMove={handleBendPointerMove}
        onPointerUp={handleBendPointerUp}
        onPointerCancel={handleBendPointerCancel}
        onLostPointerCapture={handleBendLostPointerCapture}
        onClick={handleHandleClick}
        onDoubleClick={handleHandleDoubleClick}
      />
      {isEditing ? (
        <EdgeLabelRenderer>
          <div
            className="edge-label-editor nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${placementX}px, ${placementY}px)` }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <input
              ref={inputRef}
              className="edge-label-input nodrag nowheel nopan"
              type="text"
              value={draft}
              placeholder="输入关系标签，如：证据汇合"
              aria-label="编辑连线关系标签"
              onChange={(e) => setDraft(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                setDraft(e.currentTarget.value);
              }}
              onKeyDown={onKeyDown}
              onBlur={onBlur}
            />
          </div>
        </EdgeLabelRenderer>
      ) : (
        shouldShowPill && (
          <EdgeLabelRenderer>
            <button
              ref={pillRef}
              type="button"
              data-edge-id={id}
              data-pill-key={pillKey}
              className={`edge-label-pill nodrag nopan ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''} ${label ? '' : 'is-empty'} ${groupCount > 1 ? 'is-merged' : ''} ${displaced ? 'is-offset' : ''}`.trim()}
              style={{ transform: `translate(-50%, -50%) translate(${placementX}px, ${placementY}px)` }}
              title={
                label
                  ? groupCount > 1
                    ? `关系标签：${label}（${groupCount} 条汇合连线共用，点击编辑）`
                    : `关系标签：${label}（点击编辑）`
                  : '点击添加关系标签'
              }
              onPointerEnter={(e) => {
                if (e.pointerType === 'touch') return;
                setHoveredEdgeId(id);
              }}
              onPointerLeave={(e) => {
                if (e.pointerType === 'touch') return;
                clearHoveredEdgeId(id);
              }}
              onPointerMove={(e) => {
                if (e.pointerType === 'touch') return;
                if (isPanMode && e.buttons) return;
                setHoveredEdgeId(id);
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (isPanMode) return;
                clearHoveredEdgeId(id);
                onStartEdit?.(id);
              }}
              onDoubleClick={(e) => {
                if (isPanMode) return;
                e.stopPropagation();
              }}
              onMouseDown={(e) => {
                if (isPanMode) return;
                e.stopPropagation();
              }}
            >
              <span className="edge-label-text">{label || '添加关系标签'}</span>
              {groupCount > 1 && <span className="edge-label-count">{groupCount} 路</span>}
            </button>
          </EdgeLabelRenderer>
        )
      )}
    </>
  );
}
