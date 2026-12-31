/**
 * 卡片防重叠与拖动磁斥工具（纯函数，无 DOM / React / 外部依赖，可在 Node 单测）。
 *
 * 坐标约定与 nodePlacement / graph 保持一致：positions 为卡片左上角 {x, y}，
 * sizesMap 为 {width, height}（缺失或非法时用保守兜底 232×120）。
 * 两张卡片的净距取各轴带符号间距的较大值（与 rectsOverlap 的膨胀矩形判定完全等价）：
 * 净距 >= gap 即满足最小清晰净距；gap=0 时只存在真实相交面积 > 0 的卡片对。
 *
 * 所有导出均不修改任何入参，相同输入永远返回相同结果。
 */

export const REPULSION_GAP = 24; // 卡片之间必须保持的最小清晰净距
export const REPULSION_RANGE = 24; // 磁斥软阻力圈宽度：净距进入 [gap, gap + range] 时产生渐进抵抗

const DEFAULT_CARD_SIZE = Object.freeze({ width: 232, height: 120 });
const GAP_MARGIN = 0.02; // 推开时多留一点余量，抵消两位小数舍入造成的贴边
const MAX_STEP = 96; // 单轮弹开/反推的最大步长（防抖与平滑）

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n;
}

function round2(n) {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function compareId(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isFinitePos(p) {
  return Boolean(
    p &&
      typeof p === 'object' &&
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y),
  );
}

function normalizeSize(size) {
  const width = Number(size && size.width);
  const height = Number(size && size.height);
  return {
    width: Number.isFinite(width) && width > 0 ? width : DEFAULT_CARD_SIZE.width,
    height: Number.isFinite(height) && height > 0 ? height : DEFAULT_CARD_SIZE.height,
  };
}

/** 把 Array / Set / 其它可迭代对象 / 单个字符串统一成去重后的字符串 id 数组（不修改原集合） */
function normalizeIdList(input) {
  if (!input) return [];
  let list = [];
  if (typeof input === 'string') list = [input];
  else if (Array.isArray(input)) list = input;
  else if (input instanceof Set) list = Array.from(input);
  else if (typeof input[Symbol.iterator] === 'function') list = Array.from(input);
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (raw === null || raw === undefined) continue;
    const id = String(raw);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function numOr(value, fallback, min = -Infinity) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function copyAllPositions(positions) {
  const out = {};
  if (!positions || typeof positions !== 'object') return out;
  for (const [id, p] of Object.entries(positions)) {
    if (isFinitePos(p)) out[id] = { x: p.x, y: p.y };
    else if (p && typeof p === 'object') out[id] = { ...p };
    else out[id] = p;
  }
  return out;
}

/** 轴带符号间距：正值是分离距离，负值是重叠量（与 rectsOverlap 判定一致） */
function pairAxisGap(pa, sa, pb, sb) {
  const dx = Math.max(pb.x - (pa.x + sa.width), pa.x - (pb.x + sb.width));
  const dy = Math.max(pb.y - (pa.y + sa.height), pa.y - (pb.y + sb.height));
  return { dx, dy, net: Math.max(dx, dy) };
}

/**
 * 单卡经过其他卡时保持原来的落点可达。指针进入卡片中间区域，
 * 或两张卡的左上角已基本对齐时，直接预览互换。离开后从起拖快照重算。
 */
export function previewCardDrag(origins, sizes, id, target, pointer) {
  if (!isFinitePos(origins?.[id]) || !isFinitePos(target)) return null;
  const size = normalizeSize(sizes[id]);
  let near = false;
  let aligned = null;
  for (const [other, pos] of Object.entries(origins)) {
    if (other === id || !isFinitePos(pos)) continue;
    const box = normalizeSize(sizes[other]);
    if (pairAxisGap(target, size, pos, box).net >= REPULSION_GAP) continue;
    near = true;
    if (isFinitePos(pointer) &&
        Math.abs(pointer.x - pos.x - box.width / 2) <= box.width * 0.3 &&
        Math.abs(pointer.y - pos.y - box.height / 2) <= box.height * 0.3) {
      aligned = other;
      break;
    }
    if (Math.abs(target.x - pos.x) <= Math.min(size.width, box.width) * 0.22 &&
        Math.abs(target.y - pos.y) <= Math.min(size.height, box.height) * 0.22) {
      aligned = other;
    }
  }
  if (!near) return null;
  if (!aligned) return { positions: { ...origins, [id]: target } };
  return {
    swapId: aligned,
    positions: { ...origins, [id]: origins[aligned], [aligned]: origins[id] },
  };
}

function rectAt(id, pos, sizes) {
  const s = sizes(id);
  return { id, x: pos.x, y: pos.y, width: s.width, height: s.height };
}

function netGapBetween(rectA, rectB) {
  const dx = Math.max(rectB.x - (rectA.x + rectA.width), rectA.x - (rectB.x + rectB.width));
  const dy = Math.max(rectB.y - (rectA.y + rectA.height), rectA.y - (rectB.y + rectB.height));
  return Math.max(dx, dy);
}

function overlapDims(rectA, rectB) {
  const overlapX = Math.max(
    0,
    Math.min(rectA.x + rectA.width, rectB.x + rectB.width) - Math.max(rectA.x, rectB.x),
  );
  const overlapY = Math.max(
    0,
    Math.min(rectA.y + rectA.height, rectB.y + rectB.height) - Math.max(rectA.y, rectB.y),
  );
  return { overlapX, overlapY };
}

/**
 * 选择推开轴。
 * - 完整重叠在一条轴上（如上下堆叠的列、左右排布的行）时沿另一轴推开，避免整列/整行被横向打散；
 * - 完全包含（两轴都满）时按左/中/右或上/中/下边对齐判断堆叠方向；
 * - 其余情况按最小穿透轴（gap 修正量更小的一轴）。
 */
function chooseSeparationAxis(rectA, rectB, gap, preferAxis) {
  if (preferAxis === 'x' || preferAxis === 'y') return preferAxis;
  const dx = Math.max(rectB.x - (rectA.x + rectA.width), rectA.x - (rectB.x + rectB.width));
  const dy = Math.max(rectB.y - (rectA.y + rectA.height), rectA.y - (rectB.y + rectB.height));
  const needX = gap - dx;
  const needY = gap - dy;
  const { overlapX, overlapY } = overlapDims(rectA, rectB);
  const minW = Math.min(rectA.width, rectB.width);
  const minH = Math.min(rectA.height, rectB.height);
  const fullX = minW > 0 && overlapX >= minW - 0.01;
  const fullY = minH > 0 && overlapY >= minH - 0.01;

  if (fullX && fullY) {
    const alignedX =
      Math.abs(rectA.x - rectB.x) < 0.01 ||
      Math.abs(rectA.x + rectA.width - (rectB.x + rectB.width)) < 0.01 ||
      Math.abs(rectA.x + rectA.width / 2 - (rectB.x + rectB.width / 2)) < 0.01;
    const alignedY =
      Math.abs(rectA.y - rectB.y) < 0.01 ||
      Math.abs(rectA.y + rectA.height - (rectB.y + rectB.height)) < 0.01 ||
      Math.abs(rectA.y + rectA.height / 2 - (rectB.y + rectB.height / 2)) < 0.01;
    if (alignedX) return 'y';
    if (alignedY) return 'x';
    return needX <= needY ? 'x' : 'y';
  }
  if (fullX && !fullY) return 'y';
  if (fullY && !fullX) return 'x';
  return needX <= needY ? 'x' : 'y';
}

/** mover 相对 other 沿指定轴的确定性方向：正方向返回 +1，负方向返回 -1 */
function relativeDirection(otherId, otherRect, moverId, moverRect, axis) {
  const oStart = axis === 'x' ? otherRect.x : otherRect.y;
  const mStart = axis === 'x' ? moverRect.x : moverRect.y;
  const oSpan = axis === 'x' ? otherRect.width : otherRect.height;
  const mSpan = axis === 'x' ? moverRect.width : moverRect.height;
  const oCenter = oStart + oSpan / 2;
  const mCenter = mStart + mSpan / 2;
  // 中心完全重合（含不同尺寸）：按 id 排序决定正方向（id 大者让向正侧）
  if (Math.abs(mCenter - oCenter) <= 1e-6) return moverId > otherId ? 1 : -1;
  if (mStart > oStart + 0.01) return 1;
  if (mStart < oStart - 0.01) return -1;
  if (mCenter > oCenter + 0.01) return 1;
  if (mCenter < oCenter - 0.01) return -1;
  return moverId > otherId ? 1 : -1;
}

/** 把 mover 沿 axis 往 dir 方向推离 other 到最小净距 gapTarget 需要的正位移量 */
function directionalShift(otherRect, moverRect, axis, dir, gapTarget) {
  if (axis === 'x') {
    if (dir > 0) return otherRect.x + otherRect.width + gapTarget - moverRect.x;
    return moverRect.x + moverRect.width + gapTarget - otherRect.x;
  }
  if (dir > 0) return otherRect.y + otherRect.height + gapTarget - moverRect.y;
  return moverRect.y + moverRect.height + gapTarget - otherRect.y;
}

/** 以 side 方向的平移量（正值）计算整组逃逸位移的最小候选 */
function minGroupEscape(pairs, gapTarget) {
  let posX = 0;
  let negX = 0;
  let posY = 0;
  let negY = 0;
  for (const { dRect, pRect } of pairs) {
    posX = Math.max(posX, pRect.x + pRect.width + gapTarget - dRect.x);
    negX = Math.max(negX, dRect.x + dRect.width + gapTarget - pRect.x);
    posY = Math.max(posY, pRect.y + pRect.height + gapTarget - dRect.y);
    negY = Math.max(negY, dRect.y + dRect.height + gapTarget - pRect.y);
  }
  const candidates = [
    { dx: posX, dy: 0, mag: posX },
    { dx: -negX, dy: 0, mag: negX },
    { dx: 0, dy: posY, mag: posY },
    { dx: 0, dy: -negY, mag: negY },
  ];
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].mag < best.mag - 1e-9) best = candidates[i];
  }
  return best;
}

