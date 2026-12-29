/**
 * 连线几何：默认贝塞尔（与 @xyflow/system getBezierPath(curvature=0.3) 完全一致的公式）
 * + 可选手动弯折（拖动线身掰弯走线）
 * + 可选端口沿边轴错开（多边汇聚扇出，portOffsets 默认 0 时与旧输出逐位一致）。
 *
 * 弯折模型：
 *   bend = { dx, dy } 表示曲线 t=0.5 中点相对默认贝塞尔中点的流坐标偏移。
 *   实现上把默认三次贝塞尔的两个控制点同时平移 (4/3)·bend：
 *     B_bent(t) = B_default(t) + 4·t·(1-t)·bend
 *   t=0.5 时偏移恰好等于 bend，且曲线仍平滑，两端锚点不动。
 */
import { applyPortOffset } from './portFanout.js';

export const EDGE_CURVATURE = 0.3;
export const BEND_MIN_DT = 0.12; // 拖拽参数 t 的下限（免得太靠近端点时放大倍数过大）

function calculateControlOffset(distance, curvature) {
  if (distance >= 0) return 0.5 * distance;
  return curvature * 25 * Math.sqrt(-distance);
}

function controlFor(pos, x1, y1, x2, y2, curvature) {
  switch (pos) {
    case 'left':
      return [x1 - calculateControlOffset(x1 - x2, curvature), y1];
    case 'right':
      return [x1 + calculateControlOffset(x2 - x1, curvature), y1];
    case 'top':
      return [x1, y1 - calculateControlOffset(y1 - y2, curvature)];
    case 'bottom':
      return [x1, y1 + calculateControlOffset(y2 - y1, curvature)];
    default:
      return [x1, y1];
  }
}

function normalizePortOffsets(portOffsets) {
  if (!portOffsets || typeof portOffsets !== 'object') return null;
  const sourceRaw = Number(portOffsets.sourceOffset);
  const targetRaw = Number(portOffsets.targetOffset);
  const sourceOffset = Number.isFinite(sourceRaw) ? sourceRaw : 0;
  const targetOffset = Number.isFinite(targetRaw) ? targetRaw : 0;
  if (sourceOffset === 0 && targetOffset === 0) return null;
  return { sourceOffset, targetOffset };
}

/** 按边所在侧把端口偏移应用到两端锚点；无偏移时原样返回，保持旧算术路径逐位不变 */
function resolveEdgeAnchors({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, portOffsets }) {
  const offsets = normalizePortOffsets(portOffsets);
  if (!offsets) return { sourceX, sourceY, targetX, targetY };
  const source = applyPortOffset({ x: sourceX, y: sourceY }, offsets.sourceOffset, sourcePosition);
  const target = applyPortOffset({ x: targetX, y: targetY }, offsets.targetOffset, targetPosition);
  return { sourceX: source.x, sourceY: source.y, targetX: target.x, targetY: target.y };
}

/** 规范化弯折数据：非法/近似为零返回 null */
export function normalizeBend(bend) {
  if (!bend || typeof bend !== 'object') return null;
  const dx = Number(bend.dx);
  const dy = Number(bend.dy);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const rdx = Math.round(dx * 100) / 100;
  const rdy = Math.round(dy * 100) / 100;
  if (Math.abs(rdx) < 0.5 && Math.abs(rdy) < 0.5) return null;
  return { dx: rdx, dy: rdy };
}

/** 默认贝塞尔（未弯折）的控制点 */
export function defaultBezierControls({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  curvature = EDGE_CURVATURE,
  portOffsets = null,
}) {
  const anchors = resolveEdgeAnchors({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    portOffsets,
  });
  const [c1x, c1y] = controlFor(
    sourcePosition,
    anchors.sourceX,
    anchors.sourceY,
    anchors.targetX,
    anchors.targetY,
    curvature,
  );
  const [c2x, c2y] = controlFor(
    targetPosition,
    anchors.targetX,
    anchors.targetY,
    anchors.sourceX,
    anchors.sourceY,
    curvature,
  );
  return { c1x, c1y, c2x, c2y };
}

