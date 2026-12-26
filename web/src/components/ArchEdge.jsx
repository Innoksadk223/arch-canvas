import React, { useEffect, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, useEdges, useNodes } from '@xyflow/react';
import { isImeComposing } from '../utils/dom.js';
import { useHoveredEdgeId, setHoveredEdgeId, clearHoveredEdgeId } from '../utils/edgeHover.js';

const DEFAULT_NODE_W = 232;
const DEFAULT_NODE_H = 148;
const PILL_HEIGHT = 26;
const PORT_CLEAR_RADIUS = 18; // 端口手柄悬停放大后半径 7.5 + 外环余量

/** 粗估胶囊宽度（像素），留足中文字形与边距余量，避免边角蹭到相邻卡片 */
function estimatePillWidth(text, groupCount) {
  const s = String(text || '添加关系标签');
  let chars = 0;
  for (const ch of s) {
    chars += ch.charCodeAt(0) > 127 ? 1 : 0.65;
  }
  const badge = groupCount > 1 ? 42 : 0;
  return Math.ceil(chars * 12.2 + 28 + badge);
}

/** 构造所有节点矩形 + 左右/上下端口保护区（避免标签压住任何卡片正文或手柄） */
function buildObstacles(nodes, isVertical) {
  const rects = [];
  const ports = [];
  for (const n of nodes || []) {
    if (!n || !n.position) continue;
    const w = n.measured?.width || n.width || DEFAULT_NODE_W;
    const h = n.measured?.height || n.height || DEFAULT_NODE_H;
    const x = n.position.x;
    const y = n.position.y;
    rects.push({ x1: x - 8, y1: y - 8, x2: x + w + 8, y2: y + h + 8 });
    if (isVertical) {
      ports.push({ x: x + w / 2, y });
      ports.push({ x: x + w / 2, y: y + h });
    } else {
      ports.push({ x, y: y + h / 2 });
      ports.push({ x: x + w, y: y + h / 2 });
    }
  }
  return { rects, ports };
}