/* ------------------------------------------------------------------ *
 * 1) 重叠检测
 * ------------------------------------------------------------------ */

/**
 * 计算卡片对重叠/贴太紧列表。
 * @param {Record<string,{x:number,y:number}>} positions
 * @param {Record<string,{width:number,height:number}>} sizesMap
 * @param {number} [gap=0] 最小净距；严格小于 gap 即列入结果
 * @returns {Array<{a:string,b:string,area:number,overlapX:number,overlapY:number}>}
 */
export function computeRectsOverlap(positions, sizesMap, gap = 0) {
  const g = Number.isFinite(Number(gap)) && Number(gap) > 0 ? Number(gap) : 0;
  if (!positions || typeof positions !== 'object') return [];
  const ids = Object.keys(positions)
    .filter((id) => isFinitePos(positions[id]))
    .sort(compareId);
  const rects = ids.map((id) => ({
    id,
    x: positions[id].x,
    y: positions[id].y,
    ...normalizeSize(sizesMap && sizesMap[id]),
  }));
  const out = [];
  for (let i = 0; i < rects.length; i += 1) {
    const A = rects[i];
    for (let j = i + 1; j < rects.length; j += 1) {
      const B = rects[j];
      const dx = Math.max(B.x - (A.x + A.width), A.x - (B.x + B.width));
      const dy = Math.max(B.y - (A.y + A.height), A.y - (B.y + B.height));
      if (dx < g && dy < g) {
        const overlapX = Math.max(
          0,
          Math.min(A.x + A.width, B.x + B.width) - Math.max(A.x, B.x),
        );
        const overlapY = Math.max(
          0,
          Math.min(A.y + A.height, B.y + B.height) - Math.max(A.y, B.y),
        );
        out.push({
          a: A.id,
          b: B.id,
          area: overlapX * overlapY,
          overlapX,
          overlapY,
        });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 2) 通用零重叠收尾器
 * ------------------------------------------------------------------ */

/** 常规迭代：找到碰撞对并沿确定性方向推开其中一张（锚点尽量不动） */
function resolveOneConflict(ids, work, sizeOf, gap, gapTarget, anchorSet, preferAxis) {
  for (let i = 0; i < ids.length; i += 1) {
    const aId = ids[i];
    const pa = work[aId];
    if (!pa) continue;
    const sa = sizeOf(aId);
    for (let j = i + 1; j < ids.length; j += 1) {
      const bId = ids[j];
      const pb = work[bId];
      if (!pb) continue;
      const sb = sizeOf(bId);
      const dx = Math.max(pb.x - (pa.x + sa.width), pa.x - (pb.x + sb.width));
      if (dx >= gap) continue;
      const dy = Math.max(pb.y - (pa.y + sa.height), pa.y - (pb.y + sb.height));
      if (dy >= gap) continue;

      const rectA = { id: aId, x: pa.x, y: pa.y, width: sa.width, height: sa.height };
      const rectB = { id: bId, x: pb.x, y: pb.y, width: sb.width, height: sb.height };
      const axis = chooseSeparationAxis(rectA, rectB, gap, preferAxis);
      const anchorA = anchorSet.has(aId);
      const anchorB = anchorSet.has(bId);

      let moverId;
      let otherId;
      let moverRect;
      let otherRect;
      let dir;
      if (anchorA && !anchorB) {
        moverId = bId;
        otherId = aId;
        moverRect = rectB;
        otherRect = rectA;
        dir = relativeDirection(aId, rectA, bId, rectB, axis);
      } else if (anchorB && !anchorA) {
        moverId = aId;
        otherId = bId;
        moverRect = rectA;
        otherRect = rectB;
        dir = relativeDirection(bId, rectB, aId, rectA, axis);
      } else if (anchorA && anchorB) {
        // 两个锚点互相重叠时只能挪动其中一张（按 id 较大者让位）
        moverId = bId;
        otherId = aId;
        moverRect = rectB;
        otherRect = rectA;
        dir = relativeDirection(aId, rectA, bId, rectB, axis);
      } else {
        // 都非锚点：把处于正方向（右/下）的一张继续往正方向推开，顺序稳定
        const signAB = relativeDirection(aId, rectA, bId, rectB, axis);
        if (signAB >= 0) {
          moverId = bId;
          otherId = aId;
          moverRect = rectB;
          otherRect = rectA;
          dir = 1;
        } else {
          moverId = aId;
          otherId = bId;
          moverRect = rectA;
          otherRect = rectB;
          dir = 1;
        }
      }
      const shift = directionalShift(otherRect, moverRect, axis, dir, gapTarget);
      if (shift <= 0) continue;
      const p = work[moverId];
      if (axis === 'x') work[moverId] = { x: round2(p.x + dir * shift), y: p.y };
      else work[moverId] = { x: p.x, y: round2(p.y + dir * shift) };
      return { aId, bId, moverId, otherId };
    }
  }
  return null;
}

/** 确定性扫掠兜底：把仍碰撞的卡片按 y/x/id 顺序向正下方逐张错开 */
function sweepFallback(ids, work, sizeOf, gap, gapTarget, anchorSet) {
  const conflicts = [];
  for (let i = 0; i < ids.length; i += 1) {
    const aId = ids[i];
    const a = work[aId];
    if (!a) continue;
    const sa = sizeOf(aId);
    for (let j = i + 1; j < ids.length; j += 1) {
      const bId = ids[j];
      const b = work[bId];
      if (!b) continue;
      const sb = sizeOf(bId);
      if (Math.max(b.x - (a.x + sa.width), a.x - (b.x + sb.width)) >= gap) continue;
      if (Math.max(b.y - (a.y + sa.height), a.y - (b.y + sb.height)) >= gap) continue;
      conflicts.push({ a: aId, b: bId });
    }
  }
  if (!conflicts.length) return false;

  const protectedAnchors = new Set();
  for (const id of anchorSet) if (work[id]) protectedAnchors.add(id);
  for (const { a, b } of conflicts) {
    if (protectedAnchors.has(a) && protectedAnchors.has(b)) {
      protectedAnchors.delete(a > b ? a : b);
    }
  }
  const dirty = new Set();
  for (const { a, b } of conflicts) {
    if (!protectedAnchors.has(a)) dirty.add(a);
    if (!protectedAnchors.has(b)) dirty.add(b);
  }
  if (!dirty.size) return false;

  const order = [...dirty].sort((x, y) => {
    const py = work[y].y - work[x].y;
    if (py !== 0) return py;
    const px = work[y].x - work[x].x;
    if (px !== 0) return px;
    return compareId(x, y);
  });
  const placed = new Set(ids.filter((id) => !dirty.has(id)));

  for (const id of order) {
    const s = sizeOf(id);
    const px = work[id].x;
    let y = work[id].y;
    let guard = 0;
    while (guard <= ids.length + 4) {
      let required = -Infinity;
      for (const otherId of placed) {
        const q = work[otherId];
        if (!q) continue;
        const so = sizeOf(otherId);
        const dx = Math.max(q.x - (px + s.width), px - (q.x + so.width));
        if (dx >= gap) continue;
        const dy = Math.max(q.y - (y + s.height), y - (q.y + so.height));
        if (dy >= gap) continue;
        const needY = q.y + so.height + gapTarget;
        if (needY > required) required = needY;
      }
      if (required === -Infinity) break;
      const nextY = round2(Math.max(y, required));
      if (nextY <= y + 1e-9) y = round2(y + Math.max(0.02, gapTarget));
      else y = nextY;
      guard += 1;
    }
    work[id] = { x: px, y };
    placed.add(id);
  }
  return true;
}

/**
 * 通用零重叠收尾器：多轮最小穿透轴推开 + 级联传导，极端场景扫掠兜底。
 * 只修改实际碰撞或被级联推开的卡片；未碰撞的远端卡片坐标逐位保持不动。
 *
 * @param {Record<string,{x:number,y:number}>} positions
 * @param {Record<string,{width:number,height:number}>} sizesMap
 * @param {{anchorIds?: string[]|Set<string>, gap?: number, maxIterations?: number, preferAxis?: 'auto'|'x'|'y'}} [options]
 * @returns {{positions:Record<string,{x:number,y:number}>, movedIds:string[], remainingOverlaps:number, iterations:number}}
 */
export function resolveCardOverlaps(positions, sizesMap, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const gap = numOr(opts.gap, REPULSION_GAP, 0);
  const maxIterations = Math.max(0, Math.floor(numOr(opts.maxIterations, 400, 0)));
  const preferAxis = opts.preferAxis === 'x' || opts.preferAxis === 'y' ? opts.preferAxis : 'auto';
  const anchorSet = new Set(normalizeIdList(opts.anchorIds));
  const gapTarget = gap + GAP_MARGIN;

  const source = positions && typeof positions === 'object' ? positions : {};
  const sizeCache = new Map();
  const sizeOf = (id) => {
    if (!sizeCache.has(id)) sizeCache.set(id, normalizeSize(sizesMap && sizesMap[id]));
    return sizeCache.get(id);
  };

  const ids = Object.keys(source)
    .filter((id) => isFinitePos(source[id]))
    .sort(compareId);
  const initial = {};
  const work = {};
  for (const id of ids) {
    const p = source[id];
    initial[id] = { x: p.x, y: p.y };
    work[id] = { x: p.x, y: p.y };
  }

  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    const found = resolveOneConflict(ids, work, sizeOf, gap, gapTarget, anchorSet, preferAxis);
    if (!found) break;
  }

  // 常规迭代达到上限仍有残留时，启用确定性扫掠兜底
  let residual = null;
  for (let i = 0; i < ids.length && !residual; i += 1) {
    const aId = ids[i];
    const pa = work[aId];
    const sa = sizeOf(aId);
    for (let j = i + 1; j < ids.length; j += 1) {
      const bId = ids[j];
      const pb = work[bId];
      const sb = sizeOf(bId);
      if (Math.max(pb.x - (pa.x + sa.width), pa.x - (pb.x + sb.width)) >= gap) continue;
      if (Math.max(pb.y - (pa.y + sa.height), pa.y - (pb.y + sb.height)) >= gap) continue;
      residual = { aId, bId };
      break;
    }
  }
  if (residual) {
    sweepFallback(ids, work, sizeOf, gap, gapTarget, anchorSet);
  }

  const out = copyAllPositions(source);
  const movedIds = [];
  for (const id of ids) {
    const before = initial[id];
    const now = work[id];
    out[id] = { x: now.x, y: now.y };
    if (now.x !== before.x || now.y !== before.y) movedIds.push(id);
  }

  return {
    positions: out,
    movedIds,
    remainingOverlaps: computeRectsOverlap(out, sizesMap, 0).length,
    iterations,
  };
}

/* ------------------------------------------------------------------ *
 * 3) 拖动磁斥与挤压弹开
 * ------------------------------------------------------------------ */

/**
 * 模拟「高阻尼磁铁排斥 + 挤压弹开」的一帧拖动结果。
 *
 * @param {Record<string,{x:number,y:number}>} positions 拖动前的稳定坐标
 * @param {Record<string,{width:number,height:number}>} sizesMap
 * @param {string[]|Set<string>} draggedIds 正在拖动的卡片（多选按刚体同向移动）
 * @param {Record<string,{x:number,y:number}>} targetPositions 期望移动到的目标坐标
 * @param {{gap?:number, range?:number, damping?:number, pushRatio?:number, maxIterations?:number, pinnedIds?:string[]|Set<string>}} [options]
 * @returns {{positions:Record<string,{x:number,y:number}>, pushedIds:string[], resistedIds:string[], remainingOverlaps:number}}
 */
export function applyDragRepulsion(
  positions,
  sizesMap,
  draggedIds,
  targetPositions,
  options = {},
) {
  const opts = options && typeof options === 'object' ? options : {};
  const gap = numOr(opts.gap, REPULSION_GAP, 0);
  const range = numOr(opts.range, REPULSION_RANGE, 0);
  const damping = clamp(numOr(opts.damping, 0.68, 0), 0.01, 1);
  const pushRatio = clamp(numOr(opts.pushRatio, 0.85, 0), 0.01, 1);
  const maxIterations = Math.max(0, Math.floor(numOr(opts.maxIterations, 80, 0)));
  const pinnedSet = new Set(normalizeIdList(opts.pinnedIds));

  const source = positions && typeof positions === 'object' ? positions : {};
  const initialValid = {};
  for (const [id, p] of Object.entries(source)) {
    if (isFinitePos(p)) initialValid[id] = { x: p.x, y: p.y };
  }

  const dragged = normalizeIdList(draggedIds)
    .filter((id) => Boolean(initialValid[id]))
    .sort(compareId);
  if (!dragged.length) {
    const out = copyAllPositions(source);
    return {
      positions: out,
      pushedIds: [],
      resistedIds: [],
      remainingOverlaps: computeRectsOverlap(out, sizesMap, 0).length,
    };
  }
  for (const id of dragged) pinnedSet.delete(id);
  const draggedSet = new Set(dragged);

  // 刚体组位移：所有被拖卡片使用同一平移量，内部相对间距保持不变
  let dxSum = 0;
  let dySum = 0;
  let targetCount = 0;
  for (const id of dragged) {
    const t = targetPositions && targetPositions[id];
    if (isFinitePos(t)) {
      dxSum += t.x - initialValid[id].x;
      dySum += t.y - initialValid[id].y;
      targetCount += 1;
    }
  }
  const delta = targetCount
    ? { x: dxSum / targetCount, y: dySum / targetCount }
    : { x: 0, y: 0 };

  const desired = {};
  for (const id of dragged) {
    const t = targetPositions && targetPositions[id];
    if (dragged.length === 1 && isFinitePos(t)) desired[id] = { x: t.x, y: t.y };
    else desired[id] = { x: initialValid[id].x + delta.x, y: initialValid[id].y + delta.y };
  }

  const allIds = Object.keys(initialValid).sort(compareId);
  const sizeCache = new Map();
  const sizeOf = (id) => {
    if (!sizeCache.has(id)) sizeCache.set(id, normalizeSize(sizesMap && sizesMap[id]));
    return sizeCache.get(id);
  };
  const work = {};
  for (const id of allIds) work[id] = { x: initialValid[id].x, y: initialValid[id].y };

  /* ---------- 磁斥软阻力圈 ---------- */
  const resistedSet = new Set();
  const nudgeMap = new Map();
  const maxLag = range * 0.25;
  const maxNudge = range * 0.2 * damping;
  let resistX = 0;
  let resistY = 0;

  if (range > 0) {
    for (const dId of dragged) {
      const dPrevRect = rectAt(dId, initialValid[dId], sizeOf);
      const dDesRect = rectAt(dId, desired[dId], sizeOf);
      for (const nId of allIds) {
        if (draggedSet.has(nId)) continue;
        const nRect = rectAt(nId, initialValid[nId], sizeOf);
        const gapPrev = netGapBetween(dPrevRect, nRect);
        const gapDes = netGapBetween(dDesRect, nRect);
        if (gapDes >= gap + range) continue;
        const approach = gapPrev - gapDes;
        if (approach <= 1e-6) continue; // 未靠近（含原地静止）不产生漂移
        const t = clamp((gap + range - gapDes) / range, 0, 1);
        if (t <= 0) continue;
        const f = t * t * (3 - 2 * t); // 平滑衰减曲线，越近阻力越大
        const lagMag = Math.min(f * maxLag, approach * pushRatio);
        const nudgeMag = Math.min(f * maxNudge, approach * pushRatio * 0.5);
        if (lagMag <= 1e-9 && nudgeMag <= 1e-9) continue;

        const axis = chooseSeparationAxis(dDesRect, nRect, gap, 'auto');
        const deltaAxis = axis === 'x' ? delta.x : delta.y;
        const dirDN =
          Math.abs(deltaAxis) > 1e-6
            ? deltaAxis > 0
              ? 1
              : -1
            : relativeDirection(dId, dDesRect, nId, nRect, axis);
        if (axis === 'x') resistX -= dirDN * lagMag;
        else resistY -= dirDN * lagMag;
        resistedSet.add(nId);
        if (!pinnedSet.has(nId)) {
          const cur = nudgeMap.get(nId) || { x: 0, y: 0 };
          if (axis === 'x') cur.x += dirDN * nudgeMag;
          else cur.y += dirDN * nudgeMag;
          nudgeMap.set(nId, cur);
        }
      }
    }
  }

  resistX = clamp(round2(clamp(resistX, -maxLag, maxLag)), -maxLag, maxLag);
  resistY = clamp(round2(clamp(resistY, -maxLag, maxLag)), -maxLag, maxLag);
  for (const id of dragged) {
    const base = desired[id];
    if (Math.abs(resistX) > 1e-9 || Math.abs(resistY) > 1e-9) {
      work[id] = { x: round2(base.x + resistX), y: round2(base.y + resistY) };
    } else {
      work[id] = { x: base.x, y: base.y };
    }
  }
  for (const [id, vec] of nudgeMap) {
    if (pinnedSet.has(id) || draggedSet.has(id)) continue;
    const nx = clamp(round2(clamp(vec.x, -maxNudge, maxNudge)), -maxNudge, maxNudge);
    const ny = clamp(round2(clamp(vec.y, -maxNudge, maxNudge)), -maxNudge, maxNudge);
    if (Math.abs(nx) > 1e-9 || Math.abs(ny) > 1e-9) {
      work[id] = { x: round2(initialValid[id].x + nx), y: round2(initialValid[id].y + ny) };
    }
  }

  /* ---------- 接触挤压与级联弹开 ---------- */
  const gapTarget = gap + GAP_MARGIN;
  const stepFactor = pushRatio * damping;

  const collectPinnedPairs = () => {
    const pairs = [];
    for (const dId of dragged) {
      const dPos = work[dId];
      const dRect = rectAt(dId, dPos, sizeOf);
      for (const pId of pinnedSet) {
        const pPos = work[pId];
        if (!pPos) continue;
        const pRect = rectAt(pId, pPos, sizeOf);
        const { dx, dy } = pairAxisGap(dPos, sizeOf(dId), pPos, sizeOf(pId));
        if (dx < gap && dy < gap) pairs.push({ dId, pId, dRect, pRect });
      }
    }
    return pairs;
  };

  const roundOffset = (v) => {
    if (Math.abs(v) <= 1e-9) return 0;
    const r = round2(v);
    if (Math.abs(r) > 1e-9) return r;
    return Math.sign(v) * 0.01;
  };
  const applyDraggedOffset = (offsetX, offsetY) => {
    const sx = roundOffset(offsetX);
    const sy = roundOffset(offsetY);
    if (sx === 0 && sy === 0) return;
    for (const id of dragged) {
      work[id] = { x: round2(work[id].x + sx), y: round2(work[id].y + sy) };
    }
  };

  for (let iter = 0; iter < maxIterations; iter += 1) {
    let acted = false;

    // A. 被拖动组撞到 pinned 卡：整组刚体反推，避免左右震荡与死锁
    const pinnedPairs = collectPinnedPairs();
    if (pinnedPairs.length) {
      const best = minGroupEscape(pinnedPairs, gapTarget);
      if (best.mag > 1e-6) {
        let step;
        if (best.mag <= 0.2) step = best.mag;
        else step = Math.min(best.mag * damping, MAX_STEP);
        if (step < 0.01) step = Math.min(best.mag, 0.01);
        const sx = best.dx === 0 ? 0 : Math.sign(best.dx) * step;
        const sy = best.dy === 0 ? 0 : Math.sign(best.dy) * step;
        applyDraggedOffset(sx, sy);
        acted = true;
      }
    }

    // B. 其余碰撞：非拖动邻居沿最小穿透轴平滑弹开，级联传导
    for (let i = 0; i < allIds.length; i += 1) {
      const aId = allIds[i];
      const aPos = work[aId];
      if (!aPos) continue;
      const aDragged = draggedSet.has(aId);
      const aPinned = pinnedSet.has(aId);
      const aSize = sizeOf(aId);
      for (let j = i + 1; j < allIds.length; j += 1) {
        const bId = allIds[j];
        const bPos = work[bId];
        if (!bPos) continue;
        const bDragged = draggedSet.has(bId);
        const bPinned = pinnedSet.has(bId);
        if (aDragged && bDragged) continue;
        if (aPinned && bPinned) continue;
        if ((aDragged && bPinned) || (aPinned && bDragged)) continue; // 由 A 段整组处理
        const bSize = sizeOf(bId);
        const { dx, dy } = pairAxisGap(aPos, aSize, bPos, bSize);
        if (!(dx < gap && dy < gap)) continue;

        const rectA = { id: aId, x: aPos.x, y: aPos.y, width: aSize.width, height: aSize.height };
        const rectB = { id: bId, x: bPos.x, y: bPos.y, width: bSize.width, height: bSize.height };
        const axis = chooseSeparationAxis(rectA, rectB, gap, 'auto');

        let moverId;
        let otherId;
        let moverRect;
        let otherRect;
        if (aDragged || bDragged) {
          // 被拖动卡保持目标落点，把挡路邻居推开
          moverId = aDragged ? bId : aId;
          otherId = aDragged ? aId : bId;
          moverRect = moverId === aId ? rectA : rectB;
          otherRect = moverId === aId ? rectB : rectA;
        } else if (aPinned) {
          moverId = bId;
          otherId = aId;
          moverRect = rectB;
          otherRect = rectA;
        } else if (bPinned) {
          moverId = aId;
          otherId = bId;
          moverRect = rectA;
          otherRect = rectB;
        } else {
          const signAB = relativeDirection(aId, rectA, bId, rectB, axis);
          if (signAB >= 0) {
            moverId = bId;
            otherId = aId;
            moverRect = rectB;
            otherRect = rectA;
          } else {
            moverId = aId;
            otherId = bId;
            moverRect = rectA;
            otherRect = rectB;
          }
        }

        let dir;
        if (aDragged || bDragged) {
          const deltaAxis = axis === 'x' ? delta.x : delta.y;
          const dirDN =
            Math.abs(deltaAxis) > 1e-6
              ? deltaAxis > 0
                ? 1
                : -1
              : relativeDirection(otherId, otherRect, moverId, moverRect, axis);
          dir = dirDN;
        } else {
          dir = relativeDirection(otherId, otherRect, moverId, moverRect, axis);
        }

        const shift = directionalShift(otherRect, moverRect, axis, dir, gapTarget);
        if (shift <= 0) continue;
        let step;
        if (shift <= 0.2) step = shift;
        else step = Math.min(shift * stepFactor, MAX_STEP);
        if (step < 0.01) step = Math.min(shift, 0.01);
        const p = work[moverId];
        if (axis === 'x') {
          work[moverId] = { x: round2(p.x + dir * step), y: p.y };
        } else {
          work[moverId] = { x: p.x, y: round2(p.y + dir * step) };
        }
        acted = true;
      }
    }

    if (!acted) break;
  }

  /* ---------- 残留兜底：先精确推开，极端情况再向下扫掠 ---------- */
  const hasAnyCollision = () => {
    for (let i = 0; i < allIds.length; i += 1) {
      const aId = allIds[i];
      const aPos = work[aId];
      if (!aPos) continue;
      const aSize = sizeOf(aId);
      for (let j = i + 1; j < allIds.length; j += 1) {
        const bId = allIds[j];
        const bPos = work[bId];
        if (!bPos) continue;
        const bSize = sizeOf(bId);
        const { dx, dy } = pairAxisGap(aPos, aSize, bPos, bSize);
        if (dx < gap && dy < gap) return true;
      }
    }
    return false;
  };

  const cleanupLimit = Math.max(400, allIds.length * allIds.length);
  let cleanup = 0;
  while (cleanup < cleanupLimit && hasAnyCollision()) {
    cleanup += 1;
    // 1) 被拖动组与 pinned 的冲突：整组精确最小逃逸
    const pinnedPairs = collectPinnedPairs();
    if (pinnedPairs.length) {
      const best = minGroupEscape(pinnedPairs, gapTarget);
      if (best.mag > 1e-6) {
        applyDraggedOffset(best.dx, best.dy);
        continue;
      }
    }
    // 2) 找第一处可解的碰撞并以完整位移清掉
    let moved = false;
    for (let i = 0; i < allIds.length && !moved; i += 1) {
      const aId = allIds[i];
      const aPos = work[aId];
      if (!aPos) continue;
      const aDragged = draggedSet.has(aId);
      const aPinned = pinnedSet.has(aId);
      const aSize = sizeOf(aId);
      for (let j = i + 1; j < allIds.length; j += 1) {
        const bId = allIds[j];
        const bPos = work[bId];
        if (!bPos) continue;
        const bDragged = draggedSet.has(bId);
        const bPinned = pinnedSet.has(bId);
        if (aDragged && bDragged) continue;
        if (aPinned && bPinned) continue;
        if ((aDragged && bPinned) || (aPinned && bDragged)) continue;
        const bSize = sizeOf(bId);
        const { dx, dy } = pairAxisGap(aPos, aSize, bPos, bSize);
        if (!(dx < gap && dy < gap)) continue;

        const rectA = { id: aId, x: aPos.x, y: aPos.y, width: aSize.width, height: aSize.height };
        const rectB = { id: bId, x: bPos.x, y: bPos.y, width: bSize.width, height: bSize.height };
        const axis = chooseSeparationAxis(rectA, rectB, gap, 'auto');
        let moverId;
        let otherId;
        let moverRect;
        let otherRect;
        if (aDragged || bDragged) {
          moverId = aDragged ? bId : aId;
          otherId = aDragged ? aId : bId;
          moverRect = moverId === aId ? rectA : rectB;
          otherRect = moverId === aId ? rectB : rectA;
        } else if (aPinned) {
          moverId = bId;
          otherId = aId;
          moverRect = rectB;
          otherRect = rectA;
        } else if (bPinned) {
          moverId = aId;
          otherId = bId;
          moverRect = rectA;
          otherRect = rectB;
        } else {
          const signAB = relativeDirection(aId, rectA, bId, rectB, axis);
          if (signAB >= 0) {
            moverId = bId;
            otherId = aId;
            moverRect = rectB;
            otherRect = rectA;
          } else {
            moverId = aId;
            otherId = bId;
            moverRect = rectA;
            otherRect = rectB;
          }
        }
        let dir;
        if (aDragged || bDragged) {
          const deltaAxis = axis === 'x' ? delta.x : delta.y;
          dir =
            Math.abs(deltaAxis) > 1e-6
              ? deltaAxis > 0
                ? 1
                : -1
              : relativeDirection(otherId, otherRect, moverId, moverRect, axis);
        } else {
          dir = relativeDirection(otherId, otherRect, moverId, moverRect, axis);
        }
        const shift = directionalShift(otherRect, moverRect, axis, dir, gapTarget);
        if (shift <= 0) continue;
        const p = work[moverId];
        if (axis === 'x') work[moverId] = { x: round2(p.x + dir * shift), y: p.y };
        else work[moverId] = { x: p.x, y: round2(p.y + dir * shift) };
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }

  if (hasAnyCollision()) {
    // 极端兜底：被拖动组整体向下让开所有非拖动卡片（保持刚体），直到不再与任何卡片碰撞
    for (let pass = 0; pass < allIds.length + 4; pass += 1) {
      let shiftDown = 0;
      for (const dId of dragged) {
        const dPos = work[dId];
        const dSize = sizeOf(dId);
        for (const oId of allIds) {
          if (oId === dId || draggedSet.has(oId)) continue;
          const oPos = work[oId];
          if (!oPos) continue;
          const oSize = sizeOf(oId);
          const { dx, dy } = pairAxisGap(dPos, dSize, oPos, oSize);
          if (dx < gap && dy < gap) {
            const need = oPos.y + oSize.height + gapTarget - dPos.y;
            if (need > shiftDown) shiftDown = need;
          }
        }
      }
      if (shiftDown <= 0.01) break;
      applyDraggedOffset(0, round2(shiftDown));
    }

    // 其余仍碰撞的非拖动、非 pinned 卡片按 y/x/id 顺序向下扫掠清空
    if (hasAnyCollision()) {
      const movableSet = new Set(
        allIds.filter((id) => !pinnedSet.has(id) && !draggedSet.has(id)),
      );
      const dirty = new Set();
      for (let i = 0; i < allIds.length; i += 1) {
        const aId = allIds[i];
        const aPos = work[aId];
        if (!aPos) continue;
        const aSize = sizeOf(aId);
        for (let j = i + 1; j < allIds.length; j += 1) {
          const bId = allIds[j];
          const bPos = work[bId];
          if (!bPos) continue;
          const bSize = sizeOf(bId);
          const { dx, dy } = pairAxisGap(aPos, aSize, bPos, bSize);
          if (!(dx < gap && dy < gap)) continue;
          if (movableSet.has(aId)) dirty.add(aId);
          if (movableSet.has(bId)) dirty.add(bId);
        }
      }
      if (dirty.size) {
        const order = [...dirty].sort((x, y) => {
          const py = work[y].y - work[x].y;
          if (py !== 0) return py;
          const px = work[y].x - work[x].x;
          if (px !== 0) return px;
          return compareId(x, y);
        });
        const placed = new Set(allIds.filter((id) => !dirty.has(id)));
        for (const id of order) {
          const s = sizeOf(id);
          const px = work[id].x;
          let y = work[id].y;
          let guard = 0;
          while (guard <= allIds.length + 4) {
            let required = -Infinity;
            for (const otherId of placed) {
              const q = work[otherId];
              if (!q) continue;
              const so = sizeOf(otherId);
              const dx = Math.max(q.x - (px + s.width), px - (q.x + so.width));
              if (dx >= gap) continue;
              const dy = Math.max(q.y - (y + s.height), y - (q.y + so.height));
              if (dy >= gap) continue;
              const needY = q.y + so.height + gapTarget;
              if (needY > required) required = needY;
            }
            if (required === -Infinity) break;
            const nextY = round2(Math.max(y, required));
            if (nextY <= y + 1e-9) y = round2(y + Math.max(0.02, gapTarget));
            else y = nextY;
            guard += 1;
          }
          work[id] = { x: px, y };
          placed.add(id);
        }
      }
    }
  }

  /* ---------- 输出与净变化统计 ---------- */
  const out = copyAllPositions(source);
  const originalValid = {};
  for (const [id, p] of Object.entries(source)) {
    if (isFinitePos(p)) originalValid[id] = { x: p.x, y: p.y };
  }
  for (const id of allIds) {
    if (draggedSet.has(id) || Object.prototype.hasOwnProperty.call(source, id)) {
      out[id] = { x: work[id].x, y: work[id].y };
    }
  }

  const pushedIds = [];
  for (const id of allIds) {
    if (draggedSet.has(id)) continue;
    const before = originalValid[id];
    if (!before) continue;
    const now = work[id];
    if (now.x !== before.x || now.y !== before.y) pushedIds.push(id);
  }
  const resistedIds = Array.from(resistedSet)
    .filter((id) => !draggedSet.has(id))
    .sort(compareId);

  return {
    positions: out,
    pushedIds,
    resistedIds,
    remainingOverlaps: computeRectsOverlap(out, sizesMap, 0).length,
  };
}

/* ------------------------------------------------------------------ *
 * 4) 拖动松手收尾
 * ------------------------------------------------------------------ */

/**
 * 拖动松手时的最终收尾：优先以被拖卡片为锚点调用 resolveCardOverlaps，
 * 保持用户松手落点稳定，把挡路邻居以最短路径弹开。
 *
 * @param {Record<string,{x:number,y:number}>} positions
 * @param {Record<string,{width:number,height:number}>} sizesMap
 * @param {string[]|Set<string>} draggedIds
 * @param {{anchorIds?:string[]|Set<string>, gap?:number, maxIterations?:number, preferAxis?:'auto'|'x'|'y'}} [options]
 * @returns {{positions:Record<string,{x:number,y:number}>, movedIds:string[], remainingOverlaps:number, iterations:number}}
 */
export function settleDragRelease(positions, sizesMap, draggedIds, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const dragged = normalizeIdList(draggedIds);
  const fallbackAnchors = normalizeIdList(opts.anchorIds);
  return resolveCardOverlaps(positions, sizesMap, {
    ...opts,
    anchorIds: dragged.length ? dragged : fallbackAnchors,
  });
}