/** 三次贝塞尔控制点与 t=0.5 中心（含弯折偏移与可选端口偏移） */
function computeEdgeParts({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  bend = null,
  curvature = EDGE_CURVATURE,
  portOffsets = null,
}) {
  const anchors = resolveEdgeAnchors({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    portOffsets,
  });
  const base = defaultBezierControls({
    sourceX: anchors.sourceX,
    sourceY: anchors.sourceY,
    targetX: anchors.targetX,
    targetY: anchors.targetY,
    sourcePosition,
    targetPosition,
    curvature,
  });
  const b = normalizeBend(bend);
  const shiftX = b ? (b.dx * 4) / 3 : 0;
  const shiftY = b ? (b.dy * 4) / 3 : 0;
  const c1x = base.c1x + shiftX;
  const c1y = base.c1y + shiftY;
  const c2x = base.c2x + shiftX;
  const c2y = base.c2y + shiftY;
  // 与 getBezierEdgeCenter 同公式：三次贝塞尔 t=0.5 点
  const centerX = anchors.sourceX * 0.125 + c1x * 0.375 + c2x * 0.375 + anchors.targetX * 0.125;
  const centerY = anchors.sourceY * 0.125 + c1y * 0.375 + c2y * 0.375 + anchors.targetY * 0.125;
  return {
    b,
    c1x,
    c1y,
    c2x,
    c2y,
    centerX,
    centerY,
    sourceX: anchors.sourceX,
    sourceY: anchors.sourceY,
    targetX: anchors.targetX,
    targetY: anchors.targetY,
  };
}

/** 只要曲线中心点（标签锚点用，免去路径字符串拼接） */
export function computeEdgeCenter(params) {
  const parts = computeEdgeParts(params);
  return { centerX: parts.centerX, centerY: parts.centerY };
}

/**
 * 完整连线几何。
 * @returns {{ path: string, centerX: number, centerY: number, c1x:number, c1y:number, c2x:number, c2y:number, bend: {dx:number,dy:number}|null }}
 */
export function computeEdgeGeometry({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  bend = null,
  curvature = EDGE_CURVATURE,
  portOffsets = null,
}) {
  const {
    b,
    c1x,
    c1y,
    c2x,
    c2y,
    centerX,
    centerY,
    sourceX: anchorSourceX,
    sourceY: anchorSourceY,
    targetX: anchorTargetX,
    targetY: anchorTargetY,
  } = computeEdgeParts({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    bend,
    curvature,
    portOffsets,
  });
  return {
    path: `M${anchorSourceX},${anchorSourceY} C${c1x},${c1y} ${c2x},${c2y} ${anchorTargetX},${anchorTargetY}`,
    sourceX: anchorSourceX,
    sourceY: anchorSourceY,
    targetX: anchorTargetX,
    targetY: anchorTargetY,
    centerX,
    centerY,
    c1x,
    c1y,
    c2x,
    c2y,
    bend: b,
  };
}

/** 三次贝塞尔参数点 */
export function cubicPointAt({ sourceX, sourceY, targetX, targetY, c1x, c1y, c2x, c2y }, t) {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * sourceX + b * c1x + c * c2x + d * targetX,
    y: a * sourceY + b * c1y + c * c2y + d * targetY,
  };
}

/**
 * 在曲线上找离 (px,py) 最近的参数 t。
 * 先等距采样粗定位，再在邻域做三分搜索细化；纯确定性。
 */