function rectsOverlap(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function pillHitsObstacle(cx, cy, pillW, pillH, obstacles, extraPorts) {
  const box = {
    x1: cx - pillW / 2,
    y1: cy - pillH / 2,
    x2: cx + pillW / 2,
    y2: cy + pillH / 2,
  };
  for (const r of obstacles.rects) {
    if (rectsOverlap(box, r)) return true;
  }
  for (const p of obstacles.ports) {
    const pBox = {
      x1: p.x - PORT_CLEAR_RADIUS,
      y1: p.y - PORT_CLEAR_RADIUS,
      x2: p.x + PORT_CLEAR_RADIUS,
      y2: p.y + PORT_CLEAR_RADIUS,
    };
    if (rectsOverlap(box, pBox)) return true;
  }
  for (const p of extraPorts) {
    const pBox = {
      x1: p.x - PORT_CLEAR_RADIUS,
      y1: p.y - PORT_CLEAR_RADIUS,
      x2: p.x + PORT_CLEAR_RADIUS,
      y2: p.y + PORT_CLEAR_RADIUS,
    };
    if (rectsOverlap(box, pBox)) return true;
  }
  return false;
}

/**
 * 计算胶囊的无遮挡落点：
 * - 横向排版通道宽裕时居中停在路径上；空间不足（与任一端口/卡片重叠）时，
 *   优先向路径上方或下方平移到完全避开端口与卡片的净空位置，避免压住端口手柄或卡片正文。
 * - 纵向排版同理，空间不足时优先向路径左侧或右侧平移。
 */
function resolveLabelPlacement({
  baseX,
  baseY,
  sourceX,
  sourceY,
  targetX,
  targetY,
  isVertical,
  pillW,
  allNodes,
  sourceId,
  targetId,
}) {
  const obstacles = buildObstacles(allNodes, isVertical);
  const extraPorts = [
    { x: sourceX, y: sourceY },
    { x: targetX, y: targetY },
  ];

  // 1. 先检查默认路径中点是否已经完全无碰撞
  if (!pillHitsObstacle(baseX, baseY, pillW, PILL_HEIGHT, obstacles, extraPorts)) {
    return { x: baseX, y: baseY, shifted: false };
  }

  // 2. 找到起点/终点卡片外框，构造干净的候选偏移点
  const nodeMap = new Map((allNodes || []).map((n) => [n.id, n]));
  const srcNode = nodeMap.get(sourceId);
  const tgtNode = nodeMap.get(targetId);

  const candidates = [];

  if (!isVertical) {
    // 横向排版：优先上下避让，贴近路径上缘或下缘，且绝不遮挡源/目标节点与端口
    const minTop = Math.min(
      srcNode ? srcNode.position.y : sourceY - DEFAULT_NODE_H / 2,
      tgtNode ? tgtNode.position.y : targetY - DEFAULT_NODE_H / 2,
    );
    const maxBottom = Math.max(
      srcNode ? srcNode.position.y + (srcNode.measured?.height || DEFAULT_NODE_H) : sourceY + DEFAULT_NODE_H / 2,
      tgtNode ? tgtNode.position.y + (tgtNode.measured?.height || DEFAULT_NODE_H) : targetY + DEFAULT_NODE_H / 2,
    );
    const aboveCardY = minTop - PILL_HEIGHT / 2 - 12;
    const belowCardY = maxBottom + PILL_HEIGHT / 2 + 12;

    // 紧贴相邻两张卡片上方或下方净空（适合紧凑同行直连，如 48px 通道）
    // 同步尝试轻微向右/向左偏置，避开左侧纵向堆叠的高卡片（如 n2/n4）
    const midX = (sourceX + targetX) / 2;
    const xShifts = [0, 14, -14, 28, -28];
    for (const dy of [-28, 28, -44, 44, -64, 64]) {
      for (const dx of xShifts) {
        candidates.push({ x: midX + dx, y: baseY + dy });
      }
    }
    for (const y of [aboveCardY, belowCardY, aboveCardY - 22, belowCardY + 22]) {
      for (const dx of xShifts) {
        candidates.push({ x: midX + dx, y });
      }
    }
  } else {
    // 纵向排版：优先左右侧移，避开上下端口与卡片主体
    const minLeft = Math.min(
      srcNode ? srcNode.position.x : sourceX - DEFAULT_NODE_W / 2,
      tgtNode ? tgtNode.position.x : targetX - DEFAULT_NODE_W / 2,
    );
    const maxRight = Math.max(
      srcNode ? srcNode.position.x + (srcNode.measured?.width || DEFAULT_NODE_W) : sourceX + DEFAULT_NODE_W / 2,
      tgtNode ? tgtNode.position.x + (tgtNode.measured?.width || DEFAULT_NODE_W) : targetX + DEFAULT_NODE_W / 2,
    );
    const rightOfPortX = Math.max(sourceX, targetX) + PORT_CLEAR_RADIUS + pillW / 2 + 6;
    const leftOfPortX = Math.min(sourceX, targetX) - PORT_CLEAR_RADIUS - pillW / 2 - 6;
    const rightOfCardX = maxRight + pillW / 2 + 12;
    const leftOfCardX = minLeft - pillW / 2 - 12;

    candidates.push({ x: rightOfPortX, y: baseY });
    candidates.push({ x: leftOfPortX, y: baseY });
    candidates.push({ x: rightOfCardX, y: baseY });
    candidates.push({ x: leftOfCardX, y: baseY });
    candidates.push({ x: rightOfPortX + 24, y: baseY });
    candidates.push({ x: leftOfPortX - 24, y: baseY });
  }

  for (const pt of candidates) {
    if (!pillHitsObstacle(pt.x, pt.y, pillW, PILL_HEIGHT, obstacles, extraPorts)) {
      return { x: pt.x, y: pt.y, shifted: true };
    }
  }

  // 兜底：选与节点上方/右侧保持安全距离的点
  const fallback = candidates[candidates.length - 2] || { x: baseX, y: baseY - 88 };
  return { x: fallback.x, y: fallback.y, shifted: true };
}

/**
 * 自定义连线：克制贝塞尔曲线 + 主路径定向微流光 + 汇合去重胶囊 + 端口/正文智能避让 + 浮层内联编辑。
 * - 多条汇合到同一目标且关系标签相同的边，默认仅在“最贴近目标入口的短边”显示一次带路数徽标的胶囊，
 *   避免多边叠字或跨列长边遮挡中间卡片；选中/编辑态始终显示该边独立胶囊。
 * - 当连线通道空间不足时，关系标签自动移到路径上方/下方（纵向排版则侧移），并绘出细指引短线连接到路径中点，
 *   彻底避免遮挡连接手柄和卡片正文，同时保持胶囊可点击编辑。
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
  const { label = '', isSelected = false, isEditing = false, onCommitLabel, onCancelEdit, onStartEdit } = data;
  const allEdges = useEdges();
  const allNodes = useNodes();

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.3,
  });

  const [draft, setDraft] = useState(label || '');
  const composingRef = useRef(false);
  const inputRef = useRef(null);
  const hoveredEdgeId = useHoveredEdgeId();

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

  // 同目标且同关系标签的多条汇合边：优先挑选跨度最短（紧邻目标）且居中纵坐标的一条代表边展示汇总胶囊
  const cleanLabel = String(label || '').trim();
  // 同组边（同目标 + 同关系标签）先整体算出来：既用于“多边共用一颗汇总胶囊”，也用于悬停联动
  const siblings =
    cleanLabel && target && Array.isArray(allEdges)
      ? allEdges.filter(
          (edge) => edge && edge.target === target && String(edge.data?.label || '').trim() === cleanLabel,
        )
      : [];
  let groupCount = 1;
  let suppressDuplicatePill = false;
  if (cleanLabel && !isSelected && !isEditing && siblings.length > 1) {
    const anySiblingActive = siblings.some((edge) => edge.data?.isSelected || edge.data?.isEditing);
    groupCount = siblings.length;
    if (anySiblingActive) {
      suppressDuplicatePill = true;
    } else {
      const nodeMap = new Map((allNodes || []).map((n) => [n.id, n]));
      const targetNode = nodeMap.get(target);
      const scored = siblings.map((edge, idx) => {
        const srcNode = nodeMap.get(edge.source);
        const dx = targetNode && srcNode ? Math.abs((targetNode.position?.x ?? 0) - (srcNode.position?.x ?? 0)) : 0;
        const dy = targetNode && srcNode ? Math.abs((targetNode.position?.y ?? 0) - (srcNode.position?.y ?? 0)) : 0;
        const span = dx + dy * 0.35;
        return { edge, span, dy, idx };
      });
      scored.sort((a, b) => a.span - b.span || a.dy - b.dy || a.idx - b.idx);
      const representative = scored[0]?.edge;
      if (representative && representative.id !== id) {
        suppressDuplicatePill = true;
      }
    }
  }

  // 悬停联动：悬停本边、同组共用胶囊的任一条边，或它们共用的标签胶囊 → 整组连线与标签一起进入高亮态
  const isHoverLinked =
    hoveredEdgeId != null &&
    (hoveredEdgeId === id || siblings.some((edge) => edge.id === hoveredEdgeId));

  const isVertical = sourcePosition === Position.Bottom || targetPosition === Position.Top;
  const shouldShowPill = Boolean((label || isSelected) && !suppressDuplicatePill);
  const pillW = estimatePillWidth(label, groupCount);
  const placement =
    shouldShowPill || isEditing
      ? resolveLabelPlacement({
          baseX: labelX,
          baseY: labelY,
          sourceX,
          sourceY,
          targetX,
          targetY,
          isVertical,
          pillW: isEditing ? 186 : pillW,
          allNodes,
          sourceId: source,
          targetId: target,
        })
      : { x: labelX, y: labelY, shifted: false };

  // 带关系标签或汇合主干的边呈现柔和定向微流光
  const isPrimaryFlow = Boolean(cleanLabel);

  // 胶囊发生避让位移时，画一根轻柔的引导细线连回连线中点，一眼看清归属哪条连线
  const leaderDist = Math.hypot(placement.x - labelX, placement.y - labelY);
  const showLeader = shouldShowPill && !isEditing && placement.shifted && leaderDist > 14;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        interactionWidth={26}
        className={`arch-edge-path ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()}
      />
      <path
        d={edgePath}
        className={`arch-edge-flow ${isPrimaryFlow ? 'is-primary' : ''} ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()}
        aria-hidden="true"
      />
      {showLeader && (
        <g className={`arch-edge-leader ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''}`.trim()} aria-hidden="true">
          <line x1={labelX} y1={labelY} x2={placement.x} y2={placement.y} />
          <circle cx={labelX} cy={labelY} r="2.4" />
        </g>
      )}
      {isEditing ? (
        <EdgeLabelRenderer>
          <div
            className="edge-label-editor nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${placement.x}px, ${placement.y}px)` }}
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
              type="button"
              data-edge-id={id}
              className={`edge-label-pill nodrag nopan ${isSelected ? 'is-selected' : ''} ${isHoverLinked ? 'is-hovered' : ''} ${label ? '' : 'is-empty'} ${groupCount > 1 ? 'is-merged' : ''} ${placement.shifted ? 'is-offset' : ''}`.trim()}
              style={{ transform: `translate(-50%, -50%) translate(${placement.x}px, ${placement.y}px)` }}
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
              onClick={(e) => {
                e.stopPropagation();
                clearHoveredEdgeId(id);
                onStartEdit?.(id);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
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
