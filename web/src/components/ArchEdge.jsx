import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, useEdges, useReactFlow } from '@xyflow/react';
import { isImeComposing } from '../utils/dom.js';
import { useHoveredEdgeId, setHoveredEdgeId, clearHoveredEdgeId } from '../utils/edgeHover.js';
import { computeEdgeGeometry, computeEdgeArrowGeometry, findNearestT, bendFromPointer, clampGrabT } from '../utils/edgeGeometry.js';
import {
  INK_PULSE_LEN,
  INK_PULSE_HALO_LEN,
  approximateCubicLength,
  pulseDurationMs,
  splitCubicFromCenter,
  triggerEdgePulse,
  useEdgePulse,
  usePrefersReducedMotion,
} from '../utils/inkPulse.js';
import { useHoveredNodeId } from '../utils/navView.js';

const DRAG_THRESHOLD = 4; // 屏幕像素：移动不足阈值仍算点击（进入标签编辑）

/**
 * 自定义连线：克制贝塞尔曲线（可拖线身掰弯） + 流墨脉冲层 + 汇合去重胶囊 + 全局自动避让落位 + 浮层内联编辑。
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
    focusRole = null,
    isSearchHit = false,
    portOffsets = null,
  } = data;
  const allEdges = useEdges();
  const { screenToFlowPosition } = useReactFlow();

  const bendDx = bend && Number.isFinite(bend.dx) ? bend.dx : 0;
  const bendDy = bend && Number.isFinite(bend.dy) ? bend.dy : 0;
  const portSourceOffset = portOffsets && Number.isFinite(portOffsets.sourceOffset) ? portOffsets.sourceOffset : 0;
  const portTargetOffset = portOffsets && Number.isFinite(portOffsets.targetOffset) ? portOffsets.targetOffset : 0;
  const resolvedPortOffsets =
    portSourceOffset || portTargetOffset
      ? { sourceOffset: portSourceOffset, targetOffset: portTargetOffset }
      : null;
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
        portOffsets: resolvedPortOffsets,
      }),
    [sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, bendDx, bendDy, portSourceOffset, portTargetOffset],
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
  const hoveredNodeId = useHoveredNodeId();
  const reduceMotion = usePrefersReducedMotion();
  const edgePulse = useEdgePulse(id);
  const edgeLength = useMemo(() => approximateCubicLength(geom), [geom]);
  const pulseDur = pulseDurationMs(edgeLength);
  const isNodeHoverLinked = Boolean(hoveredNodeId && (source === hoveredNodeId || target === hoveredNodeId));
  const pulseHoverRef = useRef(false);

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

  // 悬停连线（非选中态）：单次轻扫一次；选中态改由间歇重复脉冲接管，不叠两套
  useEffect(() => {
    const activeHover = Boolean(isHoverLinked && !isSelected && !isEditing && !isPanMode && !isBending);
    if (activeHover && !pulseHoverRef.current) triggerEdgePulse(id, edgeDir);
    pulseHoverRef.current = activeHover;
  }, [isHoverLinked, isSelected, isEditing, isPanMode, isBending, id, edgeDir]);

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
      portOffsets: resolvedPortOffsets,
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

  // ---------- 流墨脉冲层（纯装饰：aria-hidden，不拦截指针） ----------
  const showSelectedPulse = Boolean(isSelected && !isEditing && !isPanMode && !isBending && !reduceMotion);
  const activePulse = !showSelectedPulse && !reduceMotion && !isEditing && !isPanMode && !isBending ? edgePulse : null;
  const noneHalves = useMemo(
    () => (edgeDir === 'none' ? splitCubicFromCenter(geom) : null),
    [edgeDir, geom],
  );
  // 用真实像素长度计算墨迹段与位移（pathLength 归一化对 CSS stroke-dasharray 不生效）
  const travelLen = Math.max(60, edgeLength);
  const pulseCoreLen = Math.max(18, travelLen * INK_PULSE_LEN);
  const pulseHaloLen = Math.max(26, travelLen * INK_PULSE_HALO_LEN);
  const haloPad = Math.max(0, (pulseHaloLen - pulseCoreLen) / 2);
  const round2 = (v) => Math.round(v * 100) / 100;

  function layerVars(lenForArray, gap, from, to, delayMs = 0) {
    return {
      '--ink-len': `${round2(lenForArray)}px`,
      '--ink-gap': `${round2(gap)}px`,
      '--ink-from': `${round2(from)}px`,
      '--ink-to': `${round2(to)}px`,
      '--ink-dur': `${pulseDur}ms`,
      '--ink-delay': `${delayMs}ms`,
    };
  }

  function renderPulsePair(pathD, pathClass, reverse, delayMs, span = travelLen) {
    const coreFrom = reverse ? span : -pulseCoreLen;
    const coreTo = reverse ? -pulseCoreLen : span;
    const haloFrom = reverse ? span - haloPad : -pulseCoreLen - haloPad;
    const haloTo = reverse ? -pulseCoreLen - haloPad : span - haloPad;
    const gap = span + 120;
    return (
      <React.Fragment key={pathClass}>
        <path
          d={pathD}
          className={`ink-pulse-layer ink-pulse-halo ${pathClass}`}
          style={layerVars(pulseHaloLen, gap, haloFrom, haloTo, delayMs)}
          aria-hidden="true"
        />
        <path
          d={pathD}
          className={`ink-pulse-layer ink-pulse-core ${pathClass}`}
          style={layerVars(pulseCoreLen, gap, coreFrom, coreTo, delayMs)}
          aria-hidden="true"
        />
      </React.Fragment>
    );
  }

  function renderPulseLayers(mode, onceKey) {
    if (edgeDir === 'none' && noneHalves) {
      const halfSpan = Math.max(30, travelLen / 2);
      return (
        <g
          key={onceKey}
          className={`arch-ink-pulse direction-none${mode === 'selected' ? ' is-selected-cycle' : ' is-once'}`}
          aria-hidden="true"
          style={{ pointerEvents: 'none' }}
        >
          {renderPulsePair(noneHalves.left, 'half-left', false, 0, halfSpan)}
          {renderPulsePair(noneHalves.right, 'half-right', false, 0, halfSpan)}
        </g>
      );
    }
    if (edgeDir === 'both') {
      const delayB = mode === 'selected' ? 0 : pulseDur + 80;
      return (
        <g
          key={onceKey}
          className={`arch-ink-pulse direction-both${mode === 'selected' ? ' is-selected-cycle' : ' is-once'}`}
          aria-hidden="true"
          style={{ pointerEvents: 'none' }}
        >
          {renderPulsePair(trimmedPath, 'trail-a', false, 0)}
          {renderPulsePair(trimmedPath, 'trail-b', true, delayB)}
        </g>
      );
    }
    return (
      <g
        key={onceKey}
        className={`arch-ink-pulse direction-forward${mode === 'selected' ? ' is-selected-cycle' : ' is-once'}`}
        aria-hidden="true"
        style={{ pointerEvents: 'none' }}
      >
        {renderPulsePair(trimmedPath, 'trail-a', false, 0)}
      </g>
    );
  }

  const pillClass = [
    'edge-label-pill',
    'nodrag',
    'nopan',
    isSelected ? 'is-selected' : '',
    isHoverLinked ? 'is-hovered' : '',
    label ? '' : 'is-empty',
    groupCount > 1 ? 'is-merged' : '',
    displaced ? 'is-offset' : '',
    focusRole === 'dim' ? 'is-focus-dim' : '',
    focusRole && focusRole !== 'dim' ? `is-focus-related is-focus-${focusRole}` : '',
    isSearchHit ? 'is-search-target' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <BaseEdge
        id={id}
        path={trimmedPath}
        interactionWidth={0}
        className={`arch-edge-path direction-${edgeDir} ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()}
      />
      {focusRole && focusRole !== 'dim' && (
        <path
          d={trimmedPath}
          className={`arch-edge-focus-mark role-${focusRole}${isSelected ? ' is-selected' : ''}`}
          aria-hidden="true"
        />
      )}
      {reduceMotion && isNodeHoverLinked && !isSelected && !isPanMode && (
        <path d={trimmedPath} className="arch-edge-node-hover-mark" aria-hidden="true" />
      )}
      {isSearchHit && (
        <path d={trimmedPath} className={`arch-edge-search-hit direction-${edgeDir}`} aria-hidden="true" />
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
      {showSelectedPulse && renderPulseLayers('selected', 'sel')}
      {activePulse && renderPulseLayers('once', `p-${activePulse.token}`)}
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
              className={pillClass}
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