export function findNearestT(geometry, px, py, samples = 64) {
  let bestT = 0.5;
  let bestD = Infinity;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const p = cubicPointAt(geometry, t);
    const d = (p.x - px) * (p.x - px) + (p.y - py) * (p.y - py);
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  }
  let lo = Math.max(0, bestT - 1 / samples);
  let hi = Math.min(1, bestT + 1 / samples);
  for (let i = 0; i < 18; i += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const p1 = cubicPointAt(geometry, m1);
    const p2 = cubicPointAt(geometry, m2);
    const d1 = (p1.x - px) * (p1.x - px) + (p1.y - py) * (p1.y - py);
    const d2 = (p2.x - px) * (p2.x - px) + (p2.y - py) * (p2.y - py);
    if (d1 <= d2) hi = m2;
    else lo = m1;
  }
  return (lo + hi) / 2;
}

export function clampGrabT(t) {
  if (!Number.isFinite(t)) return 0.5;
  return Math.min(1 - BEND_MIN_DT, Math.max(BEND_MIN_DT, t));
}

/* ---------- 开放 V 形制图箭头（纯几何，按真实贝塞尔切线计算，三端/导出复用） ---------- */

export const EDGE_ARROW_WING = 8.5; // 翼长 px
export const EDGE_ARROW_ANGLE_DEG = 28; // 单侧偏角
const EDGE_ARROW_RETRACT = 1.75; // 线身末端回缩，避免圆头戳出箭头尖
const EDGE_ARROW_TIP_GAP = 1; // 箭头尖离端口边缘 1px

function round2(v) {
  return Math.round(v * 100) / 100;
}

function unitVector(x, y) {
  const len = Math.hypot(x, y);
  if (!Number.isFinite(len) || len < 1e-6) return null;
  return { x: x / len, y: y / len };
}

function rotateVector(v, rad) {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos };
}

/** 三次贝塞尔导数（切线向量，未归一化） */
export function cubicDerivativeAt({ sourceX, sourceY, targetX, targetY, c1x, c1y, c2x, c2y }, t) {
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const c = 3 * t * t;
  return {
    x: a * (c1x - sourceX) + b * (c2x - c1x) + c * (targetX - c2x),
    y: a * (c1y - sourceY) + b * (c2y - c1y) + c * (targetY - c2y),
  };
}

/** 采样累积弧长表（复用同一组采样点求两端参数） */
function buildArcLengthTable(geometry) {
  const samples = 64;
  const cumulative = [0];
  let prevX = geometry.sourceX;
  let prevY = geometry.sourceY;
  for (let i = 1; i <= samples; i += 1) {
    const pt = cubicPointAt(geometry, i / samples);
    cumulative.push(cumulative[i - 1] + Math.hypot(pt.x - prevX, pt.y - prevY));
    prevX = pt.x;
    prevY = pt.y;
  }
  return { samples, cumulative, total: cumulative[samples] };
}

function parameterFromTable(table, distance, fromEnd = false) {
  const { samples, cumulative, total } = table;
  if (!Number.isFinite(total) || total < 1e-3) return fromEnd ? 1 : 0;
  if (distance <= 0) return fromEnd ? 1 : 0;
  if (distance >= total) return fromEnd ? 0 : 1;
  const target = fromEnd ? total - distance : distance;
  let lo = 0;
  let hi = samples;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = cumulative[hi] - cumulative[lo];
  const frac = span > 1e-9 ? (target - cumulative[lo]) / span : 0;
  return (lo + frac) / samples;
}

