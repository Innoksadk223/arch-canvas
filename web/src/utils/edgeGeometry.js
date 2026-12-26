/**
 * 连线几何：默认贝塞尔（与 @xyflow/system getBezierPath(curvature=0.3) 完全一致的公式）
 * + 可选手动弯折（拖动线身掰弯走线）。
 *
 * 弯折模型：
 *   bend = { dx, dy } 表示曲线 t=0.5 中点相对默认贝塞尔中点的流坐标偏移。
 *   实现上把默认三次贝塞尔的两个控制点同时平移 (4/3)·bend：
 *     B_bent(t) = B_default(t) + 4·t·(1-t)·bend
 *   t=0.5 时偏移恰好等于 bend，且曲线仍平滑，两端锚点不动。
 */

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
}) {
  const [c1x, c1y] = controlFor(sourcePosition, sourceX, sourceY, targetX, targetY, curvature);
  const [c2x, c2y] = controlFor(targetPosition, targetX, targetY, sourceX, sourceY, curvature);
  return { c1x, c1y, c2x, c2y };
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
}) {
  const base = defaultBezierControls({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature });
  const b = normalizeBend(bend);
  const shiftX = b ? (b.dx * 4) / 3 : 0;
  const shiftY = b ? (b.dy * 4) / 3 : 0;
  const c1x = base.c1x + shiftX;
  const c1y = base.c1y + shiftY;
  const c2x = base.c2x + shiftX;
  const c2y = base.c2y + shiftY;
  // 与 getBezierEdgeCenter 同公式：三次贝塞尔 t=0.5 点
  const centerX = sourceX * 0.125 + c1x * 0.375 + c2x * 0.375 + targetX * 0.125;
  const centerY = sourceY * 0.125 + c1y * 0.375 + c2y * 0.375 + targetY * 0.125;
  return {
    path: `M${sourceX},${sourceY} C${c1x},${c1y} ${c2x},${c2y} ${targetX},${targetY}`,
    sourceX,
    sourceY,
    targetX,
    targetY,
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
}) {
  const tt = clampGrabT(t);
  const base = defaultBezierControls({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature });
  const def = cubicPointAt(
    { sourceX, sourceY, targetX, targetY, c1x: base.c1x, c1y: base.c1y, c2x: base.c2x, c2y: base.c2y },
    tt,
  );
  const w = 4 * tt * (1 - tt);
  return normalizeBend({ dx: (x - def.x) / w, dy: (y - def.y) / w });
}