function lerpPoint(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** 截取三次贝塞尔 [t0, t1] 子段的控制点（De Casteljau 精确细分） */
function splitCubic(p0, p1, p2, p3, t) {
  const a01 = lerpPoint(p0, p1, t);
  const a12 = lerpPoint(p1, p2, t);
  const a23 = lerpPoint(p2, p3, t);
  const a012 = lerpPoint(a01, a12, t);
  const a123 = lerpPoint(a12, a23, t);
  const a0123 = lerpPoint(a012, a123, t);
  return {
    left: [p0, a01, a012, a0123],
    right: [a0123, a123, a23, p3],
  };
}

function subCubicControls(geometry, t0, t1) {
  const p0 = { x: geometry.sourceX, y: geometry.sourceY };
  const p1 = { x: geometry.c1x, y: geometry.c1y };
  const p2 = { x: geometry.c2x, y: geometry.c2y };
  const p3 = { x: geometry.targetX, y: geometry.targetY };
  // 先在 t1 处切出 [0, t1]，再在其内部按 t0/t1 切出 [t0, t1] 的右半段
  const left = splitCubic(p0, p1, p2, p3, t1).left;
  const ratio = t1 <= 1e-9 ? 0 : Math.min(1, Math.max(0, t0 / t1));
  const sub = splitCubic(left[0], left[1], left[2], left[3], ratio).right;
  return {
    sourceX: sub[0].x,
    sourceY: sub[0].y,
    c1x: sub[1].x,
    c1y: sub[1].y,
    c2x: sub[2].x,
    c2y: sub[2].y,
    targetX: sub[3].x,
    targetY: sub[3].y,
  };
}

function buildArrowPath(tip, heading, wing, angleRad) {
  // heading 为箭头指向；两翼从尖端向后张开 ±angleRad
  const back = { x: -heading.x, y: -heading.y };
  const w1 = rotateVector(back, angleRad);
  const w2 = rotateVector(back, -angleRad);
  const p1 = { x: tip.x + w1.x * wing, y: tip.y + w1.y * wing };
  const p2 = { x: tip.x + w2.x * wing, y: tip.y + w2.y * wing };
  return {
    d: `M${round2(p1.x)} ${round2(p1.y)} L${round2(tip.x)} ${round2(tip.y)} L${round2(p2.x)} ${round2(p2.y)}`,
    tip: { x: round2(tip.x), y: round2(tip.y) },
    wings: [p1, p2],
  };
}

/**
 * 按曲线真实切线计算开放 V 形箭头，并返回避开箭头的线身路径。
 * alignShaft：显示时以箭翼范围内的可见走向对齐末段；默认保持几何接口不变。
 * - forward：仅终点一枚箭头
 * - both：起点与终点各一枚对称箭头
 * - none：无箭头、不截断线身
 * @param {object} geometry computeEdgeGeometry 的返回值
 * @param {'forward'|'both'|'none'} direction
 * @returns {{ direction: string, trimmedPath: string, arrows: Array<{end:'source'|'target', d:string, tip:{x:number,y:number}, wings:Array<{x:number,y:number}>}> }}
 */
export function computeEdgeArrowGeometry(geometry, direction = 'forward', { alignShaft = false } = {}) {
  const dir = direction === 'both' || direction === 'none' ? direction : 'forward';
  if (!geometry || typeof geometry !== 'object') {
    return { direction: dir, trimmedPath: '', arrows: [] };
  }
  if (dir === 'none') {
    return { direction: dir, trimmedPath: geometry.path, arrows: [] };
  }
  const chord = unitVector(geometry.targetX - geometry.sourceX, geometry.targetY - geometry.sourceY);
  const t1Vec = cubicDerivativeAt(geometry, 1);
  const u1 = unitVector(t1Vec.x, t1Vec.y) || chord || { x: 1, y: 0 };
  const t0Vec = dir === 'both' ? cubicDerivativeAt(geometry, 0) : null;
  const u0 = dir === 'both' ? unitVector(t0Vec.x, t0Vec.y) || chord || { x: 1, y: 0 } : null;
  const angleRad = (EDGE_ARROW_ANGLE_DEG * Math.PI) / 180;
  const tipTrim = EDGE_ARROW_TIP_GAP;
  const lineTrim = tipTrim + EDGE_ARROW_RETRACT;
  const arrows = [];

  const targetTip = {
    x: geometry.targetX - u1.x * tipTrim,
    y: geometry.targetY - u1.y * tipTrim,
  };
  const targetArrow = buildArrowPath(targetTip, u1, EDGE_ARROW_WING, angleRad);
  arrows.push({ end: 'target', ...targetArrow });

  if (dir === 'both') {
    const sourceTip = {
      x: geometry.sourceX + u0.x * tipTrim,
      y: geometry.sourceY + u0.y * tipTrim,
    };
    const sourceArrow = buildArrowPath(sourceTip, { x: -u0.x, y: -u0.y }, EDGE_ARROW_WING, angleRad);
    arrows.unshift({ end: 'source', ...sourceArrow });
  }

  // 线身长度不足时不做细分截断，避免退化；正常连线两端各回缩 2.75px
  const totalApprox = Math.hypot(geometry.targetX - geometry.sourceX, geometry.targetY - geometry.sourceY);
  let trimmedPath = geometry.path;
  if (totalApprox > lineTrim * 4 + 6) {
    try {
      const table = buildArcLengthTable(geometry);
      // 箭尖固定。在箭翼根部截取曲线，用根部到尖端的方向画同轴短线和 V 形。
      const trim = alignShaft ? Math.min(tipTrim + EDGE_ARROW_WING, table.total / 3) : lineTrim;
      const tStart = dir === 'both' ? parameterFromTable(table, trim, false) : 0;
      const tEnd = parameterFromTable(table, trim, true);
      if (tEnd > tStart + 1e-4) {
        const sub = subCubicControls(geometry, tStart, tEnd);
        const xy = (x, y) => `${round2(x)},${round2(y)}`;
        const start = xy(sub.sourceX, sub.sourceY), end = xy(sub.targetX, sub.targetY);
        let prefix = 'M' + start, suffix = '';
        if (alignShaft) {
          for (const arrow of arrows) {
            const source = arrow.end === 'source';
            const x = source ? sub.sourceX : sub.targetX;
            const y = source ? sub.sourceY : sub.targetY;
            const { tip } = arrow;
            const axis = unitVector(tip.x - x, tip.y - y);
            if (!axis || Math.hypot(tip.x - x, tip.y - y) <= EDGE_ARROW_RETRACT) continue;
            Object.assign(arrow, buildArrowPath(tip, axis, EDGE_ARROW_WING, angleRad));
            const join = xy(tip.x - axis.x * EDGE_ARROW_RETRACT, tip.y - axis.y * EDGE_ARROW_RETRACT);
            if (source) prefix = `M${join} L${start}`;
            else suffix = ' L' + join;
          }
        }
        trimmedPath = `${prefix} C${xy(sub.c1x, sub.c1y)} ${xy(sub.c2x, sub.c2y)} ${end}${suffix}`;
      }
    } catch {
      trimmedPath = geometry.path;
    }
  }

  return { direction: dir, trimmedPath, arrows };
}

/**
 * 拖拽解算：让弯曲曲线在参数 t 处穿过指针所在流坐标 (px,py)。
 *   B_bent(t) = B_default(t) + 4·t·(1-t)·bend
 *   ⇒ bend = (pointer - B_default(t)) / (4·t·(1-t))
 * @returns {{dx:number,dy:number}|null} 归一化弯折；近似为零返回 null
 */
export function bendFromPointer({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  t,
  x,
  y,
  curvature = EDGE_CURVATURE,
  portOffsets = null,
}) {
  const tt = clampGrabT(t);
  const anchors = resolveEdgeAnchors({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    portOffsets,
  });
  const base = defaultBezierControls({
    sourceX: anchors.sourceX,
    sourceY: anchors.sourceY,
    targetX: anchors.targetX,
    targetY: anchors.targetY,
    sourcePosition,
    targetPosition,
    curvature,
  });
  const def = cubicPointAt(
    {
      sourceX: anchors.sourceX,
      sourceY: anchors.sourceY,
      targetX: anchors.targetX,
      targetY: anchors.targetY,
      c1x: base.c1x,
      c1y: base.c1y,
      c2x: base.c2x,
      c2y: base.c2y,
    },
    tt,
  );
  const w = 4 * tt * (1 - tt);
  return normalizeBend({ dx: (x - def.x) / w, dy: (y - def.y) / w });
}
